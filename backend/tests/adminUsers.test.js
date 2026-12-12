/**
 * The admin adds an account with a role (POST /admin/users). Same role and
 * area rules as "Change Role / Area" (services/accounts.js); the server makes a
 * temporary password, returns it once and stores only its hash.
 */

const request = require('supertest');
const bcrypt = require('bcrypt');
const app = require('../index');
const prisma = require('../db');
const { createTestUser, cleanupAll } = require('./helpers/authHelper');

const CSRF = { 'X-Requested-With': 'ck-web' };
const tag = `adm${Date.now()}`;
const email = (who) => `${tag}.${who}@test-suite.local`;

describe('Admin adds users with a role', () => {
  let admin, coordinator, citizen;
  const add = (who, body) => {
    const req = request(app).post('/admin/users').set(CSRF);
    return (who ? req.set(who.headers) : req).send(body);
  };

  beforeAll(async () => {
    admin = await createTestUser({ role: 'admin' });
    coordinator = await createTestUser({ role: 'coordinator_area', assignedArea: 'Kothrud' });
    citizen = await createTestUser({ role: 'citizen' });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: { startsWith: tag } } });
    await cleanupAll();
    await prisma.$disconnect();
  });

  test('only the admin may add users', async () => {
    const body = { name: 'Nobody', email: email('nobody'), role: 'citizen' };
    expect((await add(null, body)).status).toBe(401);
    expect((await add(citizen, body)).status).toBe(403);
    expect((await add(coordinator, body)).status).toBe(403);
    expect(await prisma.user.count({ where: { email: email('nobody') } })).toBe(0);
  });

  test('an area coordinator with a ward: the temporary password signs them in, only its hash is stored', async () => {
    const res = await add(admin, { name: '  Asha Patil ', email: `  ${email('asha').toUpperCase()} `, role: 'coordinator_area', assignedArea: ' Kothrud ' });
    expect(res.status).toBe(201);
    const { user, temporary_password: pw } = res.body.data;
    expect(user).toEqual(expect.objectContaining({ name: 'Asha Patil', email: email('asha'), role: 'coordinator_area', assignedArea: 'Kothrud' }));
    expect(pw).toMatch(/^[A-Za-z2-9]{14}$/);
    expect(JSON.stringify(user)).not.toContain('password');

    const stored = await prisma.user.findUnique({ where: { email: email('asha') } });
    expect(stored.password_hash).not.toBe(pw);
    expect(await bcrypt.compare(pw, stored.password_hash)).toBe(true);

    const login = await request(app).post('/auth/login').set(CSRF).send({ email: email('asha'), password: pw });
    expect(login.status).toBe(200);
    expect(login.body.data.user).toEqual(expect.objectContaining({ role: 'coordinator_area', assignedArea: 'Kothrud' }));
  });

  test('the area follows the role, as in "Change Role / Area"', async () => {
    const general = await add(admin, { name: 'Gen', email: email('gen'), role: 'coordinator_general', assignedArea: 'Kothrud' });
    expect(general.body.data.user.assignedArea).toBe('Unassigned');
    const director = await add(admin, { name: 'Dir', email: email('dir'), role: 'director', assignedArea: 'Kothrud' });
    expect(director.body.data.user.assignedArea).toBeNull();
    const second = await add(admin, { name: 'Ad', email: email('ad'), role: 'admin' });
    expect(second.status).toBe(201);
  });

  test('refused: missing ward, unknown role, bad email or name, an email already used', async () => {
    expect((await add(admin, { name: 'X', email: email('x1'), role: 'coordinator_area' })).body.error).toMatch(/assignedArea is required/);
    expect((await add(admin, { name: 'X', email: email('x2'), role: 'superuser' })).status).toBe(400);
    expect((await add(admin, { name: 'X', email: 'not-an-email', role: 'citizen' })).status).toBe(400);
    expect((await add(admin, { name: '  ', email: email('x3'), role: 'citizen' })).status).toBe(400);
    expect(await prisma.user.count({ where: { email: { in: [email('x1'), email('x2'), email('x3')] } } })).toBe(0);

    const dup = await add(admin, { name: 'Again', email: email('asha').toUpperCase(), role: 'citizen' });
    expect(dup.status).toBe(409);
  });

  test('"Change Role / Area" still applies the same rules', async () => {
    const target = await createTestUser({ role: 'citizen' });
    const change = (body) => request(app).post(`/admin/users/${target.user.user_id}/role`).set(CSRF).set(admin.headers).send(body);
    expect((await change({ role: 'superuser' })).status).toBe(400);
    expect((await change({ role: 'coordinator_area' })).status).toBe(400);
    const ok = await change({ role: 'coordinator_area', assignedArea: 'Aundh' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.assignedArea).toBe('Aundh');
  });
});
