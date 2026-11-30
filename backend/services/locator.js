/**
 * CIVIC-KALKI — where is this? (location slice L1)
 *
 * Two separate jobs:
 *   1. Understand the place. Any place the citizen names ("Karvenagar, Pune",
 *      "near FC Road") is looked up on OpenStreetMap (Nominatim). A phone's
 *      position is turned into an address the same way. No list of places
 *      is needed in our database.
 *   2. Decide who handles it. The address OpenStreetMap returns (suburb, city,
 *      district, state) is matched against our jurisdictions, most specific
 *      first: a covered ward, else its city, else its state. Ancestors must
 *      agree, so "Shivaji Nagar" in another city does not land in Pune's ward.
 *
 * Deterministic, not AI. Fail-closed: no answer, a timeout or the service
 * switched off returns null, and the assistant uses its own area list as before.
 * Only the place text (or the coordinates) is sent; never a name or phone.
 *
 * Nominatim's usage policy: at most one request per second, an identifying
 * User-Agent, results cached. All three are done here. Map data © OpenStreetMap
 * contributors (ODbL); the assistant shows that wherever a result is used.
 *
 * Configuration (backend/.env):
 *   GEOCODER            "nominatim" (default) or "off". Default "off" when
 *                       NODE_ENV=test, so tests never reach the internet.
 *   GEOCODER_URL        default https://nominatim.openstreetmap.org
 *                       (a self-hosted Nominatim works too)
 *   GEOCODER_COUNTRIES  ISO codes to search in, default "in"
 *   GEOCODER_TIMEOUT_MS default 3000
 *   GEOCODER_USER_AGENT default "CIVIC-KALKI civic assistant"; add your own
 *                       contact for a public deployment
 *   PHOTON              "on" (default) or "off": the typo-tolerant second search
 *   PHOTON_URL          default https://photon.komoot.io
 *
 * Search order (lookup): Nominatim, exact spelling → Photon, which forgives
 * typos ("bibewadi" → Bibwewadi), on the same OpenStreetMap data → a spelling
 * suggested by AI, used only if the map then finds it. A result that was not
 * an exact match is returned with `confirm: true`: the assistant asks "Did you
 * mean …?" before using it. A guess must also look like what was typed
 * (similar spelling), so it cannot jump to an unrelated place.
 */

const prisma = require('../db');

const DEFAULT_URL = 'https://nominatim.openstreetmap.org';
const MIN_GAP_MS = 1100; // Nominatim: at most one request per second
const CACHE_MAX = 1000;
const HIT_TTL_MS = 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 60 * 60 * 1000;
const ATTRIBUTION = '© OpenStreetMap contributors';

function provider() {
  const raw = String(process.env.GEOCODER || '').trim().toLowerCase();
  if (raw) return raw === 'off' ? 'off' : 'nominatim';
  return process.env.NODE_ENV === 'test' ? 'off' : 'nominatim';
}

function isEnabled() {
  return provider() !== 'off';
}

function baseUrl() {
  return String(process.env.GEOCODER_URL || DEFAULT_URL).trim().replace(/\/+$/, '');
}

function timeoutMs() {
  const n = Number(process.env.GEOCODER_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 3000;
}

function countries() {
  return String(process.env.GEOCODER_COUNTRIES || 'in').trim().toLowerCase();
}

function userAgent() {
  return String(process.env.GEOCODER_USER_AGENT || 'CIVIC-KALKI civic assistant').trim();
}

// ── Cache and rate limit ────────────────────────────────────────────────────

const cache = new Map();

function cached(key) {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (hit.expires < Date.now()) { cache.delete(key); return undefined; }
  return hit.value;
}

function remember(key, value) {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { value, expires: Date.now() + (value ? HIT_TTL_MS : MISS_TTL_MS) });
}

// One request per second to each service (Nominatim's policy; Photon's fair use).
const nextSlot = new Map();

/** Wait for this process's next request slot; false if that would take longer than the budget. */
async function takeSlot(budgetMs, service = 'nominatim') {
  const now = Date.now();
  const wait = Math.max(0, (nextSlot.get(service) || 0) - now);
  if (wait > budgetMs) return false;
  nextSlot.set(service, now + wait + MIN_GAP_MS);
  if (wait) await new Promise((r) => setTimeout(r, wait));
  return true;
}

async function fetchJson(path, params, { base = baseUrl(), service = 'nominatim' } = {}) {
  const budget = timeoutMs();
  const started = Date.now();
  if (!(await takeSlot(budget, service))) return null;
  const url = `${base}${path}?${new URLSearchParams(params)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, budget - (Date.now() - started)));
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': userAgent(), 'accept-language': 'en', accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn(`[LOCATOR] ${service} answered HTTP ${res.status}`);
      return null;
    }
    return await res.json();
  } catch (err) {
    console.warn(`[LOCATOR] ${service} lookup failed:`, err && err.name === 'AbortError' ? 'timed out' : String(err && err.message ? err.message : err));
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ── 1. Understand the place ─────────────────────────────────────────────────

// Address parts, most specific first, as Nominatim names them.
const PART_ORDER = ['neighbourhood', 'suburb', 'quarter', 'city_district', 'village', 'town', 'city',
  'municipality', 'county', 'state_district', 'state', 'country'];

/** Nominatim result → { label, latitude, longitude, parts: [most specific … country] } */
function toPlace(row) {
  if (!row || !row.address) return null;
  const parts = [];
  if (row.name) parts.push(String(row.name));
  for (const key of PART_ORDER) {
    const v = row.address[key];
    if (v && !parts.some((p) => compact(p) === compact(v))) parts.push(String(v));
  }
  if (!parts.length) return null;
  const latitude = Number(row.lat);
  const longitude = Number(row.lon);
  // A short, readable label: the place, its city and its state.
  const city = row.address.city || row.address.town || row.address.village || row.address.state_district || row.address.county;
  const label = [...new Set([parts[0], city, row.address.state].filter(Boolean))].join(', ');
  // An area people live in, or something in one (a flyover, a shop)?
  const isArea = ['place', 'boundary'].includes(row.category) || AREA_TYPES.includes(row.addresstype);
  const a = row.address;
  return {
    label,
    latitude: Number.isFinite(latitude) ? latitude : null,
    longitude: Number.isFinite(longitude) ? longitude : null,
    parts,
    countryCode: String(row.address.country_code || '').toLowerCase() || null,
    isArea,
    // The area to name in a title: the place itself, or the area it sits in.
    areaName: isArea ? parts[0] : (a.neighbourhood || a.suburb || a.quarter || a.village || a.town || a.city || null),
  };
}

/**
 * The place itself, without the words around it: "its in karvenagar, pune" →
 * "karvenagar, pune"; "near FC Road" → "FC Road". A search engine for places
 * finds nothing for whole sentences.
 */
function placeQuery(text) {
  let q = String(text || '').replace(/\[(?:User )?location:[^\]]*\]/gi, ' ').replace(/\s+/g, ' ').trim();
  const lead = /^(?:(?:it'?s|it is|its|this is|that is|that's|thats|the (?:area|place|location|spot) is|my area is|area is|location is|i am|i'm|im|we are|located|somewhere|it happened|happening)\s+)?(?:(?:in|at|near|around|close to|next to|opposite|behind|beside|on)\s+)?(?:the\s+)?/i;
  q = q.replace(lead, '');
  q = q.replace(/\s+(?:area|side|locality|region)\s*[.!]*$/i, '').replace(/[.!?]+$/, '').trim();
  // "bibwewadi area in pune" → "bibwewadi, pune"
  q = q.replace(/\s+(?:area|side|locality)?\s*(?:in|at)\s+(?=\S)/i, ', ').replace(/\s+(?:area|side|locality)\s*,/i, ',').trim();
  return q;
}

// Kinds of answer that name an area people live in, best first. A citizen who
// answers "which area?" means one of these, not a flyover or a bus stop.
const AREA_TYPES = ['neighbourhood', 'suburb', 'quarter', 'locality', 'hamlet', 'village', 'town',
  'city_district', 'city', 'municipality', 'county', 'state_district', 'state'];

/** The first answer that is an area; else Nominatim's own first answer. */
function bestResult(rows) {
  const isArea = (r) => ['place', 'boundary'].includes(r.category) || AREA_TYPES.includes(r.addresstype);
  return rows.find(isArea) || rows[0];
}

/** Look up a place the citizen typed. Null when off, not found or unreachable. */
async function search(text) {
  const q = placeQuery(text).slice(0, 200);
  if (!isEnabled() || q.length < 3) return null;
  const key = `s:${q.toLowerCase()}`;
  const hit = cached(key);
  if (hit !== undefined) return hit;
  // Several answers, so an area can win over a road or a shop with the same name.
  const params = { q, format: 'jsonv2', addressdetails: '1', limit: '5' };
  if (countries()) params.countrycodes = countries();
  const rows = await fetchJson('/search', params);
  if (rows === null) return null; // not cached: the service may be back soon
  const place = Array.isArray(rows) && rows.length ? toPlace(bestResult(rows)) : null;
  remember(key, place);
  return place;
}

// ── Photon: the same map data, forgiving typos ─────────────────────────────

function photonEnabled() {
  return isEnabled() && String(process.env.PHOTON || '').trim().toLowerCase() !== 'off';
}

function photonUrl() {
  return String(process.env.PHOTON_URL || 'https://photon.komoot.io').trim().replace(/\/+$/, '');
}

const INDIA_BBOX = '68.1,6.5,97.4,35.7'; // west, south, east, north
const PHOTON_AREA_TYPES = ['locality', 'district', 'city', 'county', 'state'];

/** Photon feature → the same shape as toPlace. */
function photonToPlace(feature) {
  const p = feature && feature.properties;
  if (!p || !p.name) return null;
  const parts = [];
  for (const v of [p.name, p.locality, p.district, p.city, p.county, p.state, p.country]) {
    if (v && !parts.some((x) => compact(x) === compact(v))) parts.push(String(v));
  }
  const [lon, lat] = (feature.geometry && feature.geometry.coordinates) || [];
  const label = [...new Set([p.name, p.city || p.county, p.state].filter(Boolean))].join(', ');
  return {
    label,
    latitude: Number.isFinite(Number(lat)) ? Number(lat) : null,
    longitude: Number.isFinite(Number(lon)) ? Number(lon) : null,
    parts,
    countryCode: String(p.countrycode || '').toLowerCase() || null,
    isArea: ['place', 'boundary'].includes(p.osm_key) || PHOTON_AREA_TYPES.includes(p.type),
    areaName: (['place', 'boundary'].includes(p.osm_key) || PHOTON_AREA_TYPES.includes(p.type)) ? p.name : (p.locality || p.district || p.city || null),
  };
}

/** Typo-tolerant search. Null when off, not found or unreachable. */
async function photonSearch(text) {
  const q = placeQuery(text).slice(0, 200);
  if (!photonEnabled() || q.length < 3) return null;
  const key = `p:${q.toLowerCase()}`;
  const hit = cached(key);
  if (hit !== undefined) return hit;
  const params = { q, limit: '5', lang: 'en' };
  const allowed = countries().split(',').map((c) => c.trim()).filter(Boolean);
  if (allowed.length === 1 && allowed[0] === 'in') params.bbox = INDIA_BBOX;
  const json = await fetchJson('/api', params, { base: photonUrl(), service: 'photon' });
  if (json === null) return null;
  const features = ((json && json.features) || [])
    .filter((f) => !allowed.length || allowed.includes(String(f.properties && f.properties.countrycode || '').toLowerCase()));
  const isArea = (f) => ['place', 'boundary'].includes(f.properties.osm_key) || PHOTON_AREA_TYPES.includes(f.properties.type);
  const best = features.find(isArea) || features[0];
  const place = best ? photonToPlace(best) : null;
  remember(key, place);
  return place;
}

// ── Does a guess look like what was typed? ─────────────────────────────────

function editDistance(a, b, cap) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    let rowMin = cur[0];
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > cap) return cap + 1;
    prev = cur;
  }
  return prev[b.length];
}

/**
 * How closely the place's own name matches some words of what was typed:
 * 'exact', 'close' (a few letters off, scaled to the length) or null.
 */
function spellingMatch(text, place) {
  if (!place || !place.parts || !place.parts.length) return null;
  const name = compact(place.parts[0]);
  if (name.length < 3) return null;
  const words = placeQuery(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const cap = Math.max(1, Math.floor(name.length / 4));
  let best = cap + 1;
  for (let len = 1; len <= 3; len += 1) {
    for (let i = 0; i + len <= words.length; i += 1) {
      best = Math.min(best, editDistance(compact(words.slice(i, i + len).join(' ')), name, cap));
      if (best === 0) return 'exact';
    }
  }
  return best <= cap ? 'close' : null;
}

/**
 * Find the place, most certain way first.
 * @param {string} text what the citizen typed
 * @param {(text: string) => Promise<string|null>} [suggestSpelling] AI spelling suggestion
 * @returns {Promise<{ place, how: 'map'|'photon'|'ai', confirm: boolean, suggestion?: string }|null>}
 */
async function lookup(text, suggestSpelling = null) {
  const exact = await search(text);
  if (exact && exact.isArea !== false) return { place: exact, how: 'map', confirm: false };

  // Nominatim found only something *in* an area ("karvenagar" → the Karvenagar
  // Flyover, because OpenStreetMap writes the area "Karve Nagar"). Photon, which
  // forgives spacing and typos, may know the area itself.
  if (exact) {
    const area = await photonSearch(text);
    const match = spellingMatch(text, area);
    if (area && area.isArea && match) return { place: area, how: 'photon', confirm: match !== 'exact' };
    return { place: exact, how: 'map', confirm: false };
  }

  const fuzzy = await photonSearch(text);
  const fuzzyMatch = spellingMatch(text, fuzzy);
  if (fuzzy && fuzzyMatch) return { place: fuzzy, how: 'photon', confirm: fuzzyMatch !== 'exact' };

  if (typeof suggestSpelling === 'function') {
    let suggestion = null;
    try { suggestion = await suggestSpelling(text); } catch (err) { suggestion = null; }
    if (suggestion && compact(suggestion) !== compact(placeQuery(text))) {
      const checked = (await search(suggestion)) || (await photonSearch(suggestion));
      // The map must know the suggestion, and it must still look like what was typed.
      if (checked && spellingMatch(text, checked)) return { place: checked, how: 'ai', confirm: true, suggestion };
    }
  }
  return null;
}

/** Turn a phone's position into an address. Null when off, not found or unreachable. */
async function reverse(latitude, longitude) {
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!isEnabled() || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const key = `r:${lat.toFixed(4)},${lon.toFixed(4)}`;
  const hit = cached(key);
  if (hit !== undefined) return hit;
  const row = await fetchJson('/reverse', { lat: String(lat), lon: String(lon), format: 'jsonv2', addressdetails: '1', zoom: '16' });
  if (row === null) return null;
  const place = row && !row.error ? toPlace(row) : null;
  remember(key, place);
  return place;
}

// ── 2. Decide who handles it ────────────────────────────────────────────────

/** Lowercase letters and digits only, without words that only say what kind of place it is. */
function compact(name) {
  return String(name || '').toLowerCase()
    .replace(/\b(city|district|taluka|tehsil|ward|municipal corporation|nagar palika|division)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

let jurisdictionCache = { at: 0, rows: null };

async function loadJurisdictions() {
  if (jurisdictionCache.rows && Date.now() - jurisdictionCache.at < 60 * 1000) return jurisdictionCache.rows;
  const rows = await prisma.jurisdictionMaster.findMany({
    where: { status: 'active' },
    select: { jurisdiction_id: true, name: true, type: true, parent_id: true },
    take: 50000,
  });
  jurisdictionCache = { at: Date.now(), rows };
  return rows;
}

/**
 * The most specific jurisdiction that matches the place and whose ancestors
 * agree with it. Returns { id, name, type, depth } or null.
 */
function matchJurisdiction(place, rows) {
  if (!place || !Array.isArray(place.parts) || !rows || !rows.length) return null;
  const byId = new Map(rows.map((r) => [r.jurisdiction_id, r]));
  const wanted = new Set(place.parts.map(compact).filter(Boolean));
  const ancestorsAgree = (row) => {
    let depth = 0;
    let p = row.parent_id ? byId.get(row.parent_id) : null;
    while (p) {
      depth += 1;
      if (!wanted.has(compact(p.name))) return -1;
      p = p.parent_id ? byId.get(p.parent_id) : null;
      if (depth > 20) return -1;
    }
    return depth;
  };
  for (const part of place.parts) {
    const key = compact(part);
    if (!key) continue;
    let best = null;
    for (const row of rows) {
      if (compact(row.name) !== key) continue;
      const depth = ancestorsAgree(row);
      if (depth < 0) continue;
      const exact = row.name.trim().toLowerCase() === String(part).trim().toLowerCase();
      // Deeper wins; at the same depth the exact name wins ("Pune" over "Pune District").
      if (!best || depth > best.depth || (depth === best.depth && exact && !best.exact)) {
        best = { id: row.jurisdiction_id, name: row.name, type: row.type, depth, exact };
      }
    }
    if (best) return { id: best.id, name: best.name, type: best.type, depth: best.depth };
  }
  return null;
}

/**
 * The area a record carries, which decides who reviews it: the place's name
 * when an area coordinator is assigned to it, otherwise none, which puts the
 * record in the general coordinator's queue (workflowEngine.areaScopeError,
 * locationVisibility). Without this, a record under a named area with no area
 * coordinator could be reviewed by no coordinator at all.
 */
async function areaFor(name) {
  const wanted = String(name || '').trim();
  if (!wanted) return null;
  const coordinator = await prisma.user.findFirst({
    where: { role: 'coordinator_area', assignedArea: { equals: wanted, mode: 'insensitive' } },
    select: { user_id: true },
  });
  return coordinator ? wanted : null;
}

/**
 * A jurisdiction the citizen named in so many words ("…, pune") that fits the
 * place found: its ancestors agree with the map's answer. Null when none, or
 * when the name is ambiguous.
 */
function namedByCitizen(text, place, rows) {
  if (!text) return null;
  const said = new Set();
  const words = String(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  for (let len = 1; len <= 3; len += 1) {
    for (let i = 0; i + len <= words.length; i += 1) said.add(compact(words.slice(i, i + len).join(' ')));
  }
  const byId = new Map(rows.map((r) => [r.jurisdiction_id, r]));
  const wanted = new Set(place.parts.map(compact).filter(Boolean));
  const fits = (row) => {
    for (let p = row.parent_id ? byId.get(row.parent_id) : null, n = 0; p; p = p.parent_id ? byId.get(p.parent_id) : null, n += 1) {
      if (n > 20 || !wanted.has(compact(p.name))) return false;
    }
    return true;
  };
  // Only places that hold other places (a city, a district): a citizen naming
  // their city is telling us which one, not naming a ward.
  const parents = new Set(rows.map((r) => r.parent_id).filter(Boolean));
  const hits = rows.filter((r) => parents.has(r.jurisdiction_id) && r.parent_id && compact(r.name).length >= 3 && said.has(compact(r.name)) && fits(r));
  const names = new Set(hits.map((r) => compact(r.name)));
  if (names.size !== 1) return null;
  return hits.sort((a, b) => a.name.length - b.name.length)[0];
}

/**
 * A city (or district, state) the citizen named in so many words, found
 * without the map: used when the map does not know their spelling of the
 * neighbourhood. Returns { id, name, type, area, rest } with `rest` the rest of
 * what they typed ("bibewadi"), or null when no name or an ambiguous one.
 */
async function cityNamedIn(text) {
  const rows = await loadJurisdictions();
  const query = placeQuery(text);
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const parents = new Set(rows.map((r) => r.parent_id).filter(Boolean));
  let best = null;
  for (let len = 3; len >= 1 && !best; len -= 1) {
    for (let i = 0; i + len <= words.length; i += 1) {
      const key = compact(words.slice(i, i + len).join(' '));
      if (key.length < 3) continue;
      const exactText = words.slice(i, i + len).join(' ');
      const hits = rows.filter((r) => r.parent_id && compact(r.name) === key
        && (parents.has(r.jurisdiction_id) || ['city', 'town', 'district'].includes(String(r.type || '').toLowerCase())));
      // The same name under two different states is not guessed.
      if (new Set(hits.map((r) => r.parent_id)).size !== 1) continue;
      // "Pune" the city over "Pune District".
      hits.sort((a, b) => Number(b.name.toLowerCase() === exactText) - Number(a.name.toLowerCase() === exactText));
      best = { row: hits[0], from: i, len };
      break;
    }
  }
  if (!best) return null;
  const rest = words.filter((_, i) => i < best.from || i >= best.from + best.len).join(' ').trim();
  return { id: best.row.jurisdiction_id, name: best.row.name, type: best.row.type, area: await areaFor(best.row.name), rest: rest || null };
}

function isWithin(rows, childId, ancestorId) {
  const byId = new Map(rows.map((r) => [r.jurisdiction_id, r]));
  for (let r = byId.get(childId), n = 0; r && n < 20; r = r.parent_id ? byId.get(r.parent_id) : null, n += 1) {
    if (r.jurisdiction_id === ancestorId) return true;
  }
  return false;
}

/**
 * Where a record about this place goes: { id, name, type, area } or null.
 * `text` is what the citizen typed: a city they named ("karvenagar, pune")
 * wins over a different place the map's answer happens to sit in, unless the
 * map's answer is inside that city.
 */
async function routeFor(place, text = '') {
  const rows = await loadJurisdictions();
  let match = matchJurisdiction(place, rows);
  const named = namedByCitizen(text, place, rows);
  if (named && (!match || !isWithin(rows, match.id, named.jurisdiction_id))) {
    match = { id: named.jurisdiction_id, name: named.name, type: named.type };
  }
  if (!match) return null;
  return { id: match.id, name: match.name, type: match.type, area: await areaFor(match.name) };
}

module.exports = {
  search,
  photonSearch,
  lookup,
  spellingMatch,
  reverse,
  routeFor,
  areaFor,
  cityNamedIn,
  matchJurisdiction,
  isEnabled,
  ATTRIBUTION,
  // exposed for tests
  _compact: compact,
  _placeQuery: placeQuery,
  _bestResult: bestResult,
  _toPlace: toPlace,
  _clearCache: () => { cache.clear(); jurisdictionCache = { at: 0, rows: null }; nextSlot.clear(); },
};
