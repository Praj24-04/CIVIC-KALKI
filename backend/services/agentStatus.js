/**
 * CIVIC-KALKI — "where is my request?" for the civic assistant (slice G2).
 *
 * Read only, rules only, no AI. Two questions:
 *   - "what is happening with my requests"  → the person's latest five
 *   - "what about PR-00032?"                → that one record and its last step
 *
 * One record is shown to its owner, or to staff whose area rules
 * (workflowEngine.areaScopeError) allow it. Anyone else is told it was not
 * found among their requests, so a reference number reveals nothing.
 */

const prisma = require('../db');
const { areaScopeError } = require('./workflowEngine');
const understanding = require('./agentIntentRouter');
const engine = require('./agentFormFiller');

const STAFF = new Set(['coordinator_area', 'coordinator_general', 'director', 'admin']);
const REFERENCE = /\bpr[\s-]?0*(\d{1,9})\b/i;

/** The record number in "PR-00032", "pr 32", "PR32"; null when there is none. */
function referenceIn(message) {
  const m = String(message || '').match(REFERENCE);
  return m ? Number(m[1]) : null;
}

/**
 * True when the message asks about status or names a record by reference.
 * In the middle of a report only plain status words count ("status", "track",
 * "my requests"), so a correction like "update it to Aundh" stays with the report.
 */
function isStatusQuestion(message, { midReport = false } = {}) {
  const text = String(message || '').replace(/\[(?:User )?location:[^\]]*\]/gi, '');
  if (referenceIn(text) !== null) return true;
  if (understanding.isPlainStatus(text)) return true;
  return !midReport && understanding.ruleIntent(text) === 'status';
}

function canSee(entity, user) {
  if (entity.owner_user_id === user.user_id) return true;
  const role = String(user.role || '').toLowerCase();
  return STAFF.has(role) && !areaScopeError(entity, role, user.assignedArea);
}

const dateOf = (d) => new Date(d).toISOString().slice(0, 10);

/** One record: its status and last workflow step. */
async function recordStatus(user, entityId) {
  const ref = engine.reference(entityId);
  const entity = await prisma.entity.findUnique({
    where: { entity_id: entityId },
    select: { entity_id: true, name: true, status: true, area: true, owner_user_id: true },
  });
  if (!entity || entity.status === 'deleted' || !canSee(entity, user)) {
    return { type: 'status', text: `I could not find **${ref}** among your requests. Check the number, or say "my requests" to see your latest ones.` };
  }
  const last = await prisma.approvalHistory.findFirst({
    where: { entity_id: entityId },
    orderBy: [{ created_date: 'desc' }, { approval_history_id: 'desc' }],
    select: { to_status: true, reason: true, created_date: true },
  });
  let text = `**${ref}** ${entity.name}: ${engine.plainStatus(entity.status)}.`;
  if (last) text += ` Last step: ${engine.plainStatus(last.to_status)} on ${dateOf(last.created_date)}.`;
  if (String(entity.status).toLowerCase() === 'rejected' && last && last.reason) text += ` Reason given: ${last.reason}`;
  return { type: 'status', text, entity_id: entity.entity_id, reference: ref };
}

/** The status answer for this message: one record or the latest five. */
async function statusAnswer(user, message) {
  const id = referenceIn(message);
  return id !== null ? recordStatus(user, id) : engine.statusReply(user);
}

module.exports = { isStatusQuestion, referenceIn, statusAnswer, recordStatus };
