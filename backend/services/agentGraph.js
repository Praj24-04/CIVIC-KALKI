/**
 * CIVIC-KALKI — civic assistant as a LangGraph graph (slice G1, docs/AGENT_GRAPH_PLAN.md).
 *
 * Turned on with AGENT_ENGINE=graph; the default ("classic") calls the filing
 * engine directly. Both give the same replies: in G1 the graph only wraps it.
 *
 *   START → understand → file_request → finish → END
 *
 *   understand    picks the job for this message. G1 has one job, so it is
 *                 always "file_request" (today's engine still answers status
 *                 and cancel itself). G2-G4 add check_status and escalate here,
 *                 rules first, AI only when the rules cannot tell.
 *   file_request  today's engine (agentFormFiller.continueFormFilling),
 *                 unchanged: its own summary card and "Send it?" stay the
 *                 human confirmation before anything is filed.
 *   finish        returns the engine's reply as it is.
 *
 * No checkpointer yet: the engine keeps its own 30-minute sessions. One is
 * added when a node needs to pause across messages (escalate, G3).
 */

const { StateGraph, Annotation, START, END } = require('@langchain/langgraph');
const engine = require('./agentFormFiller');

const JOBS = ['file_request'];

const ChatState = Annotation.Root({
  /** { sessionId, message, user, attachedFile, options } for this turn. */
  turn: Annotation(),
  /** The job `understand` chose. */
  job: Annotation(),
  /** The reply sent back to the citizen, in the shape the chat screens already use. */
  output: Annotation(),
});

/** Which job this message is for. Rules only; G1 has a single job. */
function understand() {
  return { job: 'file_request' };
}

async function fileRequest(state) {
  const { sessionId, message, user, attachedFile, options } = state.turn;
  const output = await engine.continueFormFilling(sessionId, message, user, [], attachedFile, options);
  return { output };
}

function finish(state) {
  return { output: state.output };
}

const graph = new StateGraph(ChatState)
  .addNode('understand', understand)
  .addNode('file_request', fileRequest)
  .addNode('finish', finish)
  .addEdge(START, 'understand')
  .addConditionalEdges('understand', (state) => (JOBS.includes(state.job) ? state.job : 'file_request'), {
    file_request: 'file_request',
  })
  .addEdge('file_request', 'finish')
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
