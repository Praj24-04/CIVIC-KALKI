/**
 * CIVIC-KALKI — jurisdictions from OpenStreetMap (`npm run import:geo:osm`).
 *
 * Builds India → states → { districts, cities and towns } in JurisdictionMaster
 * from OpenStreetMap's own data (Overpass API). The assistant looks places up on
 * OpenStreetMap too (services/locator.js), so the names here are the names the
 * lookup returns: "Gurugram", not an old list's "Gurgaon".
 *
 *   India (country)
 *   └─ Haryana (state)               OSM boundary, admin_level 4
 *      ├─ Gurugram District (district) OSM boundary, admin_level 5
 *      └─ Gurugram (city)            OSM place=city|town inside the state
 *
 * Names: English name (`name:en`) when OpenStreetMap has one, else `name`, the
 * same rule as the lookup's accept-language=en. Each row's `code` keeps its
 * OpenStreetMap id (osm:r123 / osm:n456), so a re-run updates a renamed place
 * instead of adding a second one. Safe to re-run; nothing is deleted. Rows that
 * already exist with the same name under the same parent (seeded wards' cities,
 * an earlier import) are reused.
 *
 * Usage:
 *   npm run import:geo:osm                       # all states (takes a few minutes)
 *   npm run import:geo:osm -- --state=Haryana    # one state
 *   npm run import:geo:osm -- --dry-run          # count only, write nothing
 *   npm run import:geo:osm -- --no-towns         # cities only, no towns
 *   npm run import:geo:osm -- --endpoint=https://overpass.kumi.systems/api/interpreter
 *
 * Map data © OpenStreetMap contributors, ODbL.
 */

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });

const DEFAULT_ENDPOINT = 'https://overpass-api.de/api/interpreter';
const PAUSE_MS = 2000; // between states, to be polite to the public Overpass servers
const USER_AGENT = 'CIVIC-KALKI jurisdiction import';

// ── Overpass ────────────────────────────────────────────────────────────────

const STATES_QUERY = `[out:json][timeout:180];
area["ISO3166-1"="IN"]["admin_level"="2"]->.in;
rel(area.in)["boundary"="administrative"]["admin_level"="4"];
out tags;`;

function stateQuery(relationId, { towns = true } = {}) {
  const places = towns ? '^(city|town)$' : '^city$';
  return `[out:json][timeout:300];
rel(${Number(relationId)});map_to_area->.s;
(
  rel(area.s)["boundary"="administrative"]["admin_level"="5"];
  node(area.s)["place"~"${places}"];
);
out tags;`;
}

// Busy, overloaded or timed out: worth waiting and asking again.
const RETRY_STATUS = new Set([429, 502, 503, 504]);
const ATTEMPTS = 4;

async function overpass(query, endpoint = DEFAULT_ENDPOINT, log = console.log) {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    let res = null;
    let failure = null;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': USER_AGENT },
        body: new URLSearchParams({ data: query }),
      });
    } catch (err) {
      failure = err;
    }
    if (res && res.ok) return res.json();
    const why = res ? `HTTP ${res.status}` : String(failure && failure.message ? failure.message : failure);
    if ((!res || RETRY_STATUS.has(res.status)) && attempt < ATTEMPTS) {
      const wait = attempt * 20;
      log(`  Overpass is busy (${why}); trying again in ${wait} s (attempt ${attempt + 1} of ${ATTEMPTS})...`);
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    throw new Error(`Overpass answered ${why}`);
  }
  throw new Error('Overpass did not answer.');
}

// ── Reading the answer ──────────────────────────────────────────────────────

/** English name when there is one, as the lookup asks for (accept-language=en). */
function nameOf(tags) {
  return String((tags && (tags['name:en'] || tags.name)) || '').trim();
}

/** States: [{ osmId, name }] */
function parseStates(json) {
  return (json && json.elements ? json.elements : [])
    .filter((e) => e.type === 'relation' && nameOf(e.tags))
    .map((e) => ({ osmId: e.id, name: nameOf(e.tags) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** A state's districts and places: [{ code, name, type }] with no duplicate names. */
function parseStateContents(json) {
  const out = [];
  const seen = new Set();
  for (const e of (json && json.elements) || []) {
    const name = nameOf(e.tags);
    if (!name) continue;
    let item = null;
    if (e.type === 'relation' && e.tags.admin_level === '5') item = { code: `osm:r${e.id}`, name, type: 'district' };
    else if (e.type === 'node' && ['city', 'town'].includes(e.tags.place)) item = { code: `osm:n${e.id}`, name, type: e.tags.place };
    if (!item) continue;
    // One row per name under a state (the table allows one); districts come first.
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out.sort((a, b) => (a.type === 'district' ? 0 : 1) - (b.type === 'district' ? 0 : 1) || a.name.localeCompare(b.name));
}

// ── Writing ─────────────────────────────────────────────────────────────────

/**
 * Find a row by its OpenStreetMap code, else by name under the same parent;
 * create it if neither exists. A renamed place is renamed, not duplicated.
 * @returns {Promise<{ row: object, action: 'created'|'updated'|'kept' }>}
 */
async function upsert(prisma, { name, type, code, parentId }) {
  let row = code ? await prisma.jurisdictionMaster.findFirst({ where: { code, parent_id: parentId } }) : null;
  if (!row) row = await prisma.jurisdictionMaster.findFirst({ where: { parent_id: parentId, name } });
  if (!row) {
    row = await prisma.jurisdictionMaster.create({ data: { name, type, code: code || null, parent_id: parentId, status: 'active' } });
    return { row, action: 'created' };
  }
  const data = {};
  if (code && row.code !== code && (!row.code || row.code.startsWith('osm:'))) data.code = code;
  if (code && row.code === code && row.name !== name) {
    // Renamed on OpenStreetMap: rename here too, unless another row already has the new name.
    const clash = await prisma.jurisdictionMaster.findFirst({ where: { parent_id: parentId, name } });
    if (!clash) data.name = name;
  }
  if (!Object.keys(data).length) return { row, action: 'kept' };
  row = await prisma.jurisdictionMaster.update({ where: { jurisdiction_id: row.jurisdiction_id }, data });
  return { row, action: 'updated' };
}

/**
 * The whole import. `fetchOverpass(query)` is injectable for tests.
 * @returns {Promise<{ states: number, created: number, updated: number, kept: number }>}
 */
async function importFromOsm({ prisma, fetchOverpass, countryName = 'India', onlyState = null, towns = true, dryRun = false, pauseMs = PAUSE_MS, log = console.log }) {
  const totals = { states: 0, created: 0, updated: 0, kept: 0, planned: 0 };
  log('Asking OpenStreetMap for the list of states (this can take a minute or two)...');
  const states = parseStates(await fetchOverpass(STATES_QUERY))
    .filter((s) => !onlyState || s.name.toLowerCase() === String(onlyState).toLowerCase());
  if (!states.length) throw new Error(onlyState ? `No state named "${onlyState}" on OpenStreetMap.` : 'OpenStreetMap returned no states.');

  let country = null;
  if (!dryRun) {
    country = await prisma.jurisdictionMaster.findFirst({ where: { parent_id: null, name: countryName } })
      || await prisma.jurisdictionMaster.create({ data: { name: countryName, type: 'country', status: 'active' } });
  }

  for (const [i, state] of states.entries()) {
    if (i && pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
    log(`Fetching ${state.name} (${i + 1} of ${states.length})...`);
    const items = parseStateContents(await fetchOverpass(stateQuery(state.osmId, { towns })));
    totals.states += 1;
    if (dryRun) {
      totals.planned += 1 + items.length;
      log(`  ${state.name}: ${items.filter((x) => x.type === 'district').length} districts, ${items.filter((x) => x.type !== 'district').length} cities/towns`);
      continue;
    }
    const s = await upsert(prisma, { name: state.name, type: 'state', code: `osm:r${state.osmId}`, parentId: country.jurisdiction_id });
    totals[s.action] += 1;
    for (const item of items) {
      const r = await upsert(prisma, { ...item, parentId: s.row.jurisdiction_id });
      totals[r.action] += 1;
    }
    log(`  ${state.name}: ${items.length} places`);
  }
  return totals;
}

module.exports = { importFromOsm, parseStates, parseStateContents, nameOf, upsert, STATES_QUERY, stateQuery };

if (require.main === module) {
  const args = process.argv.slice(2);
  const arg = (k) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : null; };
  const dryRun = args.includes('--dry-run');
  const endpoint = arg('endpoint') || DEFAULT_ENDPOINT;
  const prisma = require('../db');
  console.log(`CIVIC-KALKI — jurisdictions from OpenStreetMap${dryRun ? ' (dry run, nothing written)' : ''}`);
  console.log(`Source: ${new URL(endpoint).host}. Map data © OpenStreetMap contributors.`);
  importFromOsm({
    prisma,
    fetchOverpass: (q) => overpass(q, endpoint),
    log: console.log,
    onlyState: arg('state'),
    towns: !args.includes('--no-towns'),
    dryRun,
  })
    .then((t) => {
      console.log(dryRun
        ? `\nWould write about ${t.planned} rows across ${t.states} states.`
        : `\nDone: ${t.states} states; ${t.created} created, ${t.updated} updated, ${t.kept} already there.`);
      return prisma.$disconnect();
    })
    .catch(async (err) => {
      const hint = /fetch failed|ENOTFOUND|ECONNREFUSED|HTTP 5\d\d|HTTP 429/i.test(String(err.message)) ? ' (Overpass is busy or unreachable: wait a few minutes and run it again, or try another server with --endpoint=https://overpass.kumi.systems/api/interpreter)' : '';
      console.error(`\nImport failed: ${err.message}${hint}`);
      await prisma.$disconnect();
      // exitCode, not process.exit(): exiting while a network handle is closing
      // crashes Node on Windows ("Assertion failed ... UV_HANDLE_CLOSING").
      process.exitCode = 1;
    });
}
