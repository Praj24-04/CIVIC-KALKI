/**
 * CIVIC-KALKI — civic assistant test run (slice G5): `npm run assistant:eval`.
 *
 * Ten scripted citizen conversations through the real LangGraph engine and
 * whatever AI backend/.env switches on (Gemini, or your own model with
 * AI_PROVIDER=openai), then a results table. Run it once per AI setting to
 * compare them.
 *
 * Writes nothing to the records: every report stops at its summary card (it is
 * never sent), and an escalation question is answered "no". It reads the demo
 * citizen's own requests for the status and escalation conversations.
 *
 *   npm run assistant:eval                    (from the project root or backend/)
 *   npm run assistant:eval -- --only=3,6      (some conversations)
 *   npm run assistant:eval -- --verbose       (print every turn)
 *   npm run assistant:eval -- --pause=20      (wait 20 s between conversations,
 *                                              to stay under Gemini's free per-minute limit)
 *
 * The table is also saved to backend/eval-results/ (not committed).
 */

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const fs = require('fs');
const path = require('path');
const prisma = require('../db');
const aiClient = require('../services/aiClient');
const locator = require('../services/locator');
const { runTurn } = require('../services/agentGraph');
const { clearSession, _sessions } = require('../services/agentFormFiller');

const CITIZEN_EMAIL = process.env.EVAL_CITIZEN_EMAIL || 'citizen@example.com';
const MAX_TURNS = 14;

// What the "citizen" says when asked, matched on the question's words. A
// conversation can override any of these.
const DEFAULT_ANSWERS = [
  [/how bad|severity|how serious/i, 'Moderate'],
  [/which area|neighbourhood|neighborhood|ward/i, 'Kothrud'],
  [/where exactly|exact spot|landmark/i, 'near the bus stop'],
  [/photo|picture/i, 'no photo'],
  [/since when|when did|date/i, 'since 2 days'],
  [/who is affected|affected/i, 'my street or lane'],
  [/call you|phone|number/i, 'skip'],
  [/what exactly is happening|tell me more|more detail|describe/i, 'the problem is still there and it is getting worse'],
  [/did you mean/i, 'yes'],
  [/shall i escalate|which request should i escalate/i, 'no'],
];

/**
 * The ten conversations. `says` are the citizen's first messages; `answers`
 * add to DEFAULT_ANSWERS; `expect` is checked on the whole conversation.
 * {REF1}/{REF2} are the demo citizen's two newest open requests.
 */
const CONVERSATIONS = [
  {
    name: 'Everyday words: streetlight',
    says: ['the light outside my house is not working since 3 days'],
    expect: { summary: true, summaryHas: /light/i },
  },
  {
    name: 'Hinglish: no water',
    says: ['bhai hamare area mein 2 din se paani nahi aa raha'],
    expect: { summary: true, summaryHas: /water|paani/i },
  },
  {
    name: 'Own words for a choice',
    says: ["There's a huge pothole near the bus stop on FC Road, bikes keep falling"],
    answers: [[/how bad|severity/i, 'pretty bad honestly, a scooter fell yesterday'], [/which area|neighbourhood/i, 'Shivajinagar']],
    expect: { summary: true, summaryHas: /pothole/i },
  },
  {
    name: 'Area not on the list (OpenStreetMap)',
    says: ['garbage has not been collected in our lane for a week and it stinks'],
    answers: [[/which area|neighbourhood/i, 'its in karvenagar, pune']],
    expect: { summary: true, summaryHas: /garbage/i, whereHas: /karve/i },
  },
  {
    name: 'Topic only, then details',
    says: ['I want to lodge a complaint regarding water'],
    answers: [[/what exactly is happening|tell me more|describe/i, 'the pipe near our gate is leaking since morning and water is wasted']],
    expect: { summary: true, summaryHas: /pipe|leak/i },
  },
  {
    name: 'Multi: my requests + new report',
    says: ['what is happening with my requests and there is a broken streetlight near the bus stop'],
    expect: { firstHas: /PR-\d{5}/, summary: true, summaryHas: /streetlight|light/i },
  },
  {
    name: 'Multi: two status questions',
    says: ['status of {REF1} and {REF2}'],
    expect: { firstHas: /{REF1}[\s\S]*{REF2}/ },
  },
  {
    name: 'Multi: escalate + status (answers no)',
    says: ['escalate {REF1} and what about {REF2}?'],
    expect: { anyHas: /{REF1}/, lastHas: /{REF2}/ },
  },
  {
    name: 'Multi: status in the middle of a report',
    says: ['garbage is overflowing near the vegetable market', 'what about {REF1} and severe'],
    expect: { anyHas: /{REF1}/, summary: true, summaryHas: /garbage/i },
  },
  {
    name: 'Typo in the area (Photon / AI spelling)',
    says: ['there is a big pothole on our road'],
    answers: [[/which area|neighbourhood/i, 'bibewadi pune']],
    expect: { summary: true, whereHas: /bib|pune/i },
  },
];

// ── Running one conversation ────────────────────────────────────────────────

/**
 * What the citizen answers. Like a person: a question asked again after an
 * answer in their own words gets a tap on one of the offered buttons instead.
 */
function answerFor(reply, answers, used) {
  const text = String(reply.text || '');
  const asked = reply.options && reply.options.length ? reply.options : null;
  for (const [re, said] of [...answers, ...DEFAULT_ANSWERS]) {
    if (!re.test(text)) continue;
    const key = re.source;
    used.set(key, (used.get(key) || 0) + 1);
    if (used.get(key) === 1 || !asked) return said;
    break;
  }
  const values = (reply.options || []).map((o) => o.value).filter((v) => !String(v).startsWith('__'));
  if (values.includes('skip')) return 'skip';
  if (values.includes('no photo')) return 'no photo';
  if (values.includes('Moderate')) return 'Moderate';
  if (values.length) return values[0];
  return 'skip';
}

// AI busy, quota or failure messages, counted per conversation instead of printed.
let aiFailures = 0;
const realWarn = console.warn;
console.warn = (...args) => {
  const text = args.map(String).join(' ');
  if (/\[AI CLIENT\]|AI unavailable|AI call failed|429|503/.test(text)) { aiFailures += 1; return; }
  realWarn(...args);
};

async function runConversation(c, user, refs, verbose) {
  aiFailures = 0;
  const fill = (s) => String(s).replace(/{REF1}/g, refs[0] || 'PR-00000').replace(/{REF2}/g, refs[1] || refs[0] || 'PR-00000');
  const sessionId = `eval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const turns = [];
  const queue = c.says.map(fill);
  const answers = (c.answers || []).map(([re, s]) => [re, fill(s)]);
  let reply = null;
  let error = null;
  const used = new Map();
  try {
    for (let i = 0; i < MAX_TURNS; i += 1) {
      const said = queue.length ? queue.shift() : answerFor(reply, answers, used);
      const started = Date.now();
      reply = await runTurn(sessionId, said, user, [], null, { lang: 'en' });
      const ms = Date.now() - started;
      turns.push({ said, reply, ms });
      if (verbose) console.log(`    you: ${said}\n    bot (${ms} ms, ${reply.type}${reply.voice === 'ai' ? ', AI-worded' : ''}): ${String(reply.text || '').replace(/\s+/g, ' ').slice(0, 220)}`);
      if (reply.type === 'confirm') break; // the summary card: never sent
      if (!queue.length && !['question'].includes(reply.type)) break; // answered, nothing more to ask
    }
  } catch (err) {
    error = err.message;
  } finally {
    clearSession(sessionId);
  }

  const all = turns.map((t) => String(t.reply.text || '') + ' ' + (t.reply.lead || '')).join('\n');
  const last = turns.length ? turns[turns.length - 1].reply : {};
  const summary = last.type === 'confirm' ? last.summary || [] : null;
  const summaryText = summary ? summary.map((r) => `${r.label}: ${r.value}`).join(' | ') : '';
  const where = summary ? (summary.find((r) => /^Where/.test(r.label)) || {}).value || '' : '';
  const e = c.expect || {};
  const re = (x) => (x instanceof RegExp ? new RegExp(fill(x.source), x.flags) : null);
  const checks = [];
  if (e.summary) checks.push(['reached the summary', Boolean(summary)]);
  if (e.summaryHas) checks.push([`summary mentions ${e.summaryHas}`, re(e.summaryHas).test(summaryText)]);
  if (e.whereHas) checks.push([`place ${e.whereHas}`, re(e.whereHas).test(where)]);
  if (e.firstHas) checks.push(['first reply', turns.length > 0 && re(e.firstHas).test(String(turns[0].reply.text || '') + (turns[0].reply.lead || ''))]);
  if (e.anyHas) checks.push(['mentioned', re(e.anyHas).test(all)]);
  if (e.lastHas) checks.push(['last reply', re(e.lastHas).test(String(last.text || '') + (last.lead || ''))]);
  if (error) checks.push([`no error (${error})`, false]);

  const times = turns.map((t) => t.ms);
  return {
    aiFailures,
    name: c.name,
    pass: checks.every(([, ok]) => ok),
    // Asked the same question again after an answer in the citizen's own words.
    repeats: turns.filter((t, i) => i > 0 && t.reply.type === 'question' && turns[i - 1].reply.type === 'question' && t.reply.text === turns[i - 1].reply.text).length + turns.filter((t) => t.reply.invalid).length,
    failed: checks.filter(([, ok]) => !ok).map(([label]) => label),
    turns: turns.length,
    questions: turns.filter((t) => t.reply.type === 'question').length,
    aiWorded: turns.filter((t) => t.reply.voice === 'ai').length,
    aiTitle: Boolean(summary && summary.some((r) => /worded by AI/.test(r.label))),
    medianMs: times.length ? [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)] : 0,
    maxMs: times.length ? Math.max(...times) : 0,
    totalMs: times.reduce((a, b) => a + b, 0),
    title: summary ? (summary.find((r) => /^What/.test(r.label)) || {}).value : '',
    where,
    error,
  };
}

// ── Main ────────────────────────────────────────────────────────────────────

(async () => {
  const args = process.argv.slice(2);
  const verbose = args.includes('--verbose');
  const onlyArg = args.find((a) => a.startsWith('--only='));
  const only = onlyArg ? onlyArg.slice(7).split(',').map(Number).filter(Boolean) : null;
  const pauseArg = args.find((a) => a.startsWith('--pause='));
  const pauseMs = pauseArg ? Math.max(0, Number(pauseArg.slice(8)) || 0) * 1000 : 0;

  const dbUser = await prisma.user.findFirst({ where: { email: CITIZEN_EMAIL }, select: { user_id: true, name: true, role: true } });
  if (!dbUser) {
    console.error(`No user ${CITIZEN_EMAIL}. Run "npm run demo:reset" (or set EVAL_CITIZEN_EMAIL) and try again.`);
    process.exit(1);
  }
  const user = { user_id: dbUser.user_id, role: dbUser.role || 'citizen', name: dbUser.name };
  const open = await prisma.entity.findMany({
    where: { owner_user_id: user.user_id, status: { notIn: ['deleted', 'draft'] } },
    orderBy: { entity_id: 'desc' }, take: 2, select: { entity_id: true },
  });
  const refs = open.map((e) => `PR-${String(e.entity_id).padStart(5, '0')}`);

  const provider = aiClient.getProvider();
  const ai = aiClient.isConfigured() ? `${provider === 'openai' ? 'own model' : 'Gemini'} (${aiClient.getModelName()})` : 'none (rules only)';
  console.log('CIVIC-KALKI — civic assistant test run');
  console.log(`AI: ${ai} · Location lookup: ${locator.isEnabled() ? 'OpenStreetMap' : 'off'} · Citizen: ${CITIZEN_EMAIL} · Their requests used: ${refs.join(', ') || 'none'}`);
  console.log('Nothing is sent: reports stop at the summary card, escalations are answered "no".\n');

  const results = [];
  for (const [i, c] of CONVERSATIONS.entries()) {
    if (only && !only.includes(i + 1)) continue;
    if (results.length && pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
    process.stdout.write(`${String(i + 1).padStart(2)}. ${c.name} … `);
    const r = await runConversation(c, user, refs, verbose);
    results.push({ n: i + 1, ...r });
    console.log(`${r.pass ? 'PASS' : 'FAIL'} (${r.turns} turns, ${(r.totalMs / 1000).toFixed(1)} s${r.aiFailures ? `, ${r.aiFailures} AI failure(s)` : ''})${r.failed.length ? ` — missed: ${r.failed.join('; ')}` : ''}`);
  }

  const passed = results.filter((r) => r.pass).length;
  const allTimes = results.map((r) => r.medianMs).sort((a, b) => a - b);
  const lines = [
    `# Civic assistant test run — ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
    '',
    `AI: ${ai} · Location lookup: ${locator.isEnabled() ? 'OpenStreetMap' : 'off'} · Engine: LangGraph`,
    '',
    `**${passed} of ${results.length} passed.** Median reply time across conversations: ${allTimes.length ? allTimes[Math.floor(allTimes.length / 2)] : 0} ms. AI failures (busy, quota, timeout): ${results.reduce((a, r) => a + r.aiFailures, 0)}${results.some((r) => r.aiFailures) ? ' — where there were failures, those replies came from the rules, so rerun later to see the AI\'s full effect.' : '.'}`,
    '',
    '| # | Conversation | Result | Turns | Questions | Not understood | AI failures | AI-worded replies | AI title | Median reply | Slowest reply | Title | Where |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|',
    ...results.map((r) => `| ${r.n} | ${r.name} | ${r.pass ? 'PASS' : `FAIL: ${r.failed.join('; ')}`} | ${r.turns} | ${r.questions} | ${r.repeats} | ${r.aiFailures} | ${r.aiWorded} | ${r.aiTitle ? 'yes' : 'no'} | ${r.medianMs} ms | ${r.maxMs} ms | ${(r.title || '').replace(/\|/g, '/')} | ${(r.where || '').replace(/\|/g, '/')} |`),
    '',
  ];
  const report = lines.join('\n');
  console.log(`\n${report}`);

  const dir = path.join(__dirname, '..', 'eval-results');
  fs.mkdirSync(dir, { recursive: true });
  const tag = aiClient.isConfigured() ? (provider === 'openai' ? 'own-model' : 'gemini') : 'rules-only';
  const file = path.join(dir, `assistant-eval-${tag}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.md`);
  fs.writeFileSync(file, report);
  console.log(`Saved: ${file}`);
  await prisma.$disconnect();
  // Background AI work (titles) may still be in flight; it does not matter now.
  process.exit(passed === results.length ? 0 : 1);
})().catch(async (err) => {
  console.error(`Test run failed: ${err.message}`);
  await prisma.$disconnect();
  process.exitCode = 1;
});
