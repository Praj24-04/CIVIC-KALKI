/**
 * CIVIC-KALKI — AI spelling suggestion for a place name (location slice).
 *
 * "bibewadi pune" → "Bibwewadi, Pune". Only a suggestion: services/locator.js
 * uses it only if OpenStreetMap then finds that place and its name still looks
 * like what the citizen typed, and the assistant asks "Did you mean …?"
 * (labelled as an AI spelling) before using it. Fail-closed: no AI, a timeout
 * or an unsure answer gives null.
 *
 * Off with AI_PLACE_SPELLING=off.
 */

const aiClient = require('./aiClient');
const { askJson } = require('./agentIntentRouter');

async function suggestSpelling(text) {
  if (String(process.env.AI_PLACE_SPELLING || '').trim().toLowerCase() === 'off') return null;
  if (!aiClient.isConfigured()) return null;
  const typed = String(text || '').replace(/\[(?:User )?location:[^\]]*\]/gi, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (typed.length < 3) return null;
  const prompt = `A resident of India typed where a civic problem is. It may be misspelled, or written the way people say it.

TYPED: "${typed}"

If you are sure which real place in India they mean, give its usual English spelling as "neighbourhood, city" (or "city, state" if they named only a city).
If you are not sure, or it is not a place, give null. Never swap in a different, better-known place.

Return ONLY JSON: {"place": "<spelling>" or null}`;
  const { data } = await askJson(prompt, (d) => d && (d.place === null || typeof d.place === 'string'));
  const place = data && typeof data.place === 'string' ? data.place.replace(/\s+/g, ' ').trim() : '';
  if (!place || place.length > 120) return null;
  return place;
}

module.exports = { suggestSpelling };
