/**
 * G2 — status in the middle of a conversation (LangGraph engine).
 *
 * Real engine, real database, rules only (no AI key). A status question goes to
 * the check_status node; a half-filled report is kept and its question asked again.
 */

const prisma = require('../db');
const { createTestUser, cleanupAll } = require('./helpers/authHelper');
const { _sessions, clearSession, continueFormFilling } = require('../services/agentFormFiller');
const { runTurn } = require('../services/agentGraph');
const { isStatusQuestion, referenceIn } = require('../services/agentStatus');

describe('G2 — status mid-conversation through the graph', () => {
  const WARD = `Statusward${Date.now()}`;
  const OTHER_WARD = `Statusother${Date.now()}`;
  let citizen, citizenUser, stranger, strangerUser, coordUser, otherCoordUser, wardRow, otherWardRow;
  let filed; // { entity_id, reference }
  let seq = 0;
  const savedKey = process.env.GEMINI_API_KEY;
  const sid = () => `graph-status-${Date.now()}-${seq += 1}`;
  const say = (id, text, who = citizenUser) => runTurn(id, text, who);
  const isOptionalAsk = (id) => {
    const s = _sessions.get(id);
    if (!s || !s.asked) return false;
    if (['__place', '__photo'].includes(s.asked)) return true;
    const f = s.service && s.service.fields.find((x) => x.key === s.asked);
    return Boolean(f && !f.mandatory && f.chatAsk);
  };
  const skipExtras = async (id, r) => {
    let out = r;
    while (out.type === 'question' && isOptionalAsk(id)) out = await say(id, 'skip');
    return out;
  };
  /** A pothole report up to the summary card. */
  const toSummary = async (id) => {
    await say(id, "There's a pothole outside my building");
    await say(id, 'infrastructure');
    await say(id, 'severe');
    return skipExtras(id, await say(id, WARD));
  };

  beforeAll(async () => {
    delete process.env.GEMINI_API_KEY;
    citizen = await createTestUser({ role: 'citizen' });
    stranger = await createTestUser({ role: 'citizen' });
    const coord = await createTestUser({ role: 'coordinator_area', assignedArea: WARD });
    const otherCoord = await createTestUser({ role: 'coordinator_area', assignedArea: OTHER_WARD });
    citizenUser = { user_id: citizen.user.user_id, role: 'citizen', name: citizen.user.name };
    strangerUser = { user_id: stranger.user.user_id, role: 'citizen', name: stranger.user.name };
    coordUser = { user_id: coord.user.user_id, role: 'coordinator_area', name: 'C', assignedArea: WARD };
    otherCoordUser = { user_id: otherCoord.user.user_id, role: 'coordinator_area', name: 'O', assignedArea: OTHER_WARD };
    wardRow = await prisma.jurisdictionMaster.create({ data: { name: WARD, type: 'ward', status: 'active' } });
    otherWardRow = await prisma.jurisdictionMaster.create({ data: { name: OTHER_WARD, type: 'ward', status: 'active' } });
  });

  afterAll(async () => {
    if (savedKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = savedKey;
    const owners = [citizen.user.user_id, stranger.user.user_id];
    await prisma.fileRepository.deleteMany({ where: { entity: { owner_user_id: { in: owners } } } });
    await prisma.parameterValue.deleteMany({ where: { entity: { owner_user_id: { in: owners } } } });
    await prisma.entity.updateMany({ where: { jurisdiction_id: { in: [wardRow.jurisdiction_id, otherWardRow.jurisdiction_id] } }, data: { jurisdiction_id: null } });
    await cleanupAll();
    await prisma.jurisdictionMaster.deleteMany({ where: { jurisdiction_id: { in: [wardRow.jurisdiction_id, otherWardRow.jurisdiction_id] } } });
    await prisma.$disconnect();
  });

  describe('rules', () => {
    test('reference numbers are read in several spellings', () => {
      expect(referenceIn('what about PR-00032?')).toBe(32);
      expect(referenceIn('pr 32 status')).toBe(32);
      expect(referenceIn('PR32')).toBe(32);
      expect(referenceIn('the pressure is low')).toBeNull();
    });

    test('a correction mid-report is not a status question', () => {
      expect(isStatusQuestion('update it to Aundh', { midReport: true })).toBe(false);
      expect(isStatusQuestion('what is the status of my requests', { midReport: true })).toBe(true);
      expect(isStatusQuestion('what is happening with my requests')).toBe(true);
      expect(isStatusQuestion('There is a pothole outside my building')).toBe(false);
    });
  });

  test('no requests yet: says so', async () => {
    const r = await say(sid(), 'what is happening with my requests');
    expect(r.type).toBe('status');
    expect(r.text).toMatch(/not sent anything yet/);
  });

  test('a filed request can be looked up by its reference, with its last step', async () => {
    const id = sid();
    const card = await toSummary(id);
    expect(card.type).toBe('confirm');
    const sent = await say(id, 'yes');
    expect(sent.type).toBe('submitted');
    filed = { entity_id: sent.entity_id, reference: sent.reference };

    const r = await say(sid(), `what about ${filed.reference}?`);
    expect(r.type).toBe('status');
    expect(r.reference).toBe(filed.reference);
    expect(r.text).toContain(filed.reference);
    expect(r.text).toMatch(/waiting for review/);
    expect(r.text).toMatch(/Last step: received, waiting for review on \d{4}-\d{2}-\d{2}/);
  });

  test('status in the middle of a report: answered, nothing lost, same question asked again', async () => {
    const id = sid();
    const first = await say(id, "There's a pothole outside my building");
    expect(first.type).toBe('question');
    const second = await say(id, 'infrastructure');
    expect(second.type).toBe('question');
    const s = _sessions.get(id);
    const askedBefore = s.asked;
    const draftBefore = { ...s.draft };
    const saidBefore = s.said.length;

    const r = await say(id, `status of ${filed.reference}`);
    expect(r.type).toBe('question');
    expect(r.status.reference).toBe(filed.reference);
    expect(r.text).toContain(filed.reference);
    expect(r.text).toMatch(/Now, back to your report\./);
    expect(r.progress).toBeTruthy();
    // The report is exactly where it was; the status question is not part of it.
    expect(_sessions.get(id).asked).toBe(askedBefore);
    expect(_sessions.get(id).draft).toEqual(draftBefore);
    expect(_sessions.get(id).said).toHaveLength(saidBefore);

    // And it carries on to the summary.
    const card = await skipExtras(id, await say(id, 'severe').then((x) => (x.type === 'question' && _sessions.get(id).asked === '__ward' ? say(id, WARD) : x)));
    expect(card.type).toBe('confirm');
    expect(card.text).toMatch(/Severe/);
    clearSession(id);
  });

  test('status at the summary card: the card comes back, and yes still sends it', async () => {
    const id = sid();
    await toSummary(id);
    const r = await say(id, 'show my requests');
    expect(r.type).toBe('confirm');
    expect(r.lead).toContain(filed.reference);
    expect(r.summary.length).toBeGreaterThan(0);
    expect(r.editable).toBeTruthy();
    const sent = await say(id, 'yes');
    expect(sent.type).toBe('submitted');
  });

  test('a correction at the summary card stays with the report', async () => {
    const id = sid();
    await toSummary(id);
    const r = await say(id, `update it, the area is ${OTHER_WARD}`);
    expect(r.type).toBe('confirm');
    expect(r.text).toContain(OTHER_WARD);
    expect(r.status).toBeUndefined();
    clearSession(id);
  });

  test('classic engine too: "update it, the area is …" at the summary card is a correction, not status', async () => {
    const id = sid();
    const sayClassic = (text) => continueFormFilling(id, text, citizenUser);
    await sayClassic("There's a pothole outside my building");
    await sayClassic('infrastructure');
    await sayClassic('severe');
    let r = await sayClassic(WARD);
    while (r.type === 'question' && isOptionalAsk(id)) r = await sayClassic('skip');
    expect(r.type).toBe('confirm');
    r = await sayClassic(`update it, the area is ${OTHER_WARD}`);
    expect(r.type).toBe('confirm');
    expect(r.text).toContain(OTHER_WARD);
    clearSession(id);
  });

  test('a reference reveals nothing to someone who may not see it', async () => {
    const theirs = await say(sid(), `what about ${filed.reference}`, strangerUser);
    expect(theirs.text).toMatch(/could not find/);
    expect(theirs.text).not.toMatch(/pothole/i);

    const otherArea = await say(sid(), `status ${filed.reference}`, otherCoordUser);
    expect(otherArea.text).toMatch(/could not find/);

    const ownArea = await say(sid(), `status ${filed.reference}`, coordUser);
    expect(ownArea.text).toMatch(/waiting for review/);
  });

  test('an unknown reference is said plainly', async () => {
    const r = await say(sid(), 'what about PR-999999999');
    expect(r.type).toBe('status');
    expect(r.text).toMatch(/could not find \*\*PR-999999999\*\*/);
  });
});
