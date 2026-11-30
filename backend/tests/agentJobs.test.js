/**
 * G4 — several jobs in one message (LangGraph engine).
 *
 * Real engine, workflow and database, rules only. Status and escalation run
 * first, as written; the report runs last; an escalation still stops for its
 * own yes/no and the jobs after it wait; one reply comes back per turn.
 */

const prisma = require('../db');
const { createTestUser, cleanupAll } = require('./helpers/authHelper');
const { runTurn, _paused } = require('../services/agentGraph');
const { _sessions, clearSession } = require('../services/agentFormFiller');
const { splitJobs } = require('../services/agentJobs');
const { seedEscalation } = require('../seed');

const DAY = 24 * 60 * 60 * 1000;
const ref = (id) => `PR-${String(id).padStart(5, '0')}`;
const jobsOf = (m, o) => splitJobs(m, o).map((j) => [j.job, j.text]);

describe('G4 — several jobs in one message', () => {
  describe('splitting', () => {
    test('different jobs are split; status and escalation first, the report last', () => {
      expect(jobsOf('what is the status of PR-00012 and there is a broken streetlight on MG Road')).toEqual([
        ['check_status', 'what is the status of PR-00012'],
        ['file_request', 'there is a broken streetlight on MG Road'],
      ]);
      expect(jobsOf('there is a broken streetlight on MG Road. Also what about PR-00012?')).toEqual([
        ['check_status', 'what about PR-00012?'],
        ['file_request', 'there is a broken streetlight on MG Road'],
      ]);
      expect(jobsOf('escalate PR-00027 and report a broken light near the bus stop on FC road')).toEqual([
        ['escalate', 'escalate PR-00027'],
        ['file_request', 'report a broken light near the bus stop on FC road'],
      ]);
      expect(jobsOf('status of PR-00012 and PR-00014')).toEqual([['check_status', 'status of PR-00012'], ['check_status', 'PR-00014']]);
    });

    test('one job stays whole, exactly as typed', () => {
      expect(jobsOf('there is garbage and a bad smell near the market')).toEqual([['file_request', 'there is garbage and a bad smell near the market']]);
      expect(jobsOf('any update on PR-00012 and when will it be fixed?')).toEqual([['check_status', 'any update on PR-00012 and when will it be fixed?']]);
      expect(jobsOf('my requests please')).toEqual([['check_status', 'my requests please']]);
      expect(jobsOf('There is a pothole outside my building')).toEqual([['file_request', 'There is a pothole outside my building']]);
    });

    test('only a citizen is offered escalation', () => {
      expect(jobsOf('escalate PR-00012', { canEscalate: false })).toEqual([['check_status', 'escalate PR-00012']]);
    });

    test('in the middle of a report, a short leftover answers the report', () => {
      expect(jobsOf('my requests and severe', { midReport: true })).toEqual([['check_status', 'my requests'], ['file_request', 'severe']]);
    });
  });

  describe('in the conversation', () => {
    let citizen, citizenUser, grievance;
    let seq = 0;
    const sid = () => `jobs-${Date.now()}-${seq += 1}`;
    const say = (id, text) => runTurn(id, text, citizenUser);
    const savedKey = process.env.GEMINI_API_KEY;

    async function record(days, name) {
      const e = await prisma.entity.create({ data: { entity_type_id: grievance.entity_type_id, owner_user_id: citizen.user.user_id, name, status: 'submitted' } });
      await prisma.approvalHistory.create({ data: { entity_id: e.entity_id, actor_user_id: citizen.user.user_id, from_status: 'draft', to_status: 'submitted', created_date: new Date(Date.now() - days * DAY) } });
      return e;
    }
    const statusOf = async (e) => (await prisma.entity.findUnique({ where: { entity_id: e.entity_id } })).status;

    beforeAll(async () => {
      delete process.env.GEMINI_API_KEY;
      citizen = await createTestUser({ role: 'citizen' });
      citizenUser = { user_id: citizen.user.user_id, role: 'citizen', name: citizen.user.name };
      grievance = await prisma.entityType.findFirst({ where: { name: 'Grievance' } });
      await seedEscalation(prisma);
    });

    afterEach(async () => {
      await prisma.approvalHistory.deleteMany({ where: { entity: { owner_user_id: citizen.user.user_id } } });
      await prisma.auditLog.deleteMany({ where: { entity: { owner_user_id: citizen.user.user_id } } });
      await prisma.entity.deleteMany({ where: { owner_user_id: citizen.user.user_id } });
    });

    afterAll(async () => {
      if (savedKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = savedKey;
      await cleanupAll();
      await prisma.$disconnect();
    });

    test('status and a new report in one message: the answer, then the report\'s first question', async () => {
      const e = await record(1, 'Overflowing garbage bin');
      const id = sid();
      const r = await say(id, `what is the status of ${ref(e.entity_id)} and there is a pothole outside my building`);
      expect(r.type).toBe('question');
      expect(r.text).toMatch(new RegExp(`^\\*\\*${ref(e.entity_id)}\\*\\* Overflowing garbage bin: received, waiting for review`));
      expect(_sessions.get(id).service).toBeTruthy(); // the report has started
      expect(_sessions.get(id).said.join(' ')).toMatch(/pothole outside my building/);
      expect(_sessions.get(id).said.join(' ')).not.toMatch(/status/);
      clearSession(id);
    });

    test('two status questions: both answered, in order', async () => {
      const a = await record(1, 'Garbage bin');
      const b = await record(1, 'Water leak');
      const r = await say(sid(), `status of ${ref(a.entity_id)} and ${ref(b.entity_id)}`);
      expect(r.text.indexOf(ref(a.entity_id))).toBeLessThan(r.text.indexOf(ref(b.entity_id)));
      expect(r.text).toMatch(/Garbage bin[\s\S]*Water leak/);
    });

    test('escalate and status: the escalation asks first, and the status waits for the answer', async () => {
      const a = await record(5, 'Broken streetlight');
      const b = await record(1, 'Water leak');
      const id = sid();
      const q = await say(id, `escalate ${ref(a.entity_id)} and what about ${ref(b.entity_id)}?`);
      expect(q.text).toMatch(/^Shall I escalate/);
      expect(q.text).not.toMatch(/Water leak/);
      const r = await say(id, 'yes');
      expect(await statusOf(a)).toBe('escalated');
      expect(r.text).toMatch(/is escalated[\s\S]*Water leak: received, waiting for review/);
      expect(_paused.size).toBe(0);
    });

    test('status then escalate: the status answer comes with the question, and is not repeated after yes', async () => {
      const a = await record(5, 'Broken streetlight');
      const b = await record(1, 'Water leak');
      const id = sid();
      const q = await say(id, `what about ${ref(b.entity_id)}? Also escalate ${ref(a.entity_id)}`);
      expect(q.text).toMatch(/Water leak: received[\s\S]*Shall I escalate/);
      expect(q.options.map((o) => o.value)).toEqual(['yes', 'no']);
      const r = await say(id, 'yes');
      expect(r.text).toMatch(/is escalated/);
      expect(r.text).not.toMatch(/Water leak/);
    });

    test('escalate and a new report: yes escalates, then the report begins', async () => {
      const a = await record(5, 'Broken streetlight');
      const id = sid();
      const q = await say(id, `escalate ${ref(a.entity_id)} and there is a pothole outside my building`);
      expect(q.text).toMatch(/^Shall I escalate/);
      expect(_sessions.get(id)).toBeFalsy(); // the report waits
      const r = await say(id, 'yes');
      expect(await statusOf(a)).toBe('escalated');
      expect(r.type).toBe('question');
      expect(r.text).toMatch(/is escalated[\s\S]*\?$/);
      expect(_sessions.get(id).service).toBeTruthy();
      clearSession(id);
    });

    test('no to the escalation still does the jobs after it', async () => {
      const a = await record(5, 'Broken streetlight');
      const b = await record(1, 'Water leak');
      const id = sid();
      await say(id, `escalate ${ref(a.entity_id)} and what about ${ref(b.entity_id)}?`);
      const r = await say(id, 'no');
      expect(await statusOf(a)).toBe('submitted');
      expect(r.text).toMatch(/left \*\*PR-\d+\*\* as it is[\s\S]*Water leak/);
    });

    test('in the middle of a report: status and an answer in one message', async () => {
      const a = await record(1, 'Garbage bin');
      const id = sid();
      await say(id, "There's a pothole outside my building");
      await say(id, 'infrastructure');
      expect(_sessions.get(id).asked).toBe('severity');
      const r = await say(id, `what about ${ref(a.entity_id)} and severe`);
      expect(r.text).toMatch(/Garbage bin: received, waiting for review/);
      expect(_sessions.get(id).draft.severity).toBe('Severe');
      expect(_sessions.get(id).asked).not.toBe('severity');
      clearSession(id);
    });
  });
});
