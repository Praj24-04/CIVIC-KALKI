/**
 * CIVIC-KALKI — step fields: form fields filled in at a workflow step.
 *
 * Most fields are filled in by the person who files a record. A step field is
 * filled in later, by whoever takes the workflow move into a given status: for
 * a grievance, the photo of the finished work, taken when it is marked fixed.
 * It is configuration on the field, nothing per module in code:
 *
 *   ParameterMaster.options.step = {
 *     status:   'resolved',                        // the move it belongs to
 *     required: true,                              // the move is refused without it
 *     accept:   ['image/jpeg', 'image/png', ...],  // allowed file types
 *   }
 *
 * Step fields are left out of the filing form, the assistant's questions and
 * the case-panel checklist (isStepField). Only file fields are supported.
 */

const prisma = require('../db');

const lower = (s) => String(s || '').trim().toLowerCase();
const MAX_FILES = 5;

/** The field's step settings, or null when it is an ordinary field. */
function stepOf(param) {
  const step = param && param.options && typeof param.options === 'object' && !Array.isArray(param.options)
    ? param.options.step
    : null;
  if (!step || typeof step !== 'object' || !lower(step.status)) return null;
  return {
    status: lower(step.status),
    required: Boolean(step.required),
    accept: Array.isArray(step.accept) ? step.accept.map(lower).filter(Boolean) : [],
  };
}

function isStepField(param) {
  return stepOf(param) !== null;
}

const isFileField = (p) => ['file', 'image', 'upload', 'attachment'].includes(lower(p.field_type || p.control_type));

/** The module's active form (latest active, else latest), as the case panel picks it. */
async function activeFormParameters(entityTypeId, client = prisma) {
  const forms = await client.formMaster.findMany({
    where: { entity_type_id: Number(entityTypeId) },
    orderBy: { form_id: 'desc' },
    include: { sections: { include: { subsections: { include: { parameters: { orderBy: { display_order: 'asc' } } } } } } },
  });
  const form = forms.find((f) => lower(f.status) === 'active') || forms[0];
  if (!form) return [];
  return form.sections.flatMap((s) => s.subsections.flatMap((ss) => ss.parameters));
}

/** The file step fields that belong to the move into `status`, with their settings. */
async function stepFieldsFor(entityTypeId, status, client = prisma) {
  const params = await activeFormParameters(entityTypeId, client);
  return params
    .filter((p) => isFileField(p) && stepOf(p) && stepOf(p).status === lower(status))
    .map((p) => ({ parameter_id: p.parameter_id, field_key: p.field_key, label: p.label, ...stepOf(p) }));
}

function httpError(message, statusCode = 400) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

/**
 * Check the files sent with a move against the move's step fields. Throws 400
 * when a required photo is missing, a file type is not accepted, or the move
 * takes no files. Returns the field the files belong to (or null with no files).
 * All files go to the move's first step field.
 */
function checkStepFiles(fields, files) {
  const sent = Array.isArray(files) ? files : [];
  if (!fields.length) {
    if (sent.length) throw httpError('This step does not take files.');
    return null;
  }
  const field = fields[0];
  if (field.required && !sent.length) {
    throw httpError(`"${field.label}" is required for this step: add at least one photo of the finished work.`);
  }
  if (sent.length > MAX_FILES) throw httpError(`At most ${MAX_FILES} files can be added to one step.`);
  if (field.accept.length) {
    const wrong = sent.find((f) => !field.accept.includes(lower(f.mimetype)));
    if (wrong) throw httpError(`"${wrong.originalname}" is not accepted for "${field.label}". Use a photo (${field.accept.map((t) => t.replace('image/', '').toUpperCase()).join(', ')}).`);
  }
  return sent.length ? field : null;
}

module.exports = { stepOf, isStepField, stepFieldsFor, checkStepFiles, MAX_FILES };
