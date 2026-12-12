/**
 * CIVIC-KALKI — workflow moves that must carry a written note, so the citizen
 * and the audit log learn why: why it was rejected, what was done to fix it,
 * what is still wrong. Enforced by workflowEngine.executeWorkflowTransition.
 *
 * Which statuses count as "approved or after it" is NOT a list of names: it
 * comes from each module's workflow (services/publicStages.js).
 */

const NOTE_REQUIRED_STATUSES = Object.freeze(['rejected', 'resolved', 'reopened']);

module.exports = { NOTE_REQUIRED_STATUSES };
