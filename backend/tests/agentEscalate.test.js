/**
 * G3 — escalate a request from the civic assistant (LangGraph engine).
 *
 * Real engine, workflow and database, rules only. The move comes from the
 * module's workflow (seed.js ESCALATION_TRANSITIONS for Grievance); it is
 * offered only after the module's waiting time; the citizen always says yes
 * first (LangGraph interrupt), and it goes through the workflow engine.
 */

const prisma = require('../db');
const { createTestUser, cleanupAll } = require('./helpers/authHelper');
const { runTurn, _paused } = require('../services/agentGraph');
const { _sessions, clearSession } = require('../services/agentFormFiller');
const { validateWorkflowTransition } = require('../services/workflowEngine');
const { writeAsks, readAsks } = require('../services/assistantSettings');
const { seedEscalation } = require('../seed');
const { isEscalateRequest } = require('../services/agentEscalate');

const DAY = 24 * 60 * 60 * 1000;
const ref = (id) => `PR-${String(id).padStart(5, '0')}`;

describe('G3 — escalate through the graph', () => {
  let citizen, citizenUser, stranger, strangerUser, director, grievance, movement, savedAsks, savedRow;
  let seq = 0;
  const sid = () => `escalate-${Date.now()}-${seq += 1}`;
  const say = (id, text, who = citizenUser) => runTurn(id, text, who);
  const savedKey = process.env.GEMINI_API_KEY;

  /** A sent grievance that has waited `days` days in "submitted". */
  async function record(days, { owner = citizen, type = null, name = 'Broken streetlight near the park' } = {}) {
    const e = await prisma.entity.create({
      data: { entity_type_id: (type || grievance).entity_type_id, owner_user_id: owner.user.user_id, name, status: 'submitted' },
    });
    await prisma.approvalHistory.create({
      data: { entity_id: e.entity_id, actor_user_id: owner.user.user_id, from_status: 'draft', to_status: 'submitted', created_date: new Date(Date.now() - days * DAY) },
    });
    return e;
  }
  const statusOf = async (e) => (await prisma.entity.findUnique({ where: { entity_id: e.entity_id } })).status;

  beforeAll(async () => {
    delete process.env.GEMINI_API_KEY;
    citizen = await createTestUser({ role: 'citizen' });
    stranger = await createTestUser({ role: 'citizen' });
    director = await createTestUser({ role: 'director' });
    citizenUser = { user_id: citizen.user.user_id, role: 'citizen', name: citizen.user.name };
    strangerUser = { user_id: stranger.user.user_id, role: 'citizen', name: stranger.user.name };
    grievance = await prisma.entityType.findFirst({ where: { name: 'Grievance' } });
    movement = await prisma.entityType.findFirst({ where: { name: 'Movement' } });
    await seedEscalation(prisma);
    savedAsks = await readAsks(prisma, grievance.entity_type_id);
    const row = await prisma.dashboardMaster.findFirst({ where: { entity_type_id: grievance.entity_type_id, widget_name: 'assistant_config' }, orderBy: { dashboard_id: 'desc' } });
    savedRow = row ? { id: row.dashboard_id, filter: row.filter } : null;
  });

  afterEach(async () => {
    // Each test owns its records; none should be left for the next one to pick from.
    await prisma.approvalHistory.deleteMany({ where: { entity: { owner_user_id: { in: [citizen.user.user_id, stranger.user.user_id] } } } });
    await prisma.auditLog.deleteMany({ where: { entity: { owner_user_id: { in: [citizen.user.user_id, stranger.user.user_id] } } } });
    await prisma.entity.deleteMany({ where: { owner_user_id: { in: [citizen.user.user_id, stranger.user.user_id] } } });
    // Put the module's settings row back exactly as it was.
    if (savedRow) await prisma.dashboardMaster.update({ where: { dashboard_id: savedRow.id }, data: { filter: savedRow.filter } });
    else await prisma.dashboardMaster.deleteMany({ where: { entity_type_id: grievance.entity_type_id, widget_name: 'assistant_config' } });
  });

  afterAll(async () => {
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = savedKey;
    await cleanupAll();
    await prisma.$disconnect();
  });

  test('what counts as asking to escalate', () => {
    expect(isEscalateRequest('please escalate PR-00012')).toBe(true);
    expect(isEscalateRequest('nothing has happened on my complaint')).toBe(true);
    expect(isEscalateRequest('take it to a higher authority')).toBe(true);
    expect(isEscalateRequest('There is a pothole outside my building')).toBe(false);
    // Mid-report, only the word itself: a description stays part of the report.
    expect(isEscalateRequest('no action for a week', { midReport: true })).toBe(false);
    expect(isEscalateRequest('escalate PR-00012', { midReport: true })).toBe(true);
  });

  test('asks first; yes moves it through the workflow, audited, and the director can decide', async () => {
    const e = await record(5);
    const id = sid();
    const q = await say(id, `escalate ${ref(e.entity_id)}`);
    expect(q.type).toBe('question');
    expect(q.text).toBe(`Shall I escalate **${ref(e.entity_id)}** Broken streetlight near the park? It has waited 5 days. Then the director looks at it.`);
    expect(q.options.map((o) => o.value)).toEqual(['yes', 'no']);
    expect(await statusOf(e)).toBe('submitted'); // nothing yet

    const done = await say(id, 'yes');
    expect(done.type).toBe('escalated');
    expect(done.text).toMatch(/is escalated, and the director looks at it next/);
    expect(await statusOf(e)).toBe('escalated');
    const history = await prisma.approvalHistory.findMany({ where: { entity_id: e.entity_id }, orderBy: { approval_history_id: 'asc' } });
    expect(history.map((h) => `${h.from_status}>${h.to_status}`)).toEqual(['draft>submitted', 'submitted>escalated']);
    expect(history[1].actor_user_id).toBe(citizen.user.user_id);
    expect(history[1].reason).toMatch(/through the civic assistant after 5 day/);
    const audit = await prisma.auditLog.findFirst({ where: { entity_id: e.entity_id, action: 'status_transition' } });
    expect(audit.actor_user_id).toBe(citizen.user.user_id);

    const fresh = await prisma.entity.findUnique({ where: { entity_id: e.entity_id } });
    const v = await validateWorkflowTransition({ entity: fresh, targetStatus: 'approved', actorRole: 'director', actorUserId: director.user.user_id });
    expect(v.allowed).toBe(true);
    expect(_paused.size).toBe(0); // nothing left paused
  });

  test('the director gets it in their queue; no other citizen hears about it', async () => {
    const { getNotificationFeed } = require('../services/notificationFeed');
    const e = await record(5);
    const id = sid();
    await say(id, `escalate ${ref(e.entity_id)}`);
    await say(id, 'yes');
    const directorUser = { user_id: director.user.user_id, role: 'director' };
    const queue = (await getNotificationFeed(directorUser, { limit: 100 })).filter((n) => n.kind === 'queue' && n.entity_id === e.entity_id);
    expect(queue).toHaveLength(1);
    const theirs = (await getNotificationFeed(strangerUser, { limit: 100 })).filter((n) => n.entity_id === e.entity_id);
    expect(theirs).toHaveLength(0);
    // Nobody is notified of their own action (notificationFeed rule): the citizen escalated it.
    const own = (await getNotificationFeed(citizenUser, { limit: 100 })).filter((n) => n.entity_id === e.entity_id && n.to_status === 'escalated');
    expect(own).toHaveLength(0);
  });

  test('no leaves it as it is', async () => {
    const e = await record(5);
    const id = sid();
    await say(id, `escalate ${ref(e.entity_id)}`);
    const r = await say(id, 'no');
    expect(r.text).toMatch(/left \*\*PR-\d+\*\* as it is/);
    expect(await statusOf(e)).toBe('submitted');
  });

  test('too soon: says when it can be escalated; the wait is a module setting', async () => {
    const e = await record(1);
    const r = await say(sid(), `escalate ${ref(e.entity_id)}`);
    expect(r.type).toBe('status');
    expect(r.text).toMatch(/for 1 day\. It can be escalated after 3 days, so in 2 more days\./);

    await writeAsks(prisma, grievance.entity_type_id, { ...savedAsks, escalate_after_days: 0 });
    const q = await say(sid(), `escalate ${ref(e.entity_id)}`);
    expect(q.type).toBe('question');
  });

  test('saving the ask switches keeps the escalation wait', async () => {
    await writeAsks(prisma, grievance.entity_type_id, { ...savedAsks, escalate_after_days: 7 });
    await writeAsks(prisma, grievance.entity_type_id, { ask_area: true, ask_spot: false, ask_photo: true });
    expect((await readAsks(prisma, grievance.entity_type_id)).escalate_after_days).toBe(7);
  });

  test('someone else\'s request: not found, nothing revealed, nothing changed', async () => {
    const e = await record(5);
    const r = await say(sid(), `escalate ${ref(e.entity_id)}`, strangerUser);
    expect(r.text).toMatch(/could not find/);
    expect(r.text).not.toMatch(/streetlight/i);
    expect(await statusOf(e)).toBe('submitted');
  });

  test('another person cannot answer a paused question with the same chat id', async () => {
    const e = await record(5);
    const id = sid();
    await say(id, `escalate ${ref(e.entity_id)}`);
    await say(id, 'yes', strangerUser);
    expect(await statusOf(e)).toBe('submitted');
  });

  test('"nothing happened yet" with several waiting: which one, then yes', async () => {
    const a = await record(6, { name: 'Overflowing garbage bin' });
    const b = await record(4, { name: 'Water leak on the lane' });
    await record(1, { name: 'Too recent to escalate' });
    const id = sid();
    const pick = await say(id, 'nothing has happened on my complaints');
    expect(pick.text).toBe('Which request should I escalate?');
    expect(pick.options.map((o) => o.value).sort()).toEqual([ref(a.entity_id), ref(b.entity_id)].sort());
    const q = await say(id, ref(b.entity_id));
    expect(q.text).toMatch(/Water leak on the lane\? It has waited 4 days/);
    await say(id, 'yes');
    expect(await statusOf(b)).toBe('escalated');
    expect(await statusOf(a)).toBe('submitted');
  });

  test('one waiting: straight to "Shall I…?"', async () => {
    const e = await record(5);
    const q = await say(sid(), 'still not fixed, please follow up');
    expect(q.text).toMatch(new RegExp(`Shall I escalate \\*\\*${ref(e.entity_id)}\\*\\*`));
  });

  test('nothing to escalate: said plainly', async () => {
    await record(1);
    const r = await say(sid(), 'please escalate my complaint');
    expect(r.text).toMatch(/None of your requests can be escalated right now/);
  });

  test('a different message instead of yes/no starts afresh, and a later yes changes nothing', async () => {
    const e = await record(5);
    const id = sid();
    await say(id, `escalate ${ref(e.entity_id)}`);
    const r = await say(id, "There's a pothole outside my building");
    expect(r.type).toBe('question'); // the report starts
    expect(r.text).not.toMatch(/escalate/i);
    await say(id, 'yes');
    expect(await statusOf(e)).toBe('submitted');
    clearSession(id);
  });

  test('a module whose workflow gives the citizen no such move: cannot be escalated', async () => {
    const e = await record(9, { type: movement });
    const r = await say(sid(), `escalate ${ref(e.entity_id)}`);
    expect(r.text).toMatch(/cannot be escalated from here at this stage/);
    expect(await statusOf(e)).toBe('submitted');
  });

  test('a status answer says when a request can be escalated', async () => {
    const e = await record(5);
    const r = await say(sid(), `what about ${ref(e.entity_id)}?`);
    expect(r.text).toContain(`say "escalate ${ref(e.entity_id)}"`);
  });

  test('in the middle of a report: escalate, then back to the same question with nothing lost', async () => {
    const e = await record(5);
    const id = sid();
    await say(id, "There's a pothole outside my building");
    await say(id, 'infrastructure');
    const s = _sessions.get(id);
    const asked = s.asked;
    const draft = { ...s.draft };
    const q = await say(id, `escalate ${ref(e.entity_id)}`);
    expect(q.text).toMatch(/^Shall I escalate/);
    const r = await say(id, 'yes');
    expect(await statusOf(e)).toBe('escalated');
    expect(r.type).toBe('question');
    expect(r.text).toMatch(/is escalated[\s\S]*Now, back to your report\./);
    expect(_sessions.get(id).asked).toBe(asked);
    expect(_sessions.get(id).draft).toEqual(draft);
    clearSession(id);
  });
});
