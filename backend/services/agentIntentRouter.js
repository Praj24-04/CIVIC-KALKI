/**
 * CIVIC-KALKI — Civic assistant: understanding layer
 *
 * Turns what a citizen typed into structured facts. It never decides what
 * happens next and never writes anything: the conversation engine
 * (agentFormFiller.js) does that, in code, and checks everything returned here
 * against metadata before using it.
 *
 * Two interpreters with the same output:
 *   - the AI model, when a key is configured and it answers in time;
 *   - plain rules, always available, used when there is no AI or it fails.
 * So the assistant keeps working with no AI at all; it just asks a little more.
 */

const aiClient = require('./aiClient');

// ── Text helpers ─────────────────────────────────────────────────────────────

const STOPWORDS = new Set(('a an the and or but of to in on at for from with by is are was were be been am it its this that these those '
  + 'there here my our your their his her i we you they me us them not no do does did have has had can could will would should '
  + 'please want need like get got just very really so too also about near outside inside some any what which who how when where why '
  + 'hi hello hey thanks thank ok okay yes no '
  // verbs that open a service description ("Report a…", "Start a…") say nothing about which service
  + 'report start record set post find propose register organise organize track create make give add raise file submit request send help').split(' '));

function normalize(text) {
  return String(text || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

/** Very light stemming, enough to match "potholes" with "pothole" and "leaking" with "leak". */
function stem(word) {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function tokens(text) {
  return normalize(text).split(' ').filter((w) => w.length > 1 && !STOPWORDS.has(w)).map(stem);
}

function cleanJson(text) {
  let s = String(text || '').trim();
  if (s.startsWith('```')) s = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  return first >= 0 && last > first ? s.slice(first, last + 1) : s;
}

// ── AI call: one retry, and only when the model answered but not usably ──────

/**
 * Ask the model for a JSON object.
 * @param {string|Array} prompt
 * @param {(data: object) => boolean} isValid
 * @returns {Promise<{ data: object|null, aiUnavailable: boolean }>}
 *   aiUnavailable = no usable AI (no key, timeout, network, provider error).
 */
/** How long one chat AI call may take before the rules answer instead (env AGENT_AI_TIMEOUT_MS, default 8 s). */
function chatTimeoutMs() {
  const n = Number(process.env.AGENT_AI_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 8000;
}

async function askJson(prompt, isValid) {
  if (!aiClient.isConfigured()) return { data: null, aiUnavailable: true };
  let model;
  try {
    model = aiClient.getModel(
      { generationConfig: { temperature: 0.1, responseMimeType: 'application/json' } },
      { timeoutMs: chatTimeoutMs() }
    );
  } catch (err) {
    return { data: null, aiUnavailable: true };
  }
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const payload = attempt === 1 || typeof prompt !== 'string'
        ? prompt
        : `${prompt}\n\nYour previous answer was not valid. Return ONLY the JSON object described above.`;
      const result = await model.generateContent(payload);
      const data = JSON.parse(cleanJson(result.response.text()));
      if (data && typeof data === 'object' && isValid(data)) return { data, aiUnavailable: false };
    } catch (err) {
      // The call itself failed: do not try again, the handle is marked unavailable.
      if (aiClient.isAiUnavailable(err)) {
        console.warn('[CIVIC ASSISTANT] AI unavailable, using rules for a minute:', String(err.message || err).slice(0, 200));
        return { data: null, aiUnavailable: true };
      }
      // Otherwise it was an unusable answer: one more attempt.
    }
  }
  return { data: null, aiUnavailable: false };
}

// ── Intent, by rules ─────────────────────────────────────────────────────────

const YES = /^(yes|yes please|yep|yeah|ya|y|ok|okay|sure|correct|right|confirm|confirmed|go ahead|send|send it|submit|submit it|do it|looks good|that s right|thats right|haan|ha|ho|theek hai)$/;
const NO = /^(no|nope|nah|n|not yet|wait|hold on|don t|dont|do not|not now)$/;
const CANCEL = /\b(cancel|never ?mind|forget it|stop this|start over|discard|drop it)\b/;
const STATUS = /\b(status|any update|updates?|track|tracking|what happened|whats happening|what is happening|progress)\b.*\b(request|requests|complaint|complaints|report|reports|case|cases|it|mine|my)\b|\bmy (requests|complaints|reports|cases)\b|^(status|track|updates?)$/;
const CORRECTION = /\b(actually|sorry|i meant|i mean|not .+ but|change|correct|instead|wrong|should be|make it|update)\b/;

/**
 * Plain status words only ("status", "track", "my requests"). In the middle of
 * a report this is what counts as a status question, so a correction such as
 * "update it, the area is Aundh" stays with the report.
 */
function isPlainStatus(message) {
  return /\b(status|track|tracking)\b|\bmy (requests|complaints|reports|cases)\b/.test(normalize(message));
}

function ruleIntent(message) {
  const n = normalize(message);
  if (!n) return 'other';
  if (YES.test(n)) return 'confirm';
  if (NO.test(n)) return 'deny';
  if (CANCEL.test(n)) return 'cancel';
  if (STATUS.test(n)) return 'status';
  return 'file';
}

// ── Choosing a service ───────────────────────────────────────────────────────

/**
 * Score each service against the message using only the service's own
 * metadata: name, description, form and section names, field labels, options.
 * @returns {Array<{ id:number, score:number }>} best first
 */
function scoreServices(message, services) {
  const words = new Set(tokens(message));
  return services
    .map((s) => {
      let strong = 0;
      let weak = 0;
      for (const w of words) {
        if (s.keywords.strong.has(w)) strong += 1;
        else if (s.keywords.weak.has(w)) weak += 1;
      }
      // `strong` = words from the service's own name and description;
      // `weak`   = words that only appear in its form (labels, options).
      return { id: s.id, strong, weak, score: strong * 2 + weak };
    })
    .sort((a, b) => b.strong - a.strong || b.weak - a.weak || a.id - b.id);
}

/**
 * Which service does the citizen mean?
 * @returns {Promise<{ serviceId:number|null, candidates:number[], intent:string, source:'ai'|'rules', aiUnavailable:boolean }>}
 *   serviceId is set only when the choice is clear; otherwise `candidates` holds
 *   the ones worth offering (possibly empty).
 */
async function chooseService(message, services, { useAi = true } = {}) {
  const ranked = scoreServices(message, services);
  const intent = ruleIntent(message);
  const top = ranked[0];
  const second = ranked[1];
  const rules = {
    intent,
    // Sure only when this service's description is the only one the words point to.
    serviceId: top && top.strong >= 1 && (!second || second.strong === 0) ? top.id : null,
    candidates: (ranked.some((r) => r.strong > 0) ? ranked.filter((r) => r.strong > 0) : ranked.filter((r) => r.weak > 0))
      .slice(0, 3).map((r) => r.id),
    source: 'rules',
    aiUnavailable: false,
  };
  if (!useAi || !services.length) return rules;

  const prompt = `A citizen wrote to a city's civic assistant. Decide what they want.

SERVICES (the only ones that exist):
${services.map((s) => `- id ${s.id}: ${s.label}. ${s.description || ''}`).join('\n')}

CITIZEN: "${String(message).slice(0, 1500)}"

Return JSON only:
{"intent": "file" | "status" | "cancel" | "other",
 "service_id": <one id from the list, or null if none clearly fits or more than one could>,
 "candidate_ids": [<up to 3 ids that could fit, best first>]}
"file" = they want something done or reported. "status" = they ask about requests they already sent.
Never invent an id. If unsure between services, use null and list the candidates.`;

  const ids = new Set(services.map((s) => s.id));
  const { data, aiUnavailable } = await askJson(prompt, (d) =>
    ['file', 'status', 'cancel', 'other'].includes(d.intent) &&
    (d.service_id === null || ids.has(Number(d.service_id))));
  if (!data) return { ...rules, aiUnavailable };

  const candidates = (Array.isArray(data.candidate_ids) ? data.candidate_ids : [])
    .map(Number).filter((id) => ids.has(id)).slice(0, 3);
  return {
    intent: intent === 'confirm' || intent === 'deny' ? intent : data.intent,
    serviceId: data.service_id === null ? null : Number(data.service_id),
    candidates: candidates.length ? candidates : rules.candidates,
    source: 'ai',
    aiUnavailable: false,
  };
}

/** A detail that is a judgement only the citizen may make (severity, urgency, priority). */
const JUDGEMENT = /sever|urgen|priorit|serious|criticality|impact/i;
function isJudgement(field) {
  // Declared by the form (role "severity"); older forms are recognised by name.
  if (typeof field.judgement === 'boolean') return field.judgement;
  return JUDGEMENT.test(`${field.key || ''} ${field.label || ''}`);
}

// ── Reading details out of a message ─────────────────────────────────────────

/**
 * Guessing from spelling (typos, "did you mean") only works on a short list.
 * Against thousands of place names a couple of letters off is usually another
 * town ("karvenagar" is two letters from Karimnagar, Telangana), so a long list
 * gets exact names only and the location lookup (services/locator.js), which
 * also checks that the city and state agree, does the rest.
 */
const FUZZY_MAX_AREAS = 60;

/**
 * Find a ward the message names. Longest name first, whole words only.
 * `minNameLength`: ignore shorter names. With thousands of places listed, a
 * short one is often an ordinary word too ("paani nahi aa raha" is not the
 * town of Raha), so outside an answer to "which area?" only longer names count.
 */
function findWard(message, allWards, { minNameLength = 0 } = {}) {
  const wards = minNameLength ? allWards.filter((w) => compact(w.name).length >= minNameLength) : allWards;
  const n = ` ${normalize(message)} `;
  const sorted = [...wards].sort((a, b) => b.name.length - a.name.length);
  const exact = sorted.find((w) => n.includes(` ${normalize(w.name)} `));
  if (exact) {
    // The same name in two places (Aurangabad, Maharashtra and Bihar) is not guessed.
    const same = wards.filter((w) => normalize(w.name) === normalize(exact.name));
    return same.length > 1 ? null : exact;
  }
  if (wards.length > FUZZY_MAX_AREAS) return null;
  // The same name written with or without spaces: "shivaji nagar" = "Shivajinagar".
  const words = normalize(message).split(' ').filter(Boolean);
  for (let len = 3; len >= 1; len -= 1) {
    for (let i = 0; i + len <= words.length; i += 1) {
      const joined = words.slice(i, i + len).join('');
      const hit = sorted.find((w) => compact(w.name).length >= 5 && compact(w.name) === joined);
      if (hit) return hit;
    }
  }
  // A small typo in a longer name: one letter off for 6-7 letters, two for 8+.
  let best = null;
  for (let len = 1; len <= 3; len += 1) {
    for (let i = 0; i + len <= words.length; i += 1) {
      const joined = words.slice(i, i + len).join('');
      for (const w of sorted) {
        const name = compact(w.name);
        if (name.length < 6) continue;
        const allowed = name.length >= 8 ? 2 : 1;
        const d = editDistance(joined, name, allowed);
        if (d <= allowed && (!best || d < best.d)) best = { w, d };
      }
    }
  }
  return best ? best.w : null;
}

/** Areas whose names look close to what was written, for "did you mean…?". */
function closeWards(message, wards, max = 3) {
  if (wards.length > FUZZY_MAX_AREAS) return [];
  const words = normalize(message).split(' ').filter(Boolean);
  const scored = [];
  for (const w of wards) {
    const name = compact(w.name);
    if (name.length < 4) continue;
    // Close means a few letters off, scaled to the name, never more than 3.
    const allowed = Math.min(3, Math.max(1, Math.floor(name.length / 3)));
    let d = Infinity;
    for (let len = 1; len <= 3; len += 1) {
      for (let i = 0; i + len <= words.length; i += 1) d = Math.min(d, editDistance(words.slice(i, i + len).join(''), name, allowed));
    }
    if (d <= allowed) scored.push({ w, d });
  }
  return scored.sort((a, b) => a.d - b.d).slice(0, max).map((x) => x.w);
}

function compact(text) {
  return normalize(text).replace(/\s+/g, '');
}

/** Levenshtein distance, stopping early once it exceeds `limit`. */
function editDistance(a, b, limit = Infinity) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > limit) return limit + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Find which option of a choice field the message names. */
function findOption(message, options) {
  const n = ` ${normalize(message)} `;
  const exact = options.find((o) => normalize(o) === n.trim());
  if (exact) return exact;
  const sorted = [...options].sort((a, b) => String(b).length - String(a).length);
  const named = sorted.find((o) => n.includes(` ${normalize(o)} `));
  if (named) return named;
  // "the second one", "2"
  const m = n.match(/^\s*(\d{1,2})\s*$/);
  if (m && options[Number(m[1]) - 1]) return options[Number(m[1]) - 1];
  // One distinctive word of a multi-word option ("transport" for "Public Transport")
  const words = new Set(tokens(message));
  const byWord = options.filter((o) => tokens(o).some((t) => words.has(t)));
  return byWord.length === 1 ? byWord[0] : null;
}

/** A place phrase such as "outside my building" or "near the bus stand": a few words, cut at the next clause. */
function findPlace(message) {
  const m = String(message || '').match(/\b(outside|near|opposite|behind|beside|next to|in front of|at the)\s+([^.,;!?\n]{3,60})/i);
  if (!m) return null;
  const rest = m[2].split(/\s+(?:has|have|had|is|are|was|were|for|since|and|but|which|that|because|so|it|its|in)\b/i)[0];
  const words = rest.trim().split(/\s+/).slice(0, 6).join(' ');
  return words.length >= 3 ? `${m[1]} ${words}`.trim() : null;
}

/**
 * Read what a message says about the chosen service's fields.
 * @param {object} args
 * @param {string} args.message
 * @param {Array}  args.fields        [{ key, label, type, options }]
 * @param {Array}  args.wards         [{ id, name }]
 * @param {string|null} args.askedKey the field the assistant just asked about ('__ward' for the area)
 * @param {Array}  args.history       earlier citizen messages
 * @param {'collect'|'confirm'} args.phase
 * @returns {Promise<{ intent:string, values:Object, ward:object|null, place:string|null, source:'ai'|'rules', aiUnavailable:boolean }>}
 *   values are raw; the engine validates each one against the field's metadata.
 */
async function readDetails({ message, fields, wards, askedKey = null, history = [], phase = 'collect', useAi = true }) {
  // Rules first: they are instant, and they are the floor the AI result is laid over.
  const intent = ruleIntent(message);
  const values = {};
  for (const f of fields) {
    if (f.type !== 'choice' || !f.options.length) continue;
    // A bare answer only counts for the field that was asked about.
    const picked = findOption(message, f.options);
    if (!picked) continue;
    // An optional detail is taken from free text only when the whole option is
    // named ("outside my building" is a place, not "My building or society").
    if (!f.mandatory && f.key !== askedKey && !` ${normalize(message)} `.includes(` ${normalize(picked)} `)) continue;
    const bare = normalize(message) === normalize(picked) || /^\s*\d{1,2}\s*$/.test(message);
    if (f.key === askedKey || !bare) values[f.key] = picked;
  }
  const rules = {
    intent: intent === 'file' && phase === 'confirm' && CORRECTION.test(normalize(message)) ? 'correct' : intent,
    values,
    ward: findWard(message, wards, { minNameLength: askedKey === '__ward' || wards.length <= FUZZY_MAX_AREAS ? 0 : 6 }),
    place: findPlace(message),
    source: 'rules',
    aiUnavailable: false,
  };
  if (!useAi || ['confirm', 'deny'].includes(intent)) return rules;
  // The message is exactly one of the choices just offered (a tapped chip, or the
  // option typed out): the rules already have the whole answer, so do not make
  // the citizen wait for a model round trip.
  const bareMessage = normalize(message);
  if (askedKey && rules.values[askedKey] && bareMessage === normalize(rules.values[askedKey])) return rules;
  if (askedKey === '__ward' && rules.ward && bareMessage === normalize(rules.ward.name)) return rules;

  const prompt = `You read one message from a citizen who is talking to a city's civic assistant, and extract facts. You do not reply to the citizen.

DETAILS THE ASSISTANT CAN RECORD (use these keys only):
${fields.map((f) => `- "${f.key}": ${f.label} (${f.type}${f.options.length ? `; must be one of: ${f.options.join(' | ')}` : ''})`).join('\n')}

AREAS (use one of these names exactly, or null): ${wards.length > FUZZY_MAX_AREAS ? '(too many to list: always null)' : wards.map((w) => w.name).join(', ') || '(none)'}

${history.length ? `EARLIER, THE CITIZEN SAID:\n${history.slice(-6).map((h) => `- ${String(h).slice(0, 400)}`).join('\n')}\n` : ''}${askedKey ? `THE ASSISTANT JUST ASKED ABOUT: "${askedKey === '__ward' ? 'the area' : askedKey}"\n` : ''}
THE CITIZEN NOW SAYS: "${String(message).slice(0, 1500)}"

Return JSON only:
{"intent": "answer" | "correct" | "confirm" | "deny" | "cancel" | "status" | "other",
 "values": {<key>: <value>, ...},
 "area": <an area name from the list, or null>,
 "place": <a short landmark or address they mentioned, or null>}
TODAY IS: ${new Date().toISOString().slice(0, 10)}

Rules:
- Put in "values" only what the citizen actually said or what plainly follows from it. Never guess personal details.
- A date only if the citizen gave one; turn "yesterday" or "since 3 days" into YYYY-MM-DD counting back from today. Never make one up.
- How serious, urgent or important it is, is for the citizen to say: leave such details out unless they said it.
- For a choice, the value must be one of the listed options, chosen only if it clearly fits; otherwise leave the key out.
- "correct" = they are changing something said before. Include only the changed keys.
- "confirm"/"deny" = a plain yes/no to sending. "cancel" = they want to stop.`;

  const keys = new Set(fields.map((f) => f.key));
  const { data, aiUnavailable } = await askJson(prompt, (d) => typeof d.intent === 'string' && (!d.values || typeof d.values === 'object'));
  if (!data) return { ...rules, aiUnavailable };

  const aiValues = {};
  for (const [k, v] of Object.entries(data.values || {})) {
    if (!keys.has(k) || v === null || v === undefined || String(v).trim() === '') continue;
    // How serious it is is the citizen's call: an AI reading counts only as their
    // answer to that very question, never as an inference from the description.
    const field = fields.find((f) => f.key === k);
    if (field && isJudgement(field) && k !== askedKey) continue;
    aiValues[k] = v;
  }
  const aiWard = data.area ? wards.find((w) => normalize(w.name) === normalize(data.area)) || null : null;
  const aiIntent = ['answer', 'correct', 'confirm', 'deny', 'cancel', 'status', 'other'].includes(data.intent) ? data.intent : 'answer';
  return {
    intent: aiIntent === 'answer' ? rules.intent : aiIntent,
    values: { ...aiValues, ...rules.values }, // an option the citizen named outright wins over an inference
    ward: rules.ward || aiWard,
    place: rules.place || (data.place ? String(data.place).slice(0, 120) : null),
    source: 'ai',
    aiUnavailable: false,
  };
}

module.exports = {
  askJson,
  chooseService,
  readDetails,
  ruleIntent,
  isPlainStatus,
  scoreServices,
  findWard,
  closeWards,
  FUZZY_MAX_AREAS,
  findOption,
  findPlace,
  tokens,
  normalize,
};
