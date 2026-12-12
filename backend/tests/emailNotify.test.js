/**
 * Email for workflow steps (services/notify.js): the people the bell tells are
 * emailed; the actor never is; a configured EmailTemplate replaces the built-in
 * message; a mail failure never blocks the step. Under Jest the mailer keeps
 * emails in memory (services/mailer.js `sent`).
 */

const request = require('supertest');
const app = require('../index');
const prisma = require('../db');
const { createTestUser, cleanupAll } = require('./helpers/authHelper');
const { seedResolution } = require('../seed');
const mailer = require('../services/mailer');
const notify = require('../services/notify');

const CSRF = { 'X-Requested-With': 'ck-web' };
const tag = `MAIL${Date.now()}`;
const WARD = `${tag} Ward`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

describe('Email notifications for workflow steps', () => {
  let owner, coord, otherCoord, director, grievanceTypeId;
  const customTypeIds = [];

  const move = (who, entity, to_status, reason) => request(app)
    .post(`/entities/${entity.entity_id}/transition`).set(CSRF).set(who.headers)
    .send(reason === undefined ? { to_status } : { to_status, reason });
  const emailsTo = (user) => mailer.sent.filter((m) => m.to === user.user.email);

  beforeAll(async () => {
    grievanceTypeId = (await prisma.entityType.findFirst({ where: { name: 'Grievance' } })).entity_type_id;
    await seedResolution(prisma);
    owner = await createTestUser({ role: 'citizen' });
    coord = await createTestUser({ role: 'coordinator_area', assignedArea: WARD });
    otherCoord = await createTestUser({ role: 'coordinator_area', assignedArea: `${tag} Elsewhere` });
    director = await createTestUser({ role: 'director' });
  });

  beforeEach(() => { mailer.sent.length = 0; });

  afterAll(async () => {
    for (const id of customTypeIds) {
      const rows = await prisma.workflowMaster.findMany({ where: { entity_type_id: id }, select: { workflow_id: true } });
      const rules = await prisma.notificationRule.findMany({ where: { workflow_id: { in: rows.map((r) => r.workflow_id) } } });
      await prisma.notificationRule.deleteMany({ where: { notification_id: { in: rules.map((r) => r.notification_id) } } });
      await prisma.emailTemplate.deleteMany({ where: { template_id: { in: rules.map((r) => r.template_id) } } });
      await prisma.workflowMaster.deleteMany({ where: { entity_type_id: id } });
    }
    const files = await prisma.fileRepository.findMany({ where: { entity: { name: { startsWith: tag } } }, select: { path: true } });
    for (const f of files) require('fs').rmSync(require('path').join(mailer.OUTBOX_DIR, '..', 'uploads', f.path), { force: true });
    await cleanupAll();
    for (const id of customTypeIds) await prisma.entityType.delete({ where: { entity_type_id: id } }).catch(() => {});
    await prisma.$disconnect();
  });

  test('final approval emails the owner and the ward coordinator whose turn it is; not the director, not other wards', async () => {
    const e = await prisma.entity.create({
      data: { entity_type_id: grievanceTypeId, owner_user_id: owner.user.user_id, name: `${tag} broken streetlight`, area: WARD, status: 'coordinator_approved' },
    });
    expect((await move(director, e, 'approved')).status).toBe(200);
    await notify.settled();

    const toOwner = emailsTo(owner);
    expect(toOwner).toHaveLength(1);
    expect(toOwner[0].subject).toMatch(/^PR-\d{5} .+ broken streetlight: approved/);
    expect(toOwner[0].text).toContain(`/entities/${e.entity_id}`);

    const toCoord = emailsTo(coord);
    expect(toCoord).toHaveLength(1);
    expect(toCoord[0].subject).toMatch(/^Waiting for you: PR-\d{5}/);
    expect(toCoord[0].html).toContain('Open the request');

    expect(emailsTo(otherCoord)).toHaveLength(0);
    expect(emailsTo(director)).toHaveLength(0);
  });

  test('"marked as fixed" tells the owner what was done and asks them to confirm', async () => {
    const e = await prisma.entity.create({
      data: { entity_type_id: grievanceTypeId, owner_user_id: owner.user.user_id, name: `${tag} pothole`, area: WARD, status: 'in_progress' },
    });
    const res = await request(app).post(`/entities/${e.entity_id}/transition`).set(CSRF).set(coord.headers)
      .field('to_status', 'resolved').field('reason', 'Filled with asphalt on 12 Dec.')
      .attach('photos', PNG, { filename: 'fixed.png', contentType: 'image/png' });
    expect(res.status).toBe(200);
    await notify.settled();

    const [mail] = emailsTo(owner);
    expect(mail.text).toContain('marked your request');
    expect(mail.text).toContain('What was done: Filled with asphalt on 12 Dec.');
    expect(mail.text).toContain('really fixed');
    expect(emailsTo(coord)).toHaveLength(0); // the coordinator acted
  });

  test('a NotificationRule with an EmailTemplate replaces the built-in message and decides who is told', async () => {
    const type = await prisma.entityType.create({ data: { domain_id: 1, name: `${tag} Permit` } });
    customTypeIds.push(type.entity_type_id);
    await prisma.workflowMaster.create({ data: { entity_type_id: type.entity_type_id, trigger: 'draft', action: 'submitted', stage: 'citizen' } });
    const step = await prisma.workflowMaster.create({ data: { entity_type_id: type.entity_type_id, trigger: 'submitted', action: 'approved', stage: 'director' } });
    const tpl = await prisma.emailTemplate.create({ data: { template_name: `${tag} approved`, subject: 'Approved: {{record}}', body: 'Dear {{recipient_name}},\n\n{{record}} ({{reference}}) is approved. {{note}}' } });
    await prisma.notificationRule.create({ data: { workflow_id: step.workflow_id, template_id: tpl.template_id, event_name: 'approved', notify_role: 'owner' } });

    const e = await prisma.entity.create({
      data: { entity_type_id: type.entity_type_id, owner_user_id: owner.user.user_id, name: `${tag} street party`, area: WARD, status: 'submitted' },
    });
    expect((await move(director, e, 'approved', 'Enjoy the evening.')).status).toBe(200);
    await notify.settled();

    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].to).toBe(owner.user.email);
    expect(mailer.sent[0].subject).toBe(`Approved: ${tag} street party`);
    expect(mailer.sent[0].text).toMatch(/is approved\. Enjoy the evening\./);
  });

  test('a mail server that fails never blocks the step', async () => {
    const saved = { MAIL_TRANSPORT: process.env.MAIL_TRANSPORT, SMTP_HOST: process.env.SMTP_HOST, SMTP_PORT: process.env.SMTP_PORT };
    process.env.MAIL_TRANSPORT = 'smtp';
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = '1'; // nothing listens here: connection refused
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const e = await prisma.entity.create({
        data: { entity_type_id: grievanceTypeId, owner_user_id: owner.user.user_id, name: `${tag} leak`, area: WARD, status: 'approved' },
      });
      const res = await move(coord, e, 'in_progress');
      expect(res.status).toBe(200);
      await notify.settled();
      expect((await prisma.entity.findUnique({ where: { entity_id: e.entity_id } })).status).toBe('in_progress');
      expect(warn.mock.calls.some(([msg]) => String(msg).startsWith('[mail] could not send'))).toBe(true);
    } finally {
      warn.mockRestore();
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  });
});
