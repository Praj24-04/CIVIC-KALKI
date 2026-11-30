/**
 * Option 1 — jurisdictions built from OpenStreetMap, so their names match what
 * the location lookup returns. Overpass is replaced by a fake that answers with
 * OpenStreetMap-shaped data; the database is real.
 */

const prisma = require('../db');
const locator = require('../services/locator');
const { importFromOsm, parseStates, parseStateContents, nameOf } = require('../scripts/importGeoOsm');

const T = Date.now();
const COUNTRY = `Osmland${T}`;

// What the fake Overpass returns.
const STATES = { elements: [
  { type: 'relation', id: 9001, tags: { name: 'हरियाणा', 'name:en': `Haryana${T}`, admin_level: '4' } },
  { type: 'relation', id: 9002, tags: { name: `Goa${T}`, admin_level: '4' } },
] };
const CONTENTS = {
  9001: { elements: [
    { type: 'node', id: 501, tags: { place: 'city', name: 'गुरुग्राम', 'name:en': 'Gurugram' } },
    { type: 'relation', id: 502, tags: { admin_level: '5', name: 'Gurugram District' } },
    { type: 'node', id: 503, tags: { place: 'town', name: 'Sohna' } },
    { type: 'node', id: 504, tags: { place: 'village', name: 'Not imported' } },
    { type: 'node', id: 505, tags: { place: 'town' } }, // no name: skipped
  ] },
  9002: { elements: [{ type: 'node', id: 601, tags: { place: 'city', name: 'Panaji' } }] },
};

function fakeOverpass(contents = CONTENTS) {
  const calls = [];
  const fn = async (query) => {
    calls.push(query);
    if (query.includes('"admin_level"="4"')) return STATES;
    const id = Number((query.match(/rel\((\d+)\)/) || [])[1]);
    return contents[id] || { elements: [] };
  };
  fn.calls = calls;
  return fn;
}

describe('jurisdictions from OpenStreetMap', () => {
  afterAll(async () => {
    const country = await prisma.jurisdictionMaster.findFirst({ where: { name: COUNTRY, parent_id: null } });
    if (country) {
      const states = await prisma.jurisdictionMaster.findMany({ where: { parent_id: country.jurisdiction_id } });
      const stateIds = states.map((s) => s.jurisdiction_id);
      await prisma.jurisdictionMaster.deleteMany({ where: { parent_id: { in: stateIds } } });
      await prisma.jurisdictionMaster.deleteMany({ where: { jurisdiction_id: { in: stateIds } } });
      await prisma.jurisdictionMaster.delete({ where: { jurisdiction_id: country.jurisdiction_id } });
    }
    await prisma.$disconnect();
  });

  test('English names when OpenStreetMap has them, else the local name', () => {
    expect(nameOf({ name: 'गुरुग्राम', 'name:en': 'Gurugram' })).toBe('Gurugram');
    expect(nameOf({ name: 'Sohna' })).toBe('Sohna');
    expect(parseStates(STATES).map((s) => s.name)).toEqual([`Goa${T}`, `Haryana${T}`]);
  });

  test('a state gives districts, cities and towns; villages and nameless places are left out', () => {
    expect(parseStateContents(CONTENTS[9001])).toEqual([
      { code: 'osm:r502', name: 'Gurugram District', type: 'district' },
      { code: 'osm:n501', name: 'Gurugram', type: 'city' },
      { code: 'osm:n503', name: 'Sohna', type: 'town' },
    ]);
  });

  test('dry run writes nothing', async () => {
    const t = await importFromOsm({ prisma, fetchOverpass: fakeOverpass(), countryName: COUNTRY, dryRun: true, pauseMs: 0, log: () => {} });
    expect(t.planned).toBe(6);
    expect(await prisma.jurisdictionMaster.findFirst({ where: { name: COUNTRY } })).toBeNull();
  });

  test('imports the tree, and a re-run adds nothing', async () => {
    const first = await importFromOsm({ prisma, fetchOverpass: fakeOverpass(), countryName: COUNTRY, pauseMs: 0, log: () => {} });
    expect(first).toMatchObject({ states: 2, created: 6, updated: 0 });
    const haryana = await prisma.jurisdictionMaster.findFirst({ where: { name: `Haryana${T}` } });
    expect(haryana).toMatchObject({ type: 'state', code: 'osm:r9001' });
    const kids = await prisma.jurisdictionMaster.findMany({ where: { parent_id: haryana.jurisdiction_id }, orderBy: { name: 'asc' } });
    expect(kids.map((k) => [k.name, k.type, k.code])).toEqual([
      ['Gurugram', 'city', 'osm:n501'],
      ['Gurugram District', 'district', 'osm:r502'],
      ['Sohna', 'town', 'osm:n503'],
    ]);

    const again = await importFromOsm({ prisma, fetchOverpass: fakeOverpass(), countryName: COUNTRY, pauseMs: 0, log: () => {} });
    expect(again).toMatchObject({ created: 0, updated: 0, kept: 6 });
  });

  test('a place renamed on OpenStreetMap is renamed here, not duplicated', async () => {
    const renamed = { ...CONTENTS, 9002: { elements: [{ type: 'node', id: 601, tags: { place: 'city', name: 'Panjim' } }] } };
    const t = await importFromOsm({ prisma, fetchOverpass: fakeOverpass(renamed), countryName: COUNTRY, onlyState: `Goa${T}`, pauseMs: 0, log: () => {} });
    expect(t).toMatchObject({ states: 1, updated: 1, created: 0 });
    const goa = await prisma.jurisdictionMaster.findFirst({ where: { name: `Goa${T}` } });
    const kids = await prisma.jurisdictionMaster.findMany({ where: { parent_id: goa.jurisdiction_id } });
    expect(kids.map((k) => k.name)).toEqual(['Panjim']);
  });

  test('an existing row with the same name is reused and given its OpenStreetMap id', async () => {
    const goa = await prisma.jurisdictionMaster.findFirst({ where: { name: `Goa${T}` } });
    const seeded = await prisma.jurisdictionMaster.create({ data: { name: 'Margao', type: 'city', parent_id: goa.jurisdiction_id } });
    const withMargao = { ...CONTENTS, 9002: { elements: [{ type: 'node', id: 602, tags: { place: 'city', name: 'Margao' } }] } };
    await importFromOsm({ prisma, fetchOverpass: fakeOverpass(withMargao), countryName: COUNTRY, onlyState: `Goa${T}`, pauseMs: 0, log: () => {} });
    const after = await prisma.jurisdictionMaster.findMany({ where: { parent_id: goa.jurisdiction_id, name: 'Margao' } });
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ jurisdiction_id: seeded.jurisdiction_id, code: 'osm:n602' });
  });

  test('the lookup and the imported names now agree: Gurugram reaches the city, not just the state', async () => {
    const rows = await prisma.jurisdictionMaster.findMany({ where: { status: 'active' } });
    const place = { parts: ['DLF Phase 3', 'Gurugram', 'Gurugram District', `Haryana${T}`, COUNTRY] };
    const m = locator.matchJurisdiction(place, rows);
    expect(m.name).toBe('Gurugram');
    expect(m.type).toBe('city');
  });

  test('an unknown state is refused', async () => {
    await expect(importFromOsm({ prisma, fetchOverpass: fakeOverpass(), countryName: COUNTRY, onlyState: 'Atlantis', pauseMs: 0, log: () => {} }))
      .rejects.toThrow(/No state named "Atlantis"/);
  });
});
