/**
 * L1 — any place, understood through OpenStreetMap (Nominatim), then routed to
 * the jurisdiction that covers it. A local HTTP server stands in for Nominatim;
 * the engine and the database are real (rules only, no AI key).
 */

const http = require('http');
const prisma = require('../db');
const { createTestUser, cleanupAll } = require('./helpers/authHelper');
const locator = require('../services/locator');
const { continueFormFilling, clearSession, _sessions } = require('../services/agentFormFiller');
const { findWard, closeWards, FUZZY_MAX_AREAS } = require('../services/agentIntentRouter');

const T = Date.now();
const COUNTRY = `Testland${T}`;
const STATE = `Teststate${T}`;
const CITY = `Testcity${T}`;
const WARD = `Testward${T}`;
const OTHER_CITY = `Othercity${T}`;

const TOWN = `Anandtown${T}`; // a different town in the same state, like Anandnagar

// What the stand-in Nominatim knows: query text → address (or several answers).
const PLACES = {
  'karve nagar': { name: 'Karve Nagar', address: { suburb: 'Karve Nagar', city: CITY, state: STATE, country: COUNTRY, country_code: 'in' }, lat: '18.49', lon: '73.82' },
  [WARD.toLowerCase()]: { name: WARD, address: { suburb: WARD, city: CITY, state: STATE, country: COUNTRY, country_code: 'in' }, lat: '18.50', lon: '73.81' },
  'same name elsewhere': { name: WARD, address: { suburb: WARD, city: OTHER_CITY, state: STATE, country: COUNTRY, country_code: 'in' }, lat: '19.0', lon: '72.8' },
  'karvenagar, pune': { name: 'Karve Nagar', address: { suburb: 'Karve Nagar', city: CITY, state: STATE, country: COUNTRY, country_code: 'in' }, lat: '18.49', lon: '73.82' },
  // Like the real answer for "karvenagar, pune": a flyover first, sitting in another town.
  [`karvenagar flyover test, ${CITY.toLowerCase()}`]: [
    { name: 'Karvenagar Flyover', category: 'highway', addresstype: 'road', address: { road: 'Karvenagar Flyover', village: TOWN, state: STATE, country: COUNTRY, country_code: 'in' }, lat: '18.48', lon: '73.82' },
    { name: 'Karve Nagar', category: 'place', addresstype: 'suburb', address: { suburb: 'Karve Nagar', city: CITY, state: STATE, country: COUNTRY, country_code: 'in' }, lat: '18.49', lon: '73.82' },
  ],
  // OpenStreetMap writes the area "Karve Nagar": Nominatim finds only the flyover for "karvenagar".
  [`karvenagar, ${CITY.toLowerCase()}`]: [
    { name: 'Karvenagar Flyover', category: 'highway', addresstype: 'road', address: { road: 'Karvenagar Flyover', village: TOWN, state: STATE, country: COUNTRY, country_code: 'in' }, lat: '18.48', lon: '73.82' },
  ],
  [`flyover only, ${CITY.toLowerCase()}`]: [
    { name: 'Karvenagar Flyover', category: 'highway', addresstype: 'road', address: { road: 'Karvenagar Flyover', village: TOWN, state: STATE, country: COUNTRY, country_code: 'in' }, lat: '18.48', lon: '73.82' },
  ],
  [`bibwewadi, ${CITY.toLowerCase()}`]: { name: 'Bibwewadi', category: 'place', addresstype: 'suburb', address: { suburb: 'Bibwewadi', city: CITY, state: STATE, country: COUNTRY, country_code: 'in' }, lat: '18.47', lon: '73.86' },
  [`shivajinagar, ${CITY.toLowerCase()}`]: { name: 'Shivajinagar', category: 'place', addresstype: 'suburb', address: { suburb: 'Shivajinagar', city: CITY, state: STATE, country: COUNTRY, country_code: 'in' }, lat: '18.53', lon: '73.85' },
  'far away village': { name: 'Far Village', address: { village: 'Far Village', state: 'Nowhere State', country: 'Elsewhere', country_code: 'in' }, lat: '10', lon: '76' },
};

// What the stand-in Photon (typo-tolerant) knows: query text → feature.
const photonFeature = (name, lon = 73.86, lat = 18.48) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [lon, lat] },
  properties: { name, city: CITY, state: STATE, country: COUNTRY, countrycode: 'IN', osm_key: 'place', type: 'district' },
});
const PHOTON = {
  [`bibewadi, ${CITY.toLowerCase()}`]: [photonFeature('Bibwewadi')],
  bibewadi: [photonFeature('Bibwewadi')],
  [`xyzabc, ${CITY.toLowerCase()}`]: [photonFeature('Shivajinagar')],
  [`photonville, ${CITY.toLowerCase()}`]: [photonFeature('Photonville')],
  [`karvenagar, ${CITY.toLowerCase()}`]: [photonFeature('Karve Nagar')],
};

let server;
let requests = [];
let down = false;

function start() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams), headers: req.headers });
      if (down) { res.writeHead(503); res.end(); return; }
      res.setHeader('content-type', 'application/json');
      if (url.pathname === '/search') {
        const hit = PLACES[String(url.searchParams.get('q') || '').toLowerCase()];
        res.end(JSON.stringify(hit ? (Array.isArray(hit) ? hit : [hit]) : []));
      } else if (url.pathname === '/api') {
        res.end(JSON.stringify({ type: 'FeatureCollection', features: PHOTON[String(url.searchParams.get('q') || '').toLowerCase()] || [] }));
      } else if (url.pathname === '/reverse') {
        res.end(JSON.stringify(PLACES['karve nagar']));
      } else { res.writeHead(404); res.end('{}'); }
    });
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
}

describe('L1 — locations through OpenStreetMap', () => {
  const ENV = ['GEOCODER', 'GEOCODER_URL', 'GEOCODER_TIMEOUT_MS', 'GEOCODER_COUNTRIES', 'GEMINI_API_KEY', 'PHOTON', 'PHOTON_URL'];
  const saved = {};
  let url, citizen, citizenUser, rows, seq = 0;
  const sid = () => `locator-${T}-${seq += 1}`;
  const say = (id, text) => continueFormFilling(id, text, citizenUser);
  const isOptionalAsk = (id) => {
    const s = _sessions.get(id);
    if (!s || !s.asked) return false;
    if (['__place', '__photo'].includes(s.asked)) return true;
    const f = s.service && s.service.fields.find((x) => x.key === s.asked);
    return Boolean(f && !f.mandatory && f.chatAsk);
  };
  const skipExtras = async (id, r) => { let out = r; while (out.type === 'question' && isOptionalAsk(id)) out = await say(id, 'skip'); return out; };
  /** A pothole report up to the area question. */
  const toAreaQuestion = async (id) => {
    await say(id, "There's a pothole outside my building");
    await say(id, 'infrastructure');
    const r = await say(id, 'severe');
    expect(_sessions.get(id).asked).toBe('__ward');
    return r;
  };

  beforeAll(async () => {
    for (const k of ENV) saved[k] = process.env[k];
    url = await start();
    citizen = await createTestUser({ role: 'citizen' });
    citizenUser = { user_id: citizen.user.user_id, role: 'citizen', name: citizen.user.name };
    const country = await prisma.jurisdictionMaster.create({ data: { name: COUNTRY, type: 'country' } });
    const state = await prisma.jurisdictionMaster.create({ data: { name: STATE, type: 'state', parent_id: country.jurisdiction_id } });
    const city = await prisma.jurisdictionMaster.create({ data: { name: CITY, type: 'city', parent_id: state.jurisdiction_id } });
    const ward = await prisma.jurisdictionMaster.create({ data: { name: WARD, type: 'ward', parent_id: city.jurisdiction_id } });
    const town = await prisma.jurisdictionMaster.create({ data: { name: TOWN, type: 'town', parent_id: state.jurisdiction_id } });
    rows = { country, state, city, ward, town };
  });

  beforeEach(() => {
    locator._clearCache();
    requests = [];
    down = false;
    delete process.env.GEMINI_API_KEY;
    process.env.GEOCODER = 'nominatim';
    process.env.GEOCODER_URL = url;
    process.env.PHOTON_URL = url;
    delete process.env.PHOTON;
    process.env.GEOCODER_TIMEOUT_MS = '3000';
    delete process.env.GEOCODER_COUNTRIES;
  });

  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await new Promise((r) => server.close(r));
    const ids = [rows.ward, rows.town, rows.city, rows.state, rows.country].map((r) => r.jurisdiction_id);
    await prisma.parameterValue.deleteMany({ where: { entity: { owner_user_id: citizen.user.user_id } } });
    await prisma.entity.updateMany({ where: { jurisdiction_id: { in: ids } }, data: { jurisdiction_id: null } });
    await cleanupAll();
    for (const id of ids) await prisma.jurisdictionMaster.delete({ where: { jurisdiction_id: id } });
    await prisma.$disconnect();
  });

  describe('lookup', () => {
    test('searches India only, sends just the place text, identifies itself, and caches', async () => {
      const a = await locator.search('Karve Nagar');
      expect(a.label).toBe(`Karve Nagar, ${CITY}, ${STATE}`);
      expect(a.latitude).toBeCloseTo(18.49);
      await locator.search('karve nagar');
      expect(requests).toHaveLength(1); // second answer from the cache
      expect(requests[0].params).toEqual({ q: 'Karve Nagar', format: 'jsonv2', addressdetails: '1', limit: '5', countrycodes: 'in' });
      expect(requests[0].headers['user-agent']).toMatch(/CIVIC-KALKI/);
    });

    test('at most one request per second', async () => {
      const started = Date.now();
      await locator.search('Karve Nagar');
      await locator.search('far away village');
      expect(requests).toHaveLength(2);
      expect(Date.now() - started).toBeGreaterThanOrEqual(1000);
    });

    test('service down or switched off: null, and a failure is not cached', async () => {
      down = true;
      expect(await locator.search('Karve Nagar')).toBeNull();
      down = false;
      locator._clearCache(); // only to skip the one-second wait
      expect(await locator.search('Karve Nagar')).not.toBeNull();
      process.env.GEOCODER = 'off';
      requests = [];
      expect(await locator.search('somewhere new')).toBeNull();
      expect(requests).toHaveLength(0);
    });
  });

  describe('spelling guesses only on a short list', () => {
    const many = Array.from({ length: FUZZY_MAX_AREAS + 5 }, (_, i) => ({ id: 1000 + i, name: `Placename${i}` }));
    const karimnagar = { id: 1, name: 'Karimnagar' };

    test('with a long list, a short place name inside a sentence is not taken ("aa raha" is not Raha)', () => {
      const router = require('../services/agentIntentRouter');
      const long = [...many, { id: 7, name: 'Raha' }, { id: 8, name: 'Kothrud' }];
      const read = (message, askedKey = null) => router.readDetails({ message, fields: [], wards: long, askedKey, useAi: false });
      return Promise.all([
        read('bhai hamare area mein 2 din se paani nahi aa raha').then((r) => expect(r.ward).toBeNull()),
        read('there is a pothole in Kothrud').then((r) => expect(r.ward).toMatchObject({ name: 'Kothrud' })),
        read('Raha', '__ward').then((r) => expect(r.ward).toMatchObject({ name: 'Raha' })),
      ]);
    });

    test('a short list forgives typos, as before', () => {
      expect(findWard('shivajinagr', [{ id: 2, name: 'Shivajinagar' }])).toMatchObject({ name: 'Shivajinagar' });
      expect(closeWards('kothrood', [{ id: 5, name: 'Kothrud' }])).toEqual([{ id: 5, name: 'Kothrud' }]);
      expect(findWard('its in karvenagar, pune', [karimnagar])).toMatchObject({ name: 'Karimnagar' });
    });

    test('a long list takes exact names only: "karvenagar" is not Karimnagar', () => {
      expect(findWard('its in karvenagar, pune', [...many, karimnagar])).toBeNull();
      expect(closeWards('karvenagar', [...many, karimnagar])).toEqual([]);
      expect(findWard('it is in Karimnagar', [...many, karimnagar])).toMatchObject({ name: 'Karimnagar' });
    });

    test('a name that exists in two places is not guessed', () => {
      const two = [{ id: 3, name: 'Aurangabad' }, { id: 4, name: 'Aurangabad' }];
      expect(findWard('Aurangabad', two)).toBeNull();
    });

    test('only the place is searched, not the sentence around it', () => {
      expect(locator._placeQuery('its in karvenagar, pune')).toBe('karvenagar, pune');
      expect(locator._placeQuery('near FC Road')).toBe('FC Road');
      expect(locator._placeQuery('The area is Kothrud.')).toBe('Kothrud');
      expect(locator._placeQuery('it is in Shivaji nagar area')).toBe('Shivaji nagar');
    });
  });

  describe('titles say what is wrong, not when it was seen', () => {
    const { _ruleSubject } = require('../services/agentFormFiller');
    const { acceptableTitle } = require('../services/agentVoice');
    test('rule titles drop "spotted" and time words', () => {
      expect(_ruleSubject('spotted a pothole today')).toBe('pothole');
      expect(_ruleSubject('I noticed garbage piling up near the market yesterday')).toBe('garbage piling up near the market');
      expect(_ruleSubject('No water since Monday')).toBe('No water since Monday');
      expect(_ruleSubject('the light outside my house is not working since 3 days')).toBe('the light outside my house is not working');
      expect(_ruleSubject('garbage has not been collected in our lane for a week and it stinks')).toBe('garbage has not been collected in our lane');
    });
    test('an AI title with a time word is not used', () => {
      expect(acceptableTitle('Pothole spotted today')).toBe(false);
      expect(acceptableTitle('Pothole on the main road')).toBe(true);
    });
  });

  describe('AI spelling stays off when it should', () => {
    const { suggestSpelling } = require('../services/placeSpelling');
    test('no AI key: no suggestion, no call', async () => {
      delete process.env.GEMINI_API_KEY;
      expect(await suggestSpelling('bibewadi pune')).toBeNull();
    });
    test('switched off with AI_PLACE_SPELLING=off', async () => {
      process.env.GEMINI_API_KEY = 'unused';
      process.env.AI_PLACE_SPELLING = 'off';
      try {
        expect(await suggestSpelling('bibewadi pune')).toBeNull();
      } finally {
        delete process.env.GEMINI_API_KEY;
        delete process.env.AI_PLACE_SPELLING;
      }
    });
  });

  describe('matching', () => {
    const all = () => prisma.jurisdictionMaster.findMany({ where: { status: 'active' } });

    test('a covered ward wins when its ancestors agree', async () => {
      const m = locator.matchJurisdiction({ parts: [WARD, CITY, STATE, COUNTRY] }, await all());
      expect(m.id).toBe(rows.ward.jurisdiction_id);
    });

    test('an unknown neighbourhood goes to its city', async () => {
      const m = locator.matchJurisdiction({ parts: ['Karve Nagar', CITY, STATE, COUNTRY] }, await all());
      expect(m.id).toBe(rows.city.jurisdiction_id);
    });

    test('the same ward name in another city does not land in ours', async () => {
      const m = locator.matchJurisdiction({ parts: [WARD, OTHER_CITY, STATE, COUNTRY] }, await all());
      expect(m.id).toBe(rows.state.jurisdiction_id);
    });

    test('nothing in common: no match', async () => {
      expect(locator.matchJurisdiction({ parts: ['Far Village', 'Nowhere State', 'Elsewhere'] }, await all())).toBeNull();
    });
  });

  describe('in the conversation', () => {
    test('a neighbourhood we do not list is found, routed to its city, and filed with the place and map point', async () => {
      const id = sid();
      await toAreaQuestion(id);
      let r = await say(id, 'Karve Nagar');
      expect(r.text).toMatch(new RegExp(`Found it: Karve Nagar, ${CITY}, ${STATE}`));
      expect(r.text).toMatch(/OpenStreetMap contributors/);
      expect(r.text).toMatch(new RegExp(`coordinators for ${CITY}`));
      r = await skipExtras(id, r);
      expect(r.type).toBe('confirm');
      const where = r.summary.find((x) => x.label.startsWith('Where'));
      expect(where.label).toMatch(/OpenStreetMap contributors/);
      expect(where.value).toContain('Karve Nagar');
      expect(r.summary.find((x) => x.label === 'Goes to').value).toBe(`The coordinators for ${CITY}`);

      const sent = await say(id, 'yes');
      expect(sent.type).toBe('submitted');
      const e = await prisma.entity.findUnique({ where: { entity_id: sent.entity_id } });
      expect(e.jurisdiction_id).toBe(rows.city.jurisdiction_id);
      expect(e.area).toBeNull(); // no area team for the city: general coordinator's queue
      expect(e.location).toContain('Karve Nagar');
      expect(e.latitude).toBeCloseTo(18.49);
    });

    test('a listed ward with no area coordinator goes to the general coordinator, place kept', async () => {
      const id = sid();
      await toAreaQuestion(id);
      const r = await skipExtras(id, await say(id, WARD));
      expect(r.type).toBe('confirm');
      const sent = await say(id, 'yes');
      expect(sent.type).toBe('submitted');
      expect(sent.text).not.toMatch(new RegExp(`${WARD} area coordinator`));
      const e = await prisma.entity.findUnique({ where: { entity_id: sent.entity_id } });
      expect(e.jurisdiction_id).toBe(rows.ward.jurisdiction_id);
      expect(e.area).toBeNull();
    });

    test('a ward with an area coordinator keeps its name (any letter case)', async () => {
      const coord = await createTestUser({ role: 'coordinator_area', assignedArea: WARD.toUpperCase() });
      expect(await locator.areaFor(WARD)).toBe(WARD);
      await prisma.user.delete({ where: { user_id: coord.user.user_id } }).catch(() => {});
      expect(await locator.areaFor(WARD)).toBeNull();
    });

    test('a city with its own area coordinator keeps the city as the area', async () => {
      const coord = await createTestUser({ role: 'coordinator_area', assignedArea: CITY });
      const id = sid();
      await toAreaQuestion(id);
      const r = await say(id, 'Karve Nagar');
      expect(r.text).toMatch(new RegExp(`The ${CITY} area team`));
      expect(_sessions.get(id).ward.area).toBe(CITY);
      clearSession(id);
      await prisma.user.delete({ where: { user_id: coord.user.user_id } }).catch(() => {});
    });

    test('with thousands of areas listed, "its in karvenagar, pune" is looked up, not matched to Karimnagar', async () => {
      const bulkParent = await prisma.jurisdictionMaster.create({ data: { name: `Bulkstate${T}`, type: 'state' } });
      await prisma.jurisdictionMaster.createMany({ data: [
        { name: 'Karimnagar', type: 'city', parent_id: bulkParent.jurisdiction_id },
        ...Array.from({ length: FUZZY_MAX_AREAS + 5 }, (_, i) => ({ name: `Bulktown${T}x${i}`, type: 'town', parent_id: bulkParent.jurisdiction_id })),
      ] });
      try {
        const id = sid();
        await toAreaQuestion(id);
        const r = await say(id, 'its in karvenagar, pune');
        expect(r.text).toMatch(/Found it: Karve Nagar/);
        expect(_sessions.get(id).ward.id).toBe(rows.city.jurisdiction_id);
        expect(requests.find((q) => q.path === '/search').params.q).toBe('karvenagar, pune');
        clearSession(id);
      } finally {
        await prisma.jurisdictionMaster.deleteMany({ where: { parent_id: bulkParent.jurisdiction_id } });
        await prisma.jurisdictionMaster.delete({ where: { jurisdiction_id: bulkParent.jurisdiction_id } });
      }
    });

    test('Nominatim finds only the flyover: Photon\'s "Karve Nagar" is used, and the title names it', async () => {
      const id = sid();
      await toAreaQuestion(id);
      _sessions.get(id).place = null;
      const r = await say(id, `its in karvenagar, ${CITY}`);
      expect(r.text).toMatch(/Found it: Karve Nagar/);
      expect(requests.some((q) => q.path === '/api')).toBe(true);
      const card = await skipExtras(id, r);
      const title = card.summary.find((x) => x.label.startsWith('What')).value;
      expect(title).toMatch(/ in Karve Nagar$/);
      expect(title).not.toMatch(/Flyover/);
      clearSession(id);
    });

    test('only a road found: the title names the area it is in, not the road', async () => {
      const id = sid();
      await toAreaQuestion(id);
      await say(id, `flyover only, ${CITY}`);
      const s = _sessions.get(id);
      expect(s.located.areaName).toBe(TOWN);
      clearSession(id);
    });

    test('an area beats a road with the same name (a flyover came first)', async () => {
      const id = sid();
      await toAreaQuestion(id);
      const r = await say(id, `its in karvenagar flyover test, ${CITY}`);
      expect(r.text).toMatch(/Found it: Karve Nagar/);
      expect(_sessions.get(id).ward.id).toBe(rows.city.jurisdiction_id);
      expect(requests.find((q) => q.path === '/search').params.limit).toBe('5');
      clearSession(id);
    });

    test('the city the citizen typed wins over another town the map answer sits in', async () => {
      const id = sid();
      await toAreaQuestion(id);
      await say(id, `flyover only, ${CITY}`);
      const s = _sessions.get(id);
      expect(s.ward.id).toBe(rows.city.jurisdiction_id);
      expect(s.ward.name).not.toBe(TOWN);
      clearSession(id);
    });

    test('the area answer is not repeated as the exact spot', async () => {
      const id = sid();
      await toAreaQuestion(id);
      const r = await say(id, `its in karvenagar flyover test, ${CITY}`);
      // A spot given earlier ("outside my building") stays; the area answer is not added to it.
      expect(String(_sessions.get(id).place || '')).not.toMatch(/karvenagar/i);
      const card = await skipExtras(id, r);
      const where = card.summary.find((x) => x.label.startsWith('Where')).value;
      expect(where.toLowerCase().split('karve').length - 1).toBe(1);
      clearSession(id);
    });

    test('when the spot was only taken from the area answer, it is dropped and asked properly', async () => {
      const id = sid();
      await toAreaQuestion(id);
      _sessions.get(id).place = null; // as when the first message named no spot
      const answer = `its in karvenagar flyover test, ${CITY}`;
      const r = await say(id, answer);
      expect(_sessions.get(id).place).toBeNull();
      expect(_sessions.get(id).asked).toBe('__place'); // "where exactly?" is asked
      expect(r.text).toMatch(/Found it: Karve Nagar/);
      clearSession(id);
    });

    test('a named city does not override a more specific place inside it', async () => {
      const route = await locator.routeFor({ parts: [WARD, CITY, STATE, COUNTRY] }, `${WARD}, ${CITY}`);
      expect(route.id).toBe(rows.ward.jurisdiction_id);
    });

    test('an answer to "which area?" is never swallowed as extra details', async () => {
      const id = sid();
      await toAreaQuestion(id);
      const s = _sessions.get(id);
      const story = s.service.roles.description;
      const before = s.draft[story.key];
      // Even if the reader puts the answer into the description, it is a place.
      const router = require('../services/agentIntentRouter');
      const spy = jest.spyOn(router, 'readDetails').mockResolvedValueOnce({ intent: 'answer', values: { [story.key]: 'Karve Nagar, the pothole is near the main road junction by the temple' }, ward: null, place: null, source: 'ai', aiUnavailable: false });
      const r = await say(id, 'Karve Nagar');
      spy.mockRestore();
      expect(r.text).not.toMatch(/added that to the details/);
      expect(r.text).toMatch(/Found it: Karve Nagar/);
      expect(_sessions.get(id).draft[story.key]).toBe(before);
      clearSession(id);
    });

    test('a spelling the map does not know, with a city we have: sent to that city, words kept as the spot', async () => {
      const id = sid();
      await toAreaQuestion(id);
      const r = await say(id, `its in kakawadi area in ${CITY}`);
      expect(requests.find((q) => q.path === '/search').params.q).toBe(`kakawadi, ${CITY}`);
      expect(r.text).toMatch(new RegExp(`could not find "kakawadi" on the map, so I will send it to the coordinators for ${CITY}`));
      const s = _sessions.get(id);
      expect(s.ward.id).toBe(rows.city.jurisdiction_id);
      expect(s.place).toBe('kakawadi');
      clearSession(id);
    });

    describe('typos: Photon, then an AI spelling, always confirmed', () => {
      const placeSpelling = require('../services/placeSpelling');
      const router = require('../services/agentIntentRouter');
      afterEach(() => jest.restoreAllMocks());
      /** As if the AI were working (these tests have no key): the reader does not report it down. */
      const aiLooksUp = (id) => {
        const real = router.readDetails;
        jest.spyOn(router, 'readDetails').mockImplementation(async (a) => ({ ...(await real(a)), aiUnavailable: false }));
        _sessions.get(id).lastAiFailure = 0;
      };

      test('a typo Photon forgives is offered as "Did you mean", and yes uses it', async () => {
        const id = sid();
        await toAreaQuestion(id);
        let r = await say(id, `its in bibewadi area in ${CITY}`);
        expect(r.type).toBe('question');
        expect(r.text).toMatch(new RegExp(`Did you mean Bibwewadi, ${CITY}, ${STATE}\\? \\(found on OpenStreetMap\\)`));
        expect(r.options.map((o) => o.value)).toEqual(['yes', 'no']);
        expect(_sessions.get(id).ward).toBeNull(); // nothing decided yet
        const photon = requests.find((q) => q.path === '/api');
        expect(photon.params).toMatchObject({ q: `bibewadi, ${CITY}`, limit: '5', lang: 'en', bbox: '68.1,6.5,97.4,35.7' });

        r = await say(id, 'yes');
        const s = _sessions.get(id);
        expect(s.ward.id).toBe(rows.city.jurisdiction_id);
        expect(s.located.label).toBe(`Bibwewadi, ${CITY}, ${STATE}`);
        expect(r.text).toMatch(/^Thanks\./);
        clearSession(id);
      });

      test('the title names the neighbourhood, and the spot drops "its"', async () => {
        const id = sid();
        await toAreaQuestion(id);
        _sessions.get(id).place = null;
        await say(id, `bibewadi, ${CITY}`);
        let r = await say(id, 'yes');
        expect(_sessions.get(id).asked).toBe('__place');
        r = await say(id, 'its near vit college');
        expect(_sessions.get(id).place).toBe('near vit college');
        r = await skipExtras(id, r);
        expect(r.type).toBe('confirm');
        const title = r.summary.find((x) => x.label.startsWith('What')).value;
        expect(title).toMatch(/ in Bibwewadi$/);
        expect(title).not.toContain(CITY);
        clearSession(id);
      });

      test('no to "Did you mean": the city they typed, with their words as the spot', async () => {
        const id = sid();
        await toAreaQuestion(id);
        await say(id, `bibewadi, ${CITY}`);
        const r = await say(id, 'no');
        const s = _sessions.get(id);
        expect(s.ward.id).toBe(rows.city.jurisdiction_id);
        expect(s.located).toBeFalsy();
        expect(s.place).toBe('bibewadi');
        expect(r.text).toMatch(/with your words as the place/);
        clearSession(id);
      });

      test('a Photon answer that looks nothing like what was typed is not offered', async () => {
        const id = sid();
        await toAreaQuestion(id);
        const r = await say(id, `xyzabc, ${CITY}`);
        expect(r.text).not.toMatch(/Did you mean/);
        expect(_sessions.get(id).ward.id).toBe(rows.city.jurisdiction_id); // the named city
        clearSession(id);
      });

      test('an exact name from Photon needs no question', async () => {
        const id = sid();
        await toAreaQuestion(id);
        const r = await say(id, `Photonville, ${CITY}`);
        expect(r.text).toMatch(/Found it: Photonville/);
        clearSession(id);
      });

      test('an AI spelling is offered only after the map finds it, and is labelled', async () => {
        const spy = jest.spyOn(placeSpelling, 'suggestSpelling').mockResolvedValue(`Bibwewadi, ${CITY}`);
        const id = sid();
        await toAreaQuestion(id);
        aiLooksUp(id);
        const r = await say(id, `bbwwadi, ${CITY}`);
        expect(spy).toHaveBeenCalled();
        expect(r.text).toMatch(/Did you mean Bibwewadi.*\(spelling suggested by AI, checked on OpenStreetMap\)/);
        expect(r.aiSpelling).toBe(true);
        await say(id, 'yes');
        expect(_sessions.get(id).ward.id).toBe(rows.city.jurisdiction_id);
        clearSession(id);
      });

      test('an AI spelling that swaps in a different place is not offered', async () => {
        const spy = jest.spyOn(placeSpelling, 'suggestSpelling').mockResolvedValue(`Shivajinagar, ${CITY}`);
        const id = sid();
        await toAreaQuestion(id);
        aiLooksUp(id);
        const r = await say(id, `bbwwadi, ${CITY}`);
        expect(spy).toHaveBeenCalled();
        expect(r.text).not.toMatch(/Did you mean/);
        expect(r.text).toMatch(/could not find "bbwwadi" on the map/);
        clearSession(id);
      });

      test('no AI and nothing on the map: the named city, as before', async () => {
        jest.spyOn(placeSpelling, 'suggestSpelling').mockResolvedValue(null);
        const id = sid();
        await toAreaQuestion(id);
        const r = await say(id, `qqqq, ${CITY}`);
        expect(r.text).toMatch(/could not find "qqqq" on the map/);
        clearSession(id);
      });

      test('the summary card never guesses: a typo there is refused with a hint', async () => {
        const id = sid();
        await toAreaQuestion(id);
        let r = await skipExtras(id, await say(id, WARD));
        // Photon would offer Bibwewadi, but the card has no "Did you mean" step.
        r = await continueFormFilling(id, 'Edited the details', citizenUser, [], null, { edits: { __ward: 'bibewadi' } });
        expect(r.lead).toMatch(/could not find the area.*Check the spelling/);
        expect(_sessions.get(id).ward.id).toBe(rows.ward.jurisdiction_id);
        // With the city typed, it goes to that city.
        r = await continueFormFilling(id, 'Edited the details', citizenUser, [], null, { edits: { __ward: `bibewadi, ${CITY}` } });
        expect(_sessions.get(id).ward.id).toBe(rows.city.jurisdiction_id);
        clearSession(id);
      });
    });

    test('a place found on the map that no team covers is said plainly', async () => {
      const id = sid();
      await toAreaQuestion(id);
      const r = await say(id, 'far away village');
      expect(r.type).toBe('question');
      expect(r.text).toMatch(/I found Far Village.*no team covers it/);
      expect(_sessions.get(id).ward).toBeNull();
      clearSession(id);
    });

    test('a place OpenStreetMap does not know: the old answer', async () => {
      const id = sid();
      await toAreaQuestion(id);
      const r = await say(id, 'qwzx plorb');
      expect(r.text).toMatch(/could not find "qwzx plorb"/);
      clearSession(id);
    });

    test('a listed area name needs no lookup', async () => {
      const id = sid();
      await toAreaQuestion(id);
      requests = [];
      await say(id, WARD);
      expect(_sessions.get(id).ward.id).toBe(rows.ward.jurisdiction_id);
      expect(requests).toHaveLength(0);
      clearSession(id);
    });

    test('on the summary card, the area can be changed to any place', async () => {
      const id = sid();
      await toAreaQuestion(id);
      let r = await skipExtras(id, await say(id, WARD));
      expect(r.type).toBe('confirm');
      r = await continueFormFilling(id, 'Edited the details', citizenUser, [], null, { edits: { __ward: 'Karve Nagar' } });
      expect(r.type).toBe('confirm');
      expect(r.lead).toMatch(/Updated: area/);
      expect(_sessions.get(id).ward.id).toBe(rows.city.jurisdiction_id);
      const areaEdit = r.editable.find((x) => x.key === '__ward');
      expect(areaEdit.type).toBe('text');
      clearSession(id);
    });

    test('the phone\'s position is turned into an area to offer', async () => {
      const id = sid();
      await say(id, "There's a pothole outside my building");
      await say(id, 'infrastructure');
      const r = await say(id, '[User location: Some Road, Karve Nagar (18.4900°N, 73.8200°E)] severe');
      expect(_sessions.get(id).asked).toBe('__ward');
      expect(r.text).toMatch(new RegExp(`You seem to be in ${CITY}`));
      expect(requests.some((q) => q.path === '/reverse')).toBe(true);
      const next = await say(id, CITY);
      expect(_sessions.get(id).ward.id).toBe(rows.city.jurisdiction_id);
      expect(next.type).toBe('question');
      clearSession(id);
    });
  });
});
