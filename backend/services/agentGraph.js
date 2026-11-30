/**
 * CIVIC-KALKI — civic assistant as a LangGraph graph (docs/AGENT_GRAPH_PLAN.md).
 *
 * Turned on with AGENT_ENGINE=graph; the default ("classic") calls the filing
 * engine directly.
 *
 *                      ┌─► check_status ─┐
 *   START → understand ┤                 ├─► finish → END
 *                      └─► file_request ─┘
 *
 *   understand    picks the job for this message, by rules (no AI yet):
 *                 a status question or a reference number → check_status;
 *                 anything else → file_request.
 *   check_status  (G2) read only: the latest requests, or one by reference.
 *                 A half-filled report is kept and its pending question (or
 *                 summary card) is asked again after the answer.
 *   file_request  (G1) today's engine (agentFormFiller), unchanged: its own
 *                 summary card and "Send it?" stay the human confirmation
 *                 before anything is filed.
 *   finish        returns the reply.
 *
 * No checkpointer yet: the engine keeps its own 30-minute sessions. One is
 * added when a node needs to pause across messages (escalate, G3).
 */

const { StateGraph, Annotation, START, END } = require('@langchain/langgraph');
const engine = require('./agentFormFiller');
const status = require('./agentStatus');
const language = require('./agentLanguage');

const JOBS = ['file_request', 'check_status'];

const ChatState = Annotation.Root({
  /** { sessionId, message, user, attachedFile, options } for this turn. */
  turn: Annotation(),
  /** The job `understand` chose. */
  job: Annotation(),
  /** The reply sent back to the citizen, in the shape the chat screens already use. */
  output: Annotation(),
});

/** Which job this message is for. Rules only. */
function understand(state) {
  const { sessionId, message, user, attachedFile, options } = state.turn;
  // An attachment or summary-card edits always belong to the report.
  if (attachedFile || (options && options.edits)) return { job: 'file_request' };
  const midReport = Boolean(engine.activeService(sessionId, user));
  return { job: status.isStatusQuestion(message, { midReport }) ? 'check_status' : 'file_request' };
}

async function fileRequest(state) {
  const { sessionId, message, user, attachedFile, options } = state.turn;
  const output = await engine.continueFormFilling(sessionId, message, user, [], attachedFile, options);
  return { output };
}

async function checkStatus(state) {
  const { sessionId, message, user, options } = state.turn;
  const answer = await status.statusAnswer(user, message);
  const label = engine.activeService(sessionId, user);
  let output = answer;
  if (label) {
    // Keep the half-filled report: answer, then ask its pending question again.
    const resumed = await engine.resumeReply(sessionId, user, `${answer.text}\n\nBack to your ${label.toLowerCase()} report.`);
    if (resumed) output = { ...resumed, status: answer };
  }
  const lang = language.replyLanguage(options && options.lang, message);
  return { output: await language.localizeReply(output, lang) };
}

function finish(state) {
  return { output: state.output };
}

const graph = new StateGraph(ChatState)
  .addNode('understand', understand)
  .addNode('file_request', fileRequest)
  .addNode('check_status', checkStatus)
  .addNode('finish', finish)
  .addEdge(START, 'understand')
  .addConditionalEdges('understand', (state) => (JOBS.includes(state.job) ? state.job : 'file_request'), {
    file_request: 'file_request',
    check_status: 'check_status',
  })
  .addEdge('file_request', 'finish')
  .addEdge('check_status', 'finish')
  .addEdge('finish', END)
  .compile();

/** Same arguments and reply as agentFormFiller.continueFormFilling. */
async function runTurn(sessionId, message, user, _unused = [], attachedFile = null, options = {}) {
  const result = await graph.invoke({
    turn: { sessionId, message, user, attachedFile, options: options || {} },
  });
  return result.output;
}

/** "graph" when AGENT_ENGINE=graph, otherwise "classic". */
function engineName() {
  return String(process.env.AGENT_ENGINE || '').trim().toLowerCase() === 'graph' ? 'graph' : 'classic';
}

/** The chat route's entry point: the engine chosen by AGENT_ENGINE. */
function chatTurn(...args) {
  return engineName() === 'graph' ? runTurn(...args) : engine.continueFormFilling(...args);
}

module.exports = { runTurn, chatTurn, engineName, _graph: graph };
