/**
 * CIVIC-KALKI — civic assistant as a LangGraph graph (docs/AGENT_GRAPH_PLAN.md).
 *
 * Turned on with AGENT_ENGINE=graph; the default ("classic") calls the filing
 * engine directly.
 *
 *                                 ┌─► check_status ─┐
 *   START → understand → next_job ┼─► escalate ─────┼─► next_job … → finish → END
 *                                 └─► file_request ─┘
 *
 *   understand    the jobs in this message, by rules (services/agentJobs.js):
 *                 usually one; "status of PR-00012 and there is a broken light
 *                 on MG Road" is two. Status and escalation first, the report last.
 *   next_job      takes the next job off the queue, or goes to finish.
 *   check_status  (G2) read only: the latest requests, or one by reference.
 *   escalate      (G3) the citizen's own request moves on in its workflow
 *                 (services/agentEscalate.js). It pauses with LangGraph's
 *                 interrupt(): "Which one?" when several could go, and always
 *                 "Shall I escalate PR-…? yes/no". Jobs after it wait.
 *   file_request  (G1) today's engine (agentFormFiller), unchanged.
 *   finish        hands the replies to runTurn, which joins them into one.
 *
 * A half-filled report is kept through status and escalation, and its question
 * (or summary card) is asked again afterwards.
 *
 * Pauses are kept by an in-memory checkpointer (MemorySaver), one thread per
 * user and chat session, for 30 minutes like the engine's own sessions. A
 * thread is deleted as soon as its turn ends without a pause. No new tables.
 */

const { StateGraph, Annotation, START, END, interrupt, Command, MemorySaver } = require('@langchain/langgraph');
const engine = require('./agentFormFiller');
const status = require('./agentStatus');
const escalation = require('./agentEscalate');
const language = require('./agentLanguage');
const understanding = require('./agentIntentRouter');
const { splitJobs } = require('./agentJobs');
const { executeWorkflowTransition } = require('./workflowEngine');

const JOBS = ['file_request', 'check_status', 'escalate'];
const THREAD_TTL_MS = 30 * 60 * 1000;
const YES_NO = [{ label: 'Yes', value: 'yes' }, { label: 'No', value: 'no' }];

const ChatState = Annotation.Root({
  /** { sessionId, message, user, attachedFile, options } for this turn. */
  turn: Annotation(),
  /** Jobs still to do: [{ job, text }]. */
  jobs: Annotation(),
  /** The job being done now: { job, text }. */
  current: Annotation(),
  /** Each job's reply, in order: [{ job, reply }]. */
  replies: Annotation({ reducer: (a, b) => a.concat(b), default: () => [] }),
});

const isCitizen = (user) => String(user.role || '').toLowerCase() === 'citizen';

function localize(reply, turn) {
  const lang = language.replyLanguage(turn.options && turn.options.lang, turn.message);
  return language.localizeReply(reply, lang);
}

/** The jobs in this message. Rules only. */
function understand(state) {
  const { sessionId, message, user, attachedFile, options } = state.turn;
  // An attachment or summary-card edits always belong to the report.
  if (attachedFile || (options && options.edits)) return { jobs: [{ job: 'file_request', text: message }] };
  const midReport = Boolean(engine.activeService(sessionId, user));
  return { jobs: splitJobs(message, { midReport, canEscalate: isCitizen(user) }) };
}

function nextJob(state) {
  const [current, ...rest] = state.jobs || [];
  return { current: current || null, jobs: rest };
}

async function fileRequest(state) {
  const { sessionId, user, attachedFile, options } = state.turn;
  const reply = await engine.continueFormFilling(sessionId, state.current.text, user, [], attachedFile, options);
  return { replies: [{ job: 'file_request', reply }] };
}

async function checkStatus(state) {
  const { user } = state.turn;
  const text = state.current.text;
  let answer = await status.statusAnswer(user, text);
  // A record that could be escalated now: say how.
  if (answer.entity_id && isCitizen(user)) {
    const c = await escalation.check(user, answer.entity_id);
    if (c.ok) answer = { ...answer, text: `${answer.text} You can ask me to ${escalation.moveWords(c.action)} it: say "escalate ${c.ref}".` };
  }
  return { replies: [{ job: 'check_status', reply: await localize(answer, state.turn) }] };
}

async function escalate(state) {
  const { user } = state.turn;
  const text = state.current.text;
  const done = async (reply) => ({ replies: [{ job: 'escalate', reply: await localize(reply, state.turn) }] });

  // 1. Which request.
  let id = status.referenceIn(text);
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

function finish() {
  return {};
}

const checkpointer = new MemorySaver();

const graph = new StateGraph(ChatState)
  .addNode('understand', understand)
  .addNode('next_job', nextJob)
  .addNode('file_request', fileRequest)
  .addNode('check_status', checkStatus)
  .addNode('escalate', escalate)
  .addNode('finish', finish)
  .addEdge(START, 'understand')
  .addEdge('understand', 'next_job')
  .addConditionalEdges('next_job', (state) => {
    if (!state.current) return 'finish';
    return JOBS.includes(state.current.job) ? state.current.job : 'file_request';
  }, { file_request: 'file_request', check_status: 'check_status', escalate: 'escalate', finish: 'finish' })
  .addEdge('file_request', 'next_job')
  .addEdge('check_status', 'next_job')
  .addEdge('escalate', 'next_job')
  .addEdge('finish', END)
  .compile({ checkpointer });

// ── One reply from several ──────────────────────────────────────────────────

/** Put earlier answers in front of a reply; a summary card carries them in its lead. */
function withPrefix(reply, before) {
  if (!before.length) return reply;
  const head = before.join('\n\n');
  const out = { ...reply, text: `${head}\n\n${reply.text || ''}`.trim() };
  if (reply.type === 'confirm') out.lead = `${head}\n\n${reply.lead || 'Here is what I will send:'}`;
  return out;
}

/**
 * Join this turn's replies. One reply comes back as it is. After status or
 * escalation, a half-filled report's question (or summary card) is asked again.
 */
async function compose(entries, turn) {
  if (!entries.length) return { type: 'guidance', text: 'Tell me what is going on, in your own words.' };
  const ranReport = entries.some((e) => e.job === 'file_request');
  const last = entries[entries.length - 1].reply;
  const sideReplies = entries.filter((e) => e.job !== 'file_request').map((e) => e.reply);

  if (!ranReport && engine.activeService(turn.sessionId, turn.user)) {
    const resumed = await engine.resumeReply(turn.sessionId, turn.user, 'Now, back to your report.');
    if (resumed) {
      const out = withPrefix(await localize(resumed, turn), sideReplies.map((r) => r.text));
      return { ...out, status: last };
    }
  }
  if (entries.length === 1) return last;
  return withPrefix(last, entries.slice(0, -1).map((e) => e.reply.text));
}

// ── Paused conversations ────────────────────────────────────────────────────

const paused = new Map(); // thread id → { at, shown }: when it paused, replies already shown

async function forget(threadId) {
  paused.delete(threadId);
  await checkpointer.deleteThread(threadId);
}

async function sweep() {
  const now = Date.now();
  for (const [threadId, p] of paused) if (now - p.at > THREAD_TTL_MS) await forget(threadId);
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
  let shown = 0;
  if (question && !attachedFile && answers(question, message)) {
    shown = paused.get(threadId).shown;
    result = await graph.invoke(new Command({ resume: String(message || '') }), config);
  } else {
    if (question || paused.has(threadId)) await forget(threadId);
    result = await graph.invoke({ turn, jobs: [], current: null }, config);
  }

  const fresh = (result.replies || []).slice(shown);
  const asked = result.__interrupt__ && result.__interrupt__[0];
  if (asked) {
    // Paused: show what is done so far, then the question. Jobs after it wait.
    paused.set(threadId, { at: Date.now(), shown: (result.replies || []).length });
    return withPrefix(await localize(asked.value.reply, turn), fresh.map((e) => e.reply.text));
  }
  await forget(threadId);
  return compose(fresh, turn);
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
