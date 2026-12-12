/**
 * CIVIC-KALKI — escalate a request from the civic assistant (slice G3).
 *
 * Nothing about "escalation" is written into code. A citizen may take, on their
 * own record, whatever move the module's workflow (WorkflowMaster) gives the
 * role "citizen" from the record's current status, other than withdrawing it.
 * For the Grievance module that is `submitted → escalated` (added by
 * `npm run assistant:upgrade`), and the director or admin decides from there.
 * A module with no such row cannot be escalated, and the assistant says so.
 *
 * A move is offered only after the record has waited in its status for the
 * module's `escalate_after_days` (assistant settings, default 3), so a request
 * is not escalated minutes after it was sent.
 *
 * Checked again just before the move, and the move itself goes through
 * workflowEngine.executeWorkflowTransition: permission, ownership, audit row,
 * approval history and notifications, like any other workflow step.
 */

const prisma = require('../db');
const { getWorkflowMasterRules, validateWorkflowTransition } = require('./workflowEngine');
const { readAsks, escalateAfterDays: daysFromSettings } = require('./assistantSettings');
const understanding = require('./agentIntentRouter');
const engine = require('./agentFormFiller');

const DAY_MS = 24 * 60 * 60 * 1000;
const NOT_FOLLOW_UPS = new Set(['deleted', 'draft']);
// Past approval the request is decided; what follows (work, fix, the citizen's
// own confirm or reopen) happens on the request page, not by escalation.
const { isAfterApproval } = require('./publicStages');
const isDecided = (entity) => String(entity.status || '').toLowerCase() === 'rejected' || isAfterApproval(entity);

const ESCALATE = /\b(escalat\w*|higher (authority|official|officer|up|level)|senior (official|officer)|take it (up|higher)|report (it )?to (the )?(director|commissioner|senior))\b/;
const CHASE = /\b(no (one|body) (came|has come|did anything|responded)|nothing (has )?happened|still not (fixed|done|resolved|repaired)|not (been )?(fixed|resolved) yet|no action|no response|follow ?up)\b/;

/**
 * Does the message ask to escalate? In the middle of a report only the word
 * itself counts ("escalate PR-00032"), so a description like "no action for a
 * week" stays part of the report.
 */
function isEscalateRequest(message, { midReport = false } = {}) {
  const n = understanding.normalize(String(message || '').replace(/\[(?:User )?location:[^\]]*\]/gi, ''));
  if (!n) return false;
  if (ESCALATE.test(n)) return true;
  return !midReport && CHASE.test(n);
}

/** Days the record has waited in its current status (from the workflow history). */
async function waitingDays(entity) {
  const last = await prisma.approvalHistory.findFirst({
    where: { entity_id: entity.entity_id, to_status: entity.status },
    orderBy: [{ created_date: 'desc' }, { approval_history_id: 'desc' }],
    select: { created_date: true },
  });
  if (!last) return null;
  return Math.floor((Date.now() - new Date(last.created_date).getTime()) / DAY_MS);
}

/** The module's waiting time before a follow-up move is offered. */
async function escalateAfterDays(entityTypeId) {
  return daysFromSettings(await readAsks(prisma, entityTypeId));
}

/** The moves the workflow gives this person on this record now: ['escalated', …] */
async function followUpMoves(entity, user) {
  const status = String(entity.status || '').toLowerCase();
  const role = String(user.role || '').toLowerCase();
  const rules = await getWorkflowMasterRules(entity.entity_type_id);
  const candidates = [...new Set(rules
    .filter((r) => String(r.trigger || '').trim().toLowerCase() === status)
    .filter((r) => String(r.stage || '').split(',').map((s) => s.trim().toLowerCase()).includes(role))
    .map((r) => String(r.action || '').trim().toLowerCase())
    .filter((a) => a && !NOT_FOLLOW_UPS.has(a) && a !== status))];
  const allowed = [];
  for (const action of candidates) {
    const v = await validateWorkflowTransition({
      entity, targetStatus: action, actorRole: user.role, actorUserId: user.user_id, actorAssignedArea: user.assignedArea || null,
    });
    if (v.allowed) allowed.push(action);
  }
  return allowed;
}

/** Who acts on a record once it reaches `status`, in plain words. */
async function whoNext(entityTypeId, status) {
  const rules = await getWorkflowMasterRules(entityTypeId);
  const stages = new Set(rules
    .filter((r) => String(r.trigger || '').trim().toLowerCase() === status)
    .flatMap((r) => String(r.stage || '').split(',').map((s) => s.trim().toLowerCase())));
  if (stages.has('director')) return 'the director';
  if (stages.has('admin')) return 'an administrator';
  if (stages.has('coordinator_area') || stages.has('coordinator_general')) return 'a coordinator';
  return 'the team';
}

/** "escalated" → "escalate"; anything else is named by the status it leads to. */
function moveWords(action) {
  return action === 'escalated' ? 'escalate' : `move to "${engine.plainStatus(action)}"`;
}

/**
 * Can this person take a follow-up move on this record now?
 * @returns {Promise<{ ok: true, entity, action, days, next, ref } | { ok: false, why: string }>}
 */
async function check(user, entityId) {
  const ref = engine.reference(entityId);
  const entity = await prisma.entity.findUnique({
    where: { entity_id: entityId },
    select: { entity_id: true, entity_type_id: true, name: true, status: true, area: true, owner_user_id: true },
  });
  // Only the person who sent it; a reference number reveals nothing to anyone else.
  if (!entity || entity.status === 'deleted' || entity.owner_user_id !== user.user_id) {
    return { ok: false, why: `I could not find **${ref}** among your requests. Say "my requests" to see them.` };
  }
  const status = String(entity.status || '').toLowerCase();
  if (isDecided(entity)) {
    return { ok: false, why: `**${ref}** ${entity.name} is already decided (${engine.plainStatus(status)}), so it cannot be escalated.` };
  }
  const moves = await followUpMoves(entity, user);
  if (!moves.length) {
    return { ok: false, why: `**${ref}** ${entity.name} is ${engine.plainStatus(status)}. This kind of request cannot be escalated from here at this stage.` };
  }
  const days = await waitingDays(entity);
  const minDays = await escalateAfterDays(entity.entity_type_id);
  if (days !== null && days < minDays) {
    const left = minDays - days;
    return {
      ok: false,
      why: `**${ref}** ${entity.name} has been ${engine.plainStatus(status)} for ${days === 0 ? 'less than a day' : `${days} day${days === 1 ? '' : 's'}`}. It can be escalated after ${minDays} day${minDays === 1 ? '' : 's'}, so in ${left} more day${left === 1 ? '' : 's'}.`,
    };
  }
  const action = moves[0];
  return { ok: true, entity, action, days, next: await whoNext(entity.entity_type_id, action), ref };
}

/** The person's requests that could take a follow-up move now (newest first, at most 5). */
async function candidates(user) {
  const mine = await prisma.entity.findMany({
    where: { owner_user_id: user.user_id, status: { notIn: ['deleted', 'draft', 'approved', 'rejected'] } },
    orderBy: { entity_id: 'desc' },
    take: 20,
    select: { entity_id: true, entity_type_id: true, status: true },
  }).then((rows) => rows.filter((r) => !isDecided(r)));
  const out = [];
  for (const e of mine) {
    const c = await check(user, e.entity_id);
    if (c.ok) out.push(c);
    if (out.length >= 5) break;
  }
  return out;
}

module.exports = { isEscalateRequest, check, candidates, moveWords, followUpMoves, waitingDays };
