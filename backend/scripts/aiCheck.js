/**
 * CIVIC-KALKI — AI check (`npm run ai:check`).
 *
 * Answers the three questions that decide whether the AI features will work:
 *   1. Is a key configured?
 *   2. Which models can that key use, and is the configured one among them?
 *   3. Does one real generation through the app's own AI client succeed?
 *
 * The key is never printed, in full or in part. It is sent only in a request
 * header, and any error text is scrubbed of it before being shown.
 *
 * Exit code 0 = ready; 1 = not ready (the last line says why).
 */

require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const aiClient = require('../services/aiClient');

const API = 'https://generativelanguage.googleapis.com/v1beta/models';
const key = (process.env.GEMINI_API_KEY || '').trim();

/** Remove the key from any text before it is printed. */
function scrub(text) {
  let out = String(text ?? '');
  if (key) out = out.split(key).join('[key hidden]');
  return out.replace(/([?&]key=)[^&\s"']+/gi, '$1[key hidden]');
}

function fail(message) {
  console.log(`\nNOT READY: ${scrub(message)}`);
  process.exit(1);
}

async function listModels() {
  const models = [];
  let pageToken = '';
  for (let page = 0; page < 10; page += 1) {
    const url = `${API}?pageSize=200${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), aiClient.getTimeoutMs());
    let res;
    try {
      // The key travels in a header, never in the URL.
      res = await fetch(url, { headers: { 'x-goog-api-key': key }, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const reason = body?.error?.message || `HTTP ${res.status}`;
      const err = new Error(reason);
      err.status = res.status;
      throw err;
    }
    models.push(...(body.models || []));
    pageToken = body.nextPageToken || '';
    if (!pageToken) break;
  }
  return models;
}

/** AI_PROVIDER=openai: check our own OpenAI-compatible server (Modal or local). */
async function checkOpenAi() {
  const ownKey = (process.env.AI_API_KEY || '').trim();
  const hide = (t) => (ownKey ? scrub(t).split(ownKey).join('[key hidden]') : scrub(t));
  const configured = aiClient.getModelName();
  const base = aiClient.getBaseUrl();
  console.log('CIVIC-KALKI — AI check (own model server)');
  console.log(`Server           : ${base ? new URL(base).host : 'not set'}`);
  console.log(`Configured model : ${configured}`);
  console.log(`API key          : ${ownKey ? 'set (not shown)' : 'not set (fine for Ollama on this machine)'}`);
  console.log(`Call timeout     : ${aiClient.getTimeoutMs()} ms (a cold server may need a few tries)`);
  if (!base) {
    console.log(`\nNOT READY: set AI_BASE_URL in backend/.env (https, or http only for localhost), ending in /v1.`);
    process.exit(1);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), aiClient.getTimeoutMs());
  try {
    const res = await fetch(`${base}/models`, {
      headers: ownKey ? { authorization: `Bearer ${ownKey}` } : {},
      signal: controller.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`HTTP ${res.status}${res.status === 401 ? ' (AI_API_KEY is wrong or missing)' : ''}`);
    const names = (body.data || []).map((m) => m.id).sort();
    console.log(`\nModels on the server (${names.length}):`);
    for (const n of names) console.log(`  ${n === configured ? '*' : ' '} ${n}`);
    if (!names.includes(configured)) {
      console.log(`\nNOT READY: set AI_MODEL to one of the models above.`);
      process.exit(1);
    }
  } catch (err) {
    const why = err.name === 'AbortError' ? 'it did not answer in time (a cold Modal server can take minutes; try again)' : hide(err.message);
    console.log(`\nNOT READY: could not list models: ${why}`);
    process.exit(1);
  } finally {
    clearTimeout(timer);
  }

  try {
    const started = Date.now();
    const result = await aiClient.getModel().generateContent('Reply with the single word: ready');
    const text = String(result?.response?.text?.() ?? '').trim();
    console.log(`\nTest generation  : answered in ${Date.now() - started} ms`);
    console.log(`Model said       : ${hide(text).slice(0, 120) || '(empty answer)'}`);
    if (!text) throw new Error('The model answered with no text.');
  } catch (err) {
    console.log(`\nNOT READY: the test generation failed: ${hide(err.message)}`);
    process.exit(1);
  }
  console.log('\nREADY: the server answers and the configured model works.');
  process.exit(0);
}

(async () => {
  if (aiClient.getProvider() === 'openai') return checkOpenAi();
  const configured = aiClient.getModelName();
  console.log('CIVIC-KALKI — AI check');
  console.log(`Configured model : ${configured}${process.env.GEMINI_MODEL ? ' (from GEMINI_MODEL)' : ' (default; set GEMINI_MODEL in backend/.env to change)'}`);
  console.log(`Call timeout     : ${aiClient.getTimeoutMs()} ms`);

  // 1. Key
  if (!key) {
    console.log('API key          : not set');
    fail('GEMINI_API_KEY is empty. Put the key in backend/.env and run this again. Without it the app shows its labeled non-AI fallbacks.');
  }
  console.log('API key          : set (not shown)');

  // 2. Models
  let usable = [];
  try {
    const models = await listModels();
    usable = models
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .sort();
  } catch (err) {
    if (err.name === 'AbortError') fail('Google did not answer in time. Check the network.');
    if (err.status === 400 || err.status === 401 || err.status === 403) fail(`Google rejected the key (${err.message}).`);
    fail(`Could not list models: ${err.message}`);
  }
  console.log(`\nModels this key can use for text generation (${usable.length}):`);
  for (const name of usable) console.log(`  ${name === configured ? '*' : ' '} ${name}`);
  const available = usable.includes(configured);
  console.log(available
    ? `\nThe configured model "${configured}" is available (marked *).`
    : `\nThe configured model "${configured}" is NOT in this list.`);

  // 3. One real generation, through the same client the app uses
  if (!available) {
    const suggestion = usable.find((n) => /flash/i.test(n) && !/preview|exp|tts|image|audio|live/i.test(n)) || usable[0];
    fail(`Set GEMINI_MODEL in backend/.env to a model from the list${suggestion ? `, for example GEMINI_MODEL=${suggestion}` : ''}, then run this again.`);
  }
  try {
    const started = Date.now();
    const result = await aiClient.getModel().generateContent('Reply with the single word: ready');
    const text = String(result?.response?.text?.() ?? '').trim();
    console.log(`\nTest generation  : answered in ${Date.now() - started} ms`);
    console.log(`Model said       : ${scrub(text).slice(0, 120) || '(empty answer)'}`);
    if (!text) fail('The model answered with no text.');
  } catch (err) {
    fail(`The test generation failed: ${err.message}`);
  }

  console.log('\nREADY: the key works and the configured model answers.');
  process.exit(0);
})().catch((err) => fail(err && err.message ? err.message : String(err)));
