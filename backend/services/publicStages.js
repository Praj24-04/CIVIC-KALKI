/**
 * CIVIC-KALKI — which statuses come at or after approval, per module.
 *
 * Approval is where a record becomes public and its own data is locked. Some
 * modules go on after approval (Grievance: work started → resolved → closed, or
 * reopened). Those later steps are public and locked too, but only in the module
 * whose workflow leads there from "approved": status names are shared between
 * modules, and another module may use the same name before approval
 * (Donation Transaction ends at "closed" and is never approved, so it stays private).
 *
 * The answer comes from WorkflowMaster, not from a list of names: starting at
 * "approved", follow the module's rows (trigger → action). "rejected", "deleted"
 * and "draft" are never counted.
 *
 * The checks that use this run synchronously in many places (location
 * visibility, who may read a record), so the answer is kept in memory and
 * reloaded before every API request (index.js), one small query. If it has not
 * been loaded, only "approved" counts, which is the rule from before: fail-closed.
 */

const prisma = require('../db');

const APPROVED = 'approved';
const NEVER_PUBLIC = new Set(['rejected', 'deleted', 'draft']);
const APPROVED_ONLY = Object.freeze(new Set([APPROVED]));

/** @type {Map<number, Set<string>>} entity_type_id → statuses at or after approval */
let byType = new Map();
let loading = null;

const norm = (s) => String(s || '').trim().toLowerCase();

/** Pure: WorkflowMaster rows → Map of entity_type_id → statuses reachable from "approved". */
function compute(rows) {
  const edges = new Map(); // typeId → Map(trigger → Set(action))
  for (const r of rows) {
    const typeId = Number(r.entity_type_id);
    if (!edges.has(typeId)) edges.set(typeId, new Map());
    const from = norm(r.trigger);
    if (!edges.get(typeId).has(from)) edges.get(typeId).set(from, new Set());
    edges.get(typeId).get(from).add(norm(r.action));
  }
  const result = new Map();
  for (const [typeId, graph] of edges) {
    if (!graph.has(APPROVED)) continue;
    const seen = new Set([APPROVED]);
    const queue = [APPROVED];
    while (queue.length) {
      for (const next of graph.get(queue.shift()) || []) {
        if (!next || NEVER_PUBLIC.has(next) || seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }
    if (seen.size > 1) result.set(typeId, seen);
  }
  return result;
}

/** Reload from WorkflowMaster. Concurrent calls share one query. */
function refresh(client = prisma) {
  if (!loading) {
    loading = client.workflowMaster
      .findMany({ select: { entity_type_id: true, trigger: true, action: true } })
      .then((rows) => { byType = compute(rows); })
      .finally(() => { loading = null; });
  }
  return loading;
}

/** Statuses at or after approval for a module ("approved" alone if it has no later steps). */
function afterApprovalStatuses(entityTypeId) {
  return byType.get(Number(entityTypeId)) || APPROVED_ONLY;
}

/** Is this record approved, or at a step that follows approval in its own module? */
function isAfterApproval(entity) {
  if (!entity) return false;
  return afterApprovalStatuses(entity.entity_type_id).has(norm(entity.status));
}

/** Prisma `where` fragment: records at or after approval, in any module. */
function afterApprovalWhere() {
  const eq = (s) => ({ status: { equals: s, mode: 'insensitive' } });
  const later = [...byType].map(([typeId, statuses]) => ({
    entity_type_id: typeId,
    OR: [...statuses].filter((s) => s !== APPROVED).map(eq),
  }));
  return { OR: [eq(APPROVED), ...later] };
}

module.exports = { compute, refresh, afterApprovalStatuses, isAfterApproval, afterApprovalWhere };
