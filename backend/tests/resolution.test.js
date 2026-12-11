/**
 * Resolution steps after approval (docs/PLAN.md "Resolution steps"), Grievance:
 *   approved → in_progress → resolved → closed, or resolved → reopened → …
 * Checks who may take each step, that notes are required where the citizen
 * needs to know why, that the record stays public and locked, that the bell
 * tells the right people, and that escalation is not offered past approval.
 */

const request = require('supertest');
const app = require('../index');
const prisma = require('../db');
const { createTestUser, cleanupAll } = require('./helpers/authHelper');
const { seedResolution } = require('../seed');
const { getNotificationFeed } = require('../services/notificationFeed');
const escalate = require('../services/agentEscalate');
const publicStages = require('../services/publicStages');

const CSRF = { 'X-Requested-With': 'ck-web' };
const tag = `RES${Date.now()}`;
const WARD = `${tag} Ward`;

describe('Resolution steps — work started, fixed, confirmed or reopened', () => {
  let owner, otherCitizen, coord, otherCoord, director;
  let grievanceTypeId;

  const makeApproved = () => prisma.entity.create({
    data: { entity_type_id: grievanceTypeId, owner_user_id: owner.user.user_id, name: `${tag} pothole`, area: WARD, status: 'approved' },
  });
  const move = (who, entity, to_status, reason) => request(app)
    .post(`/entities/${entity.entity_id}/transition`).set(CSRF).set(who.headers)
    .send(reason === undefined ? { to_status } : { to_status, reason });
  const statusOf = async (entity) => (await prisma.entity.findUnique({ where: { entity_id: entity.entity_id } })).status;

  beforeAll(async () => {
    const type = await prisma.entityType.findFirst({ where: { name: 'Grievance' } });
    grievanceTypeId = type.entity_type_id;
    await seedResolution(prisma);
    await publicStages.refresh();
    owner = await createTestUser({ role: 'citizen' });
    otherCitizen = await createTestUser({ role: 'citizen' });
    coord = await createTestUser({ role: 'coordinator_area', assignedArea: WARD });
    otherCoord = await createTestUser({ role: 'coordinator_area', assignedArea: `${tag} Elsewhere` });
    director = await createTestUser({ role: 'director' });
  });

  afterAll(async () => {
    await cleanupAll();
    await prisma.$disconnect();
  });

  test('what follows approval comes from each module\'s own workflow, not from status names', () => {
    const rows = [
      // A module that goes on after approval.
      { entity_type_id: 1, trigger: 'submitted', action: 'approved' },
      { entity_type_id: 1, trigger: 'approved', action: 'in_progress' },
      { entity_type_id: 1, trigger: 'in_progress', action: 'resolved' },
      { entity_type_id: 1, trigger: 'resolved', action: 'closed' },
      { entity_type_id: 1, trigger: 'resolved', action: 'reopened' },
      { entity_type_id: 1, trigger: 'reopened', action: 'in_progress' },
      { entity_type_id: 1, trigger: 'approved', action: 'rejected' },
      // Same names, never approved (like Donation Transaction): stays private.
      { entity_type_id: 2, trigger: 'recorded', action: 'in_progress' },
      { entity_type_id: 2, trigger: 'in_progress', action: 'closed' },
      // Ends at approval.
      { entity_type_id: 3, trigger: 'submitted', action: 'approved' },
    ];
    const map = publicStages.compute(rows);
    expect([...map.get(1)].sort()).toEqual(['approved', 'closed', 'in_progress', 'reopened', 'resolved']);
    expect(map.has(2)).toBe(false);
    expect(map.has(3)).toBe(false);
  });

  test('a closed record of a module that is never approved stays private', async () => {
    const donation = await prisma.entityType.findFirst({ where: { name: 'Donation Transaction' } });
    if (!donation) return;
    const closed = await prisma.entity.create({
      data: { entity_type_id: donation.entity_type_id, name: `${tag} donation`, area: WARD, status: 'closed' },
    });
    // Private records answer as if they did not exist.
    expect((await request(app).get(`/entities/${closed.entity_id}`).set(CSRF)).status).toBe(404);
    const list = await request(app).get('/entities').query({ limit: 100, area: WARD }).set(CSRF);
    expect(list.body.data.map((r) => r.entity_id)).not.toContain(closed.entity_id);
  });

  test('seeding the resolution rows twice adds nothing the second time', async () => {
    expect(await seedResolution(prisma)).toBe(0);
  });

  test('full path: start work, mark fixed with a note, citizen confirms → closed', async () => {
    const e = await makeApproved();

    expect((await move(coord, e, 'in_progress')).status).toBe(200);
    expect(await statusOf(e)).toBe('in_progress');

    const fixed = await move(coord, e, 'resolved', 'Pothole filled and road resurfaced.');
    expect(fixed.status).toBe(200);

    expect((await move(owner, e, 'closed')).status).toBe(200);
    expect(await statusOf(e)).toBe('closed');

    // Closed is the end: nobody has a move from it.
    expect((await move(coord, e, 'in_progress')).status).toBe(400);
    expect((await move(owner, e, 'reopened', 'Broken again')).status).toBe(400);

    const history = await prisma.approvalHistory.findMany({ where: { entity_id: e.entity_id }, orderBy: { approval_history_id: 'asc' } });
    expect(history.map((h) => h.to_status)).toEqual(['in_progress', 'resolved', 'closed']);
    expect(history[1].reason).toBe('Pothole filled and road resurfaced.');
  });

  test('a note is required to mark it fixed and to reopen it', async () => {
    const e = await makeApproved();
    await move(coord, e, 'in_progress');

    const noNote = await move(coord, e, 'resolved');
    expect(noNote.status).toBe(400);
    expect(noNote.body.error).toMatch(/what was done/);
    expect((await move(coord, e, 'resolved', '   ')).status).toBe(400);
    expect(await statusOf(e)).toBe('in_progress');

    await move(coord, e, 'resolved', 'Filled.');
    const noReason = await move(owner, e, 'reopened');
    expect(noReason.status).toBe(400);
    expect(noReason.body.error).toMatch(/still wrong/);
    expect(await statusOf(e)).toBe('resolved');
  });

  test('reopened goes back to the ward coordinator, who can fix it again', async () => {
    const e = await makeApproved();
    await move(coord, e, 'in_progress');
    await move(coord, e, 'resolved', 'Filled.');

    expect((await move(owner, e, 'reopened', 'It opened up again after the rain.')).status).toBe(200);
    expect(await statusOf(e)).toBe('reopened');

    expect((await move(coord, e, 'resolved', 'Re-filled with asphalt this time.')).status).toBe(200);
    expect((await move(owner, e, 'closed')).status).toBe(200);
  });

  test('only the right people may take each step', async () => {
    const e = await makeApproved();
    // Not their ward, not their role.
    expect((await move(otherCoord, e, 'in_progress')).status).toBe(400);
    expect((await move(director, e, 'in_progress')).status).toBe(400);
    expect((await move(owner, e, 'in_progress')).status).toBe(400);
    expect(await statusOf(e)).toBe('approved');

    await move(coord, e, 'in_progress');
    await move(coord, e, 'resolved', 'Filled.');
    // Only the citizen who reported it confirms or reopens; not another citizen, not staff.
    expect((await move(otherCitizen, e, 'closed')).status).toBe(400);
    expect((await move(coord, e, 'closed')).status).toBe(400);
    expect(await statusOf(e)).toBe('resolved');
  });

  test('the record stays locked and public through the resolution steps', async () => {
    const e = await makeApproved();
    await move(coord, e, 'in_progress');

    const edit = await request(app).put(`/entities/${e.entity_id}`).set(CSRF).set(coord.headers).send({ name: `${tag} renamed` });
    expect(edit.status).toBe(409);

    const anon = await request(app).get(`/entities/${e.entity_id}`).set(CSRF);
    expect(anon.status).toBe(200);

    const list = await request(app).get('/entities').query({ limit: 100, area: WARD }).set(CSRF);
    expect(list.status).toBe(200);
    expect(list.body.data.map((r) => r.entity_id)).toContain(e.entity_id);
  });

  test('the bell: approved reaches the ward coordinator; fixed reaches the citizen', async () => {
    const e = await makeApproved();
    // The director's approval is what puts it in the coordinator's queue.
    await prisma.auditLog.create({
      data: { entity_id: e.entity_id, actor_user_id: director.user.user_id, action: 'status_transition', user: director.user.name, old_status: 'coordinator_approved', new_status: 'approved' },
    });
    const coordFeed = await getNotificationFeed(coord.user);
    expect(coordFeed.some((n) => n.entity_id === e.entity_id && n.kind === 'queue')).toBe(true);
    const otherFeed = await getNotificationFeed(otherCoord.user);
    expect(otherFeed.some((n) => n.entity_id === e.entity_id)).toBe(false);

    await move(coord, e, 'in_progress');
    await move(coord, e, 'resolved', 'Filled.');
    const ownerFeed = await getNotificationFeed(owner.user);
    expect(ownerFeed.some((n) => n.entity_id === e.entity_id && n.to_status === 'resolved')).toBe(true);
    const strangerFeed = await getNotificationFeed(otherCitizen.user);
    expect(strangerFeed.some((n) => n.entity_id === e.entity_id)).toBe(false);
  });

  test('escalation is not offered past approval, so confirm/reopen are never sold as escalation', async () => {
    const e = await makeApproved();
    await move(coord, e, 'in_progress');
    await move(coord, e, 'resolved', 'Filled.');
    const result = await escalate.check(owner.user, e.entity_id);
    expect(result.ok).toBe(false);
    const offered = await escalate.candidates(owner.user);
    expect(offered.map((c) => c.entity?.entity_id ?? c.entity_id)).not.toContain(e.entity_id);
  });
});
