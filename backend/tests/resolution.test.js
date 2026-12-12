/**
 * Resolution steps after approval (docs/PLAN.md "Resolution steps"), Grievance:
 *   approved → in_progress → resolved → closed, or resolved → reopened → …
 * Checks who may take each step, that notes are required where the citizen
 * needs to know why, that the record stays public and locked, that the bell
 * tells the right people, and that escalation is not offered past approval.
 * Proof of fix: "fixed" needs a photo (a step field, services/stepFields.js),
 * saved with the move and shown to the citizen with the note.
 */

const request = require('supertest');
const app = require('../index');
const prisma = require('../db');
const { createTestUser, cleanupAll } = require('./helpers/authHelper');
const { seedResolution } = require('../seed');
const { getNotificationFeed } = require('../services/notificationFeed');
const escalate = require('../services/agentEscalate');
const publicStages = require('../services/publicStages');
const fs = require('fs');
const path = require('path');
const { UPLOAD_DIR } = require('../services/uploadStorage');

// A 1x1 PNG: the smallest real photo.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const uploadCount = () => fs.readdirSync(UPLOAD_DIR).length;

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
  // Mark fixed: note and photo(s) as multipart, like the record page sends them.
  const fix = (who, entity, reason, photos = [{ buf: PNG, name: 'fixed.png', type: 'image/png' }]) => {
    let req = request(app).post(`/entities/${entity.entity_id}/transition`).set(CSRF).set(who.headers)
      .field('to_status', 'resolved');
    if (reason !== undefined) req = req.field('reason', reason);
    for (const ph of photos) req = req.attach('photos', ph.buf, { filename: ph.name, contentType: ph.type });
    return req;
  };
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
    // Remove the photos these tests uploaded.
    const mine = await prisma.fileRepository.findMany({ where: { entity: { name: { startsWith: tag } } }, select: { path: true } });
    for (const f of mine) if (f.path) fs.rmSync(path.join(UPLOAD_DIR, f.path), { force: true });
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

    const fixed = await fix(coord, e, 'Pothole filled and road resurfaced.');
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
    expect((await fix(coord, e, '   ')).status).toBe(400);
    expect(await statusOf(e)).toBe('in_progress');

    await fix(coord, e, 'Filled.');
    const noReason = await move(owner, e, 'reopened');
    expect(noReason.status).toBe(400);
    expect(noReason.body.error).toMatch(/still wrong/);
    expect(await statusOf(e)).toBe('resolved');
  });

  test('reopened goes back to the ward coordinator, who can fix it again', async () => {
    const e = await makeApproved();
    await move(coord, e, 'in_progress');
    await fix(coord, e, 'Filled.');

    expect((await move(owner, e, 'reopened', 'It opened up again after the rain.')).status).toBe(200);
    expect(await statusOf(e)).toBe('reopened');

    expect((await fix(coord, e, 'Re-filled with asphalt this time.')).status).toBe(200);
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
    await fix(coord, e, 'Filled.');
    // Only the citizen who reported it confirms or reopens; not another citizen, not staff.
    expect((await move(otherCitizen, e, 'closed')).status).toBe(400);
    expect((await move(coord, e, 'closed')).status).toBe(400);
    expect(await statusOf(e)).toBe('resolved');
  });

  test('the record stays locked and public through the resolution steps', async () => {
    const e = await makeApproved();
    await move(coord, e, 'in_progress');

    // The record page learns it from the server (it shows "Create Civic Meme" to citizens only then).
    const wf = await request(app).get(`/entities/${e.entity_id}/workflow`).set(CSRF).set(owner.headers);
    expect(wf.body.data.isPublic).toBe(true);
    const notYet = await prisma.entity.create({
      data: { entity_type_id: grievanceTypeId, owner_user_id: owner.user.user_id, name: `${tag} verified only`, area: WARD, status: 'coordinator_approved' },
    });
    const wfNotYet = await request(app).get(`/entities/${notYet.entity_id}/workflow`).set(CSRF).set(owner.headers);
    expect(wfNotYet.body.data.isPublic).toBe(false);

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
    await fix(coord, e, 'Filled.');
    const ownerFeed = await getNotificationFeed(owner.user);
    expect(ownerFeed.some((n) => n.entity_id === e.entity_id && n.to_status === 'resolved')).toBe(true);
    const strangerFeed = await getNotificationFeed(otherCitizen.user);
    expect(strangerFeed.some((n) => n.entity_id === e.entity_id)).toBe(false);
  });

  test('escalation is not offered past approval, so confirm/reopen are never sold as escalation', async () => {
    const e = await makeApproved();
    await move(coord, e, 'in_progress');
    await fix(coord, e, 'Filled.');
    const result = await escalate.check(owner.user, e.entity_id);
    expect(result.ok).toBe(false);
    const offered = await escalate.candidates(owner.user);
    expect(offered.map((c) => c.entity?.entity_id ?? c.entity_id)).not.toContain(e.entity_id);
  });
  // ── Proof of fix ────────────────────────────────────────────────────────────

  test('marking it fixed needs a photo; a wrong file type is refused and nothing is kept', async () => {
    const e = await makeApproved();
    await move(coord, e, 'in_progress');
    const before = uploadCount();

    const noPhoto = await move(coord, e, 'resolved', 'Filled.');
    expect(noPhoto.status).toBe(400);
    expect(noPhoto.body.error).toMatch(/photo/i);

    const pdf = await fix(coord, e, 'Filled.', [{ buf: Buffer.from('%PDF-1.4 not a photo'), name: 'report.pdf', type: 'application/pdf' }]);
    expect(pdf.status).toBe(400);
    expect(pdf.body.error).toMatch(/not accepted/);

    // Refused by someone who may not take the step: the photo is not kept either.
    expect((await fix(otherCoord, e, 'Filled.')).status).toBe(400);

    expect(await statusOf(e)).toBe('in_progress');
    expect(await prisma.fileRepository.count({ where: { entity_id: e.entity_id } })).toBe(0);
    expect(uploadCount()).toBe(before);
  });

  test('the photo is saved with the step and shown to the citizen with the note', async () => {
    const e = await makeApproved();
    await move(coord, e, 'in_progress');

    // The coordinator is told the step needs a photo.
    const wfCoord = await request(app).get(`/entities/${e.entity_id}/workflow`).set(CSRF).set(coord.headers);
    const resolvedMove = wfCoord.body.data.allowedTransitions.find((t) => t.to_status === 'resolved');
    expect(resolvedMove.stepFields).toEqual([expect.objectContaining({ label: 'Proof of Fix (Photo)', required: true })]);

    const res = await fix(coord, e, 'Pothole filled on 12 Dec.', [
      { buf: PNG, name: 'before.png', type: 'image/png' },
      { buf: PNG, name: 'after.png', type: 'image/png' },
    ]);
    expect(res.status).toBe(200);
    const files = await prisma.fileRepository.findMany({ where: { entity_id: e.entity_id }, include: { parameterMaster: true } });
    expect(files.map((f) => f.file_name).sort()).toEqual(['after.png', 'before.png']);
    expect(files.every((f) => f.parameterMaster.field_key === 'proof_of_fix_photo')).toBe(true);

    // The citizen who reported it sees the note and both photos, and can open them.
    const wf = await request(app).get(`/entities/${e.entity_id}/workflow`).set(CSRF).set(owner.headers);
    const step = wf.body.data.latestStep;
    expect(step).toEqual(expect.objectContaining({ to_status: 'resolved', note: 'Pothole filled on 12 Dec.', by: coord.user.name }));
    expect(step.files).toHaveLength(2);
    expect(wf.body.data.allowedTransitions.map((t) => t.to_status).sort()).toEqual(['closed', 'reopened']);
    const photo = await request(app).get(step.files[0].url).set(CSRF).set(owner.headers);
    expect(photo.status).toBe(200);

    // Other people do not get the photos: another citizen sees no step details,
    // and the file itself needs owner or staff.
    const other = await request(app).get(`/entities/${e.entity_id}/workflow`).set(CSRF).set(otherCitizen.headers);
    expect(other.body.data.latestStep).toBeNull();
    expect((await request(app).get(step.files[0].url).set(CSRF)).status).toBe(401);
    expect((await request(app).get(step.files[0].url).set(CSRF).set(otherCitizen.headers)).status).toBe(404);
  });

  test('the proof field is not part of filing: not in the form, not writable on its own', async () => {
    const proof = await prisma.parameterMaster.findFirst({
      where: { field_key: 'proof_of_fix_photo', subsectionMaster: { sectionMaster: { formMaster: { entity_type_id: grievanceTypeId } } } },
      include: { subsectionMaster: { include: { sectionMaster: true } } },
    });
    expect(proof).toBeTruthy();
    const formId = proof.subsectionMaster.sectionMaster.form_id;
    const schema = await request(app).get(`/forms/${formId}/schema`).set(CSRF).set(owner.headers);
    const keys = schema.body.data.sections.flatMap((s) => s.subsections.flatMap((ss) => ss.parameters.map((p) => p.field_key)));
    expect(keys).toContain('photo_evidence');
    expect(keys).not.toContain('proof_of_fix_photo');

    // A citizen's own draft: the general upload route will not take a "proof".
    const draft = await prisma.entity.create({
      data: { entity_type_id: grievanceTypeId, owner_user_id: owner.user.user_id, name: `${tag} draft`, area: WARD, status: 'draft' },
    });
    const before = uploadCount();
    const upload = await request(app).post('/files/upload').set(CSRF).set(owner.headers)
      .field('entity_id', String(draft.entity_id)).field('parameter_id', String(proof.parameter_id))
      .attach('files', PNG, { filename: 'fake.png', contentType: 'image/png' });
    expect(upload.status).toBe(400);
    expect(uploadCount()).toBe(before);
    const value = await request(app).put(`/entities/${draft.entity_id}/values`).set(CSRF).set(owner.headers)
      .send({ values: [{ parameter_id: proof.parameter_id, value: 'fake.png' }] });
    expect(value.status).toBe(400);
  });
});
