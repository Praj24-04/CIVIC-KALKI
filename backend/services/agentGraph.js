/**
 * CIVIC-KALKI — civic assistant as a LangGraph graph (docs/AGENT_GRAPH_PLAN.md).
 *
 * Turned on with AGENT_ENGINE=graph; the default ("classic") calls the filing
 * engine directly.
 *
 *                      ┌─► check_status ─┐
 *   START → understand ┼─► escalate ─────┼─► finish → END
 *                      └─► file_request ─┘
 *
 *   understand    picks the job for this message, by rules (no AI):
 *                 "escalate" (or "nothing happened yet") → escalate;
 *                 a status question or a reference number → check_status;
 *                 anything else → file_request.
 *   check_status  (G2) read only: the latest requests, or one by reference.
 *   escalate      (G3) the citizen's own request moves on in its workflow
 *                 (services/agentEscalate.js). It pauses twice with LangGraph's
 *                 interrupt(): "Which one?" when several could go, and always
 *                 "Escalate PR-…? yes/no" before anything changes.
 *   file_request  (G1) today's engine (agentFormFiller), unchanged.
 *   finish        returns the reply.
 *
 * A half-filled report is kept through check_status and escalate, and its
 * question (or summary card) is asked again afterwards.
 *
 * Pauses are kept by an in-memory checkpointer (MemorySaver), one thread per
 * user and chat session, for 30 minutes like the engine's own sessions. A
 * thread is deleted as soon as its turn ends without a pause, so nothing
 * accumulates. No new tables.
 */

const { StateGraph, Annotation, START, END, interrupt, Command, MemorySaver } = require('@langchain/langgraph');
const engine = require('./agentFormFiller');
const status = require('./agentStatus');
const escalation = require('./agentEscalate');
const language = require('./agentLanguage');
const understanding = require('./agentIntentRouter');
const { executeWorkflowTransition } = require('./workflowEngine');

const JOBS = ['file_request', 'check_status', 'escalate'];
const THREAD_TTL_MS = 30 * 60 * 1000;
const YES_NO = [{ label: 'Yes', value: 'yes' }, { label: 'No', value: 'no' }];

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
  if (String(user.role || '').toLowerCase() === 'citizen' && escalation.isEscalateRequest(message, { midReport })) return { job: 'escalate' };
  return { job: status.isStatusQuestion(message, { midReport }) ? 'check_status' : 'file_request' };
}

async function fileRequest(state) {
  const { sessionId, message, user, attachedFile, options } = state.turn;
  const output = await engine.continueFormFilling(sessionId, message, user, [], attachedFile, options);
  return { output };
}

/** After a side job, ask the half-filled report's question again. */
async function backToReport(sessionId, user, answer) {
  const label = engine.activeService(sessionId, user);
  if (!label) return answer;
  const resumed = await engine.resumeReply(sessionId, user, `${answer.text}\n\nNow, back to your report.`);
  return resumed ? { ...resumed, status: answer } : answer;
}

function localize(reply, turn) {
  const lang = language.replyLanguage(turn.options && turn.options.lang, turn.message);
  return language.localizeReply(reply, lang);
}

async function checkStatus(state) {
  const { sessionId, message, user } = state.turn;
  let answer = await status.statusAnswer(user, message);
  // A record that could be escalated now: say how.
  if (answer.entity_id && String(user.role || '').toLowerCase() === 'citizen') {
    const c = await escalation.check(user, answer.entity_id);
    if (c.ok) answer = { ...answer, text: `${answer.text} You can ask me to ${escalation.moveWords(c.action)} it: say "escalate ${c.ref}".` };
  }
  return { output: await localize(await backToReport(sessionId, user, answer), state.turn) };
}

async function escalate(state) {
  const { sessionId, message, user } = state.turn;
  const done = async (reply) => ({ output: await localize(await backToReport(sessionId, user, reply), state.turn) });

  // 1. Which request.
  let id = status.referenceIn(message);
  if (id === null) {
    const list = await escalation.candidates(user);
    if (!list.length) {
      return done({ type: 'status', text: 'None of your requests can be escalated right now. A request can be escalated once it has waited a few days without a decision. Say "my requests" to see where each one is.' });
    }
    if (list.length === 1) {
      id = list[0].entity.entity_id;
    } else {
      const picked = interrupt({
        kind: 'pick',
        reply: {
          type: 'question',
          text: 'Which request should I escalate?',
          options: list.map((c) => ({ label: `${c.ref} ${c.entity.name}`.slice(0, 60), value: c.ref })),
          voice: 'rules',
        },
      });
      id = status.referenceIn(picked);
      if (id === null) return done({ type: 'status', text: 'Okay, nothing was escalated.' });
    }
  }

  // 2. May it be escalated now? (The workflow, ownership and the waiting time.)
  const c = await escalation.check(user, id);
  if (!c.ok) return done({ type: 'status', text: c.why });

  // 3. Always ask before anything changes.
  const waited = c.days === null ? '' : ` It has waited ${c.days} day${c.days === 1 ? '' : 's'}.`;
  const answer = interrupt({
    kind: 'confirm',
    reply: {
      type: 'question',
      text: `Shall I ${escalation.moveWords(c.action)} **${c.ref}** ${c.entity.name}?${waited} Then ${c.next} looks at it.`,
      options: YES_NO,
      voice: 'rules',
    },
  });
  if (understanding.ruleIntent(answer) !== 'confirm') return done({ type: 'status', text: `Okay, I have left **${c.ref}** as it is.` });

  // 4. Check again (it may have moved meanwhile), then move it through the workflow engine.
  const again = await escalation.check(user, id);
  if (!again.ok) return done({ type: 'status', text: again.why });
  try {
    await executeWorkflowTransition({
      entityId: id,
      toStatus: again.action,
      reason: `Escalated by the citizen through the civic assistant after ${again.days === null ? 'a wait' : `${again.days} day(s)`} without a decision`,
      user: { user_id: user.user_id, name: user.name || `user ${user.user_id}`, role: user.role },
    });
  } catch (err) {
    console.error('[CIVIC ASSISTANT] Escalation failed:', err.message);
    return done({ type: 'error', text: `Sorry, I could not escalate **${again.ref}** just now, and nothing changed. Please try again in a moment.` });
  }
  return done({
    type: 'escalated',
    text: `Done. **${again.ref}** is escalated, and ${again.next} looks at it next. You will get a notification when it moves.`,
    entity_id: id,
    reference: again.ref,
  });
}

function finish(state) {
  return { output: state.output };
}

const checkpointer = new MemorySaver();

const graph = new StateGraph(ChatState)
  .addNode('understand', understand)
  .addNode('file_request', fileRequest)
  .addNode('check_status', checkStatus)
  .addNode('escalate', escalate)
  .addNode('finish', finish)
  .addEdge(START, 'understand')
  .addConditionalEdges('understand', (state) => (JOBS.includes(state.job) ? state.job : 'file_request'), {
    file_request: 'file_request',
    check_status: 'check_status',
    escalate: 'escalate',
  })
  .addEdge('file_request', 'finish')
  .addEdge('check_status', 'finish')
  .addEdge('escalate', 'finish')
  .addEdge('finish', END)
  .compile({ checkpointer });

// ── Paused conversations ────────────────────────────────────────────────────

const paused = new Map(); // thread id → last time it paused

async function forget(threadId) {
  paused.delete(threadId);
  await checkpointer.deleteThread(threadId);
}

async function sweep() {
  const now = Date.now();
  for (const [threadId, at] of paused) if (now - at > THREAD_TTL_MS) await forget(threadId);
}

/** The question this thread is paused on, if any: the interrupt's value. */
async function pausedOn(config) {
  if (!paused.has(config.configurable.thread_id)) return null;
  const snapshot = await checkpointer.getTuple(config) ? await graph.getState(config) : null;
  const task = snapshot && snapshot.tasks.find((t) => t.interrupts && t.interrupts.length);
  return task ? task.interrupts[0].value : null;
}

/** Does this message answer the paused question? Anything else starts afresh. */
function answers(question, message) {
  const intent = understanding.ruleIntent(message);
  if (question.kind === 'confirm') return ['confirm', 'deny', 'cancel'].includes(intent);
  if (question.kind === 'pick') return status.referenceIn(message) !== null || ['deny', 'cancel'].includes(intent);
  return false;
}

/** Same arguments and reply as agentFormFiller.continueFormFilling. */
async function runTurn(sessionId, message, user, _unused = [], attachedFile = null, options = {}) {
  await sweep();
  // One thread per person and chat: someone else's session id resumes nothing.
  const threadId = `${user.user_id}:${sessionId}`;
  const config = { configurable: { thread_id: threadId } };
  const turn = { sessionId, message, user, attachedFile, options: options || {} };

  const question = await pausedOn(config);
  let result;
  if (question && !attachedFile && answers(question, message)) {
    result = await graph.invoke(new Command({ resume: String(message || '') }), config);
  } else {
    if (question || paused.has(threadId)) await forget(threadId);
    result = await graph.invoke({ turn, job: null, output: null }, config);
  }

  const asked = result.__interrupt__ && result.__interrupt__[0];
  if (asked) {
    paused.set(threadId, Date.now());
    return localize(asked.value.reply, turn);
  }
  await forget(threadId);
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

module.exports = { runTurn, chatTurn, engineName, _graph: graph, _paused: paused };
