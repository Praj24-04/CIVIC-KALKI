/**
 * CIVIC-KALKI — several jobs in one message (civic assistant slice G4).
 *
 *   "what's the status of PR-00012 and there is a broken streetlight on MG Road"
 *     → [check_status "what's the status of PR-00012", file_request "there is a broken streetlight on MG Road"]
 *
 * Rules only, no AI. A message is cut at "and", "also", "then", ";" or a
 * sentence end, and each piece is classified the way the graph's `understand`
 * step classifies a whole message (escalate / status / anything else). Pieces
 * are kept apart only where the jobs differ: neighbouring "anything else"
 * pieces are joined back, so "garbage and a bad smell near the market" stays
 * one report. A piece that does not read like a report of its own ("and when
 * will it be fixed?") stays with the job before it.
 *
 * Order: status checks and escalations in the order written, then the report,
 * which carries on over the following messages. One job: the whole message,
 * exactly as before.
 */

const understanding = require('./agentIntentRouter');
const status = require('./agentStatus');
const escalation = require('./agentEscalate');

const CUT = /(\s*[.;!?]+\s+(?:and also\s+|and then\s+|also\s+|then\s+|plus\s+|and\s+)?|\s+(?:and also|and then|also|then|plus)\s+|,?\s+and\s+)/i;
const QUESTION = /^(when|why|how|what|who|is|are|will|can|could|would|did|does|has|have)\b/i;
const FILLER = /^(please|pls|thanks|thank you|ok|okay|hi|hello)$/i;

function kindOf(piece, { midReport, canEscalate }) {
  if (canEscalate && escalation.isEscalateRequest(piece, { midReport })) return 'escalate';
  if (status.isStatusQuestion(piece, { midReport })) return 'check_status';
  return 'other';
}

/** Reads like a report of its own: not a question, and says something. */
function readsLikeReport(piece) {
  const t = piece.trim();
  if (!t || FILLER.test(understanding.normalize(t))) return false;
  if (/\?\s*$/.test(t) || QUESTION.test(t)) return false;
  return understanding.tokens(t).length >= 2 || t.split(/\s+/).length >= 4;
}

/**
 * The jobs in a message, in the order to run them.
 * @returns {Array<{ job: 'check_status'|'escalate'|'file_request', text: string }>}
 */
function splitJobs(message, { midReport = false, canEscalate = true } = {}) {
  const whole = String(message || '');
  const text = whole.replace(/\[(?:User )?location:[^\]]*\]/gi, ' ').replace(/\s+/g, ' ').trim();
  const single = (job) => [{ job, text: whole }];

  // Pieces with the words that joined them, so joined-back pieces read as written.
  const parts = text.split(CUT);
  const pieces = [];
  for (let i = 0; i < parts.length; i += 2) {
    const piece = (parts[i] || '').trim();
    if (piece) pieces.push({ text: piece, joiner: i > 0 ? parts[i - 1] : '', kind: kindOf(piece, { midReport, canEscalate }) });
  }
  if (!pieces.length) return single('file_request');

  // Neighbouring "anything else" pieces are one report.
  const merged = [];
  for (const p of pieces) {
    const last = merged[merged.length - 1];
    if (last && last.kind === 'other' && p.kind === 'other') last.text = `${last.text}${p.joiner}${p.text}`;
    else merged.push({ ...p });
  }
  // A piece that is not a report of its own belongs to the job before it, except
  // in the middle of a report: there it answers the report's question ("severe").
  const jobs = [];
  for (const p of merged) {
    const last = jobs[jobs.length - 1];
    const ownJob = midReport ? !FILLER.test(understanding.normalize(p.text)) : readsLikeReport(p.text);
    if (p.kind === 'other' && last && !ownJob) { last.text = `${last.text}${p.joiner}${p.text}`; continue; }
    if (p.kind === 'other' && !readsLikeReport(p.text) && FILLER.test(understanding.normalize(p.text))) continue;
    jobs.push({ job: p.kind === 'other' ? 'file_request' : p.kind, text: p.text });
  }

  const side = jobs.filter((j) => j.job !== 'file_request');
  const reports = jobs.filter((j) => j.job === 'file_request');
  if (!side.length) return single('file_request');
  if (side.length === 1 && !reports.length) return single(side[0].job);
  // Status and escalation first, as written; then one report.
  const ordered = [...side];
  if (reports.length) ordered.push({ job: 'file_request', text: reports.map((r) => r.text).join('. ') });
  return ordered;
}

module.exports = { splitJobs, readsLikeReport };
