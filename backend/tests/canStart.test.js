/**
 * GET /entities/entity-types → can_start: may this caller file a record of the
 * module? Only with a form and a workflow step out of "draft" for their role;
 * never Civic Campaign (filed through Civic Buzz only).
 */

const request = require('supertest');
const app = require('../index');
const prisma = require('../db');
const { createTestUser, cleanupAll } = require('./helpers/authHelper');

const CSRF = { 'X-Requested-With': 'ck-web' };

describe('Which modules a user can start (can_start)', () => {
  let citizen, director, admin;
  const startable = async (who) => {
    const req = request(app).get('/entities/entity-types').set(CSRF);
    const res = await (who ? req.set(who.headers) : req);
    expect(res.status).toBe(200);
    return Object.fromEntries(res.body.data.map((t) => [t.name, t.can_start]));
  };

  beforeAll(async () => {
    citizen = await createTestUser({ role: 'citizen' });
    director = await createTestUser({ role: 'director' });
    admin = await createTestUser({ role: 'admin' });
  });
  afterAll(async () => { await cleanupAll(); await prisma.$disconnect(); });

  test('citizens can start the modules whose workflow lets them send a draft', async () => {
    const map = await startable(citizen);
    expect(map.Grievance).toBe(true);
    expect(map.Movement).toBe(true);
    // Citizens cannot file these: no draft step for them (donations), or filed through Civic Buzz (campaigns).
    if ('Donation Transaction' in map) expect(map['Donation Transaction']).toBe(false);
    if ('Civic Campaign' in map) expect(map['Civic Campaign']).toBe(false);
  });

  test('staff and signed-out visitors start nothing', async () => {
    for (const who of [director, admin, null]) {
      const map = await startable(who);
      expect(Object.values(map).some(Boolean)).toBe(false);
    }
  });

  test('the server agrees: a Civic Campaign cannot be filed as a record', async () => {
    const campaign = await prisma.entityType.findFirst({ where: { name: 'Civic Campaign' } });
    if (!campaign) return;
    const res = await request(app).post('/entities').set(CSRF).set(citizen.headers)
      .send({ entity_type_id: campaign.entity_type_id, name: 'Not here', area: 'Kothrud' });
    expect(res.status).toBe(403);
  });
});
