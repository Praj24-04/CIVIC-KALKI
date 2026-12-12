/**
 * CIVIC-KALKI — email for workflow steps.
 *
 * When a record moves (from → to), the people the bell tells are emailed too:
 * the same rule (notificationFeed.stepRecipients): the step's NotificationRule
 * roles, or the record's owner plus the role that acts next, area-scoped; never
 * the person who acted.
 *
 * Content: the step's EmailTemplate when a NotificationRule names one (subject
 * and body with {{placeholders}}), otherwise a built-in plain-language message.
 *
 * Called after the step has committed (workflowEngine.executeWorkflowTransition)
 * and never awaited there: a mail problem is logged and changes nothing.
 * `settled()` lets tests wait for the emails of the steps they took.
 */

const prisma = require('../db');
const { sendMail } = require('./mailer');
const { stepRecipients, roleReaches, OWNER_ROLES } = require('./notificationFeed');

const norm = (s) => String(s || '').trim().toLowerCase();
const pending = new Set();

function appUrl() {
  return String(process.env.FRONTEND_URL || process.env.FRONTEND_ORIGIN || 'http://localhost:5173').split(',')[0].trim().replace(/\/+$/, '');
}

// Plain words for a status, and the PR-00012 reference, as the assistant says them.
// Required lazily: the assistant engine itself requires the workflow engine.
function words() {
  const engine = require('./agentFormFiller');
  return { plainStatus: engine.plainStatus, reference: engine.reference };
}

const escapeHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** {{key}} placeholders from `values`; unknown keys become empty. */
function fill(template, values) {
  return String(template || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (values[k] === undefined || values[k] === null ? '' : String(values[k])));
}

function html(paragraphs, link) {
  return `<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.5;color:#0f172a;max-width:560px">
${paragraphs.filter(Boolean).map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('\n')}
<p><a href="${escapeHtml(link)}" style="display:inline-block;background:#0f4c5c;color:#fff;padding:10px 18px;border-radius:999px;text-decoration:none;font-weight:600">Open the request</a></p>
<p style="color:#64748b;font-size:12px">CIVIC-KALKI · you receive this because the request is yours or waiting for you.</p>
</div>`;
}

/** The built-in message for the record's owner. */
function ownerMessage(v) {
  const lines = [`Hello ${v.recipient_name},`];
  if (v.to_status === 'resolved') {
    lines.push(`The team has marked your request "${v.record}" (${v.reference}) as fixed.`);
    if (v.note) lines.push(`What was done: ${v.note}`);
    lines.push('Please open it, look at the photo, and tell us whether it is really fixed. If it is not, you can reopen it.');
  } else if (v.to_status === 'rejected') {
    lines.push(`Your request "${v.record}" (${v.reference}) was not accepted.`);
    if (v.note) lines.push(`Reason: ${v.note}`);
  } else {
    lines.push(`Your request "${v.record}" (${v.reference}) is now ${v.status_words}.`);
    if (v.note) lines.push(`Note from ${v.actor || 'the team'}: ${v.note}`);
  }
  return { subject: `${v.reference} ${v.record}: ${v.status_words}`, lines };
}

/** The built-in message for staff whose turn it now is. */
function queueMessage(v) {
  const lines = [
    `Hello ${v.recipient_name},`,
    `"${v.record}" (${v.reference}${v.area ? `, ${v.area}` : ''}) is now ${v.status_words} and waiting for you.`,
  ];
  if (v.note) lines.push(`Note: ${v.note}`);
  return { subject: `Waiting for you: ${v.reference} ${v.record}`, lines };
}

/** The built-in message for a role a NotificationRule names (told, not queued). */
function updateMessage(v) {
  const lines = [
    `Hello ${v.recipient_name},`,
    `"${v.record}" (${v.reference}${v.area ? `, ${v.area}` : ''}) moved from ${v.from_words} to ${v.status_words}.`,
  ];
  if (v.note) lines.push(`Note: ${v.note}`);
  return { subject: `${v.reference} ${v.record}: ${v.status_words}`, lines };
}

/**
 * Email everyone told about this step. Resolves with the list of recipients'
 * emails; never rejects.
 * @param {{ entityId: number, fromStatus: string, toStatus: string, note?: string|null, actor: { user_id?: number, name?: string } }} step
 */
async function emailStep({ entityId, fromStatus, toStatus, note, actor }) {
  const entity = await prisma.entity.findUnique({
    where: { entity_id: Number(entityId) },
    select: { entity_id: true, name: true, area: true, status: true, owner_user_id: true, entity_type_id: true, entityType: { select: { name: true } } },
  });
  if (!entity || entity.entityType?.name === 'Civic Campaign') return [];

  const typeWorkflows = await prisma.workflowMaster.findMany({
    where: { entity_type_id: entity.entity_type_id },
    select: {
      trigger: true, action: true, stage: true,
      notificationRules: { select: { notify_role: true, emailTemplate: { select: { subject: true, body: true } } } },
    },
  });
  const from = norm(fromStatus);
  const to = norm(toStatus);
  const { recipients, configured, nextRoles } = stepRecipients(typeWorkflows, from, to);
  const template = configured
    ? typeWorkflows
      .filter((w) => norm(w.trigger) === from && norm(w.action) === to)
      .flatMap((w) => w.notificationRules)
      .map((r) => r.emailTemplate)
      .find((t) => t && (t.subject || t.body)) || null
    : null;

  const actorId = actor && actor.user_id ? Number(actor.user_id) : null;
  const people = new Map(); // user_id → { user, kind }

  if ([...recipients].some((r) => OWNER_ROLES.has(r)) && entity.owner_user_id && Number(entity.owner_user_id) !== actorId) {
    const owner = await prisma.user.findUnique({ where: { user_id: entity.owner_user_id }, select: { user_id: true, name: true, email: true, role: true, assignedArea: true } });
    if (owner) people.set(owner.user_id, { user: owner, kind: 'owner' });
  }
  const staffRoles = [...recipients].filter((r) => !OWNER_ROLES.has(r));
  if (staffRoles.length) {
    const staff = await prisma.user.findMany({
      where: { role: { in: staffRoles } },
      select: { user_id: true, name: true, email: true, role: true, assignedArea: true },
    });
    for (const u of staff) {
      if (u.user_id === actorId || people.has(u.user_id)) continue;
      const reached = staffRoles.some((r) => roleReaches(r, u, entity));
      if (!reached) continue;
      people.set(u.user_id, { user: u, kind: !configured && nextRoles.includes(norm(u.role)) ? 'queue' : 'update' });
    }
  }
  if (!people.size) return [];

  const { plainStatus, reference } = words();
  const base = {
    record: entity.name,
    reference: reference(entity.entity_id),
    module: entity.entityType?.name || '',
    area: entity.area || '',
    from_status: from,
    to_status: to,
    from_words: plainStatus(from || 'draft'),
    status_words: plainStatus(to),
    note: note ? String(note).trim() : '',
    actor: actor && actor.name ? actor.name : '',
    link: `${appUrl()}/entities/${entity.entity_id}`,
  };

  const results = [];
  for (const { user, kind } of people.values()) {
    if (!user.email) continue;
    const v = { ...base, recipient_name: user.name || 'there' };
    let subject; let text; let htmlBody;
    if (template) {
      subject = fill(template.subject || '{{reference}} {{record}}: {{status_words}}', v);
      const body = fill(template.body || '', v);
      text = `${body}\n\n${v.link}`;
      htmlBody = html(body.split(/\n{2,}/), v.link);
    } else {
      const m = kind === 'owner' ? ownerMessage(v) : kind === 'queue' ? queueMessage(v) : updateMessage(v);
      subject = m.subject;
      text = `${m.lines.join('\n\n')}\n\nOpen the request: ${v.link}`;
      htmlBody = html(m.lines, v.link);
    }
    try {
      await sendMail({ to: user.email, subject, text, html: htmlBody });
      results.push(user.email);
    } catch (err) {
      console.warn(`[mail] could not send "${subject}" to user #${user.user_id}: ${err.message}`);
    }
  }
  return results;
}

/** Start the emails of a committed step without waiting for them. Never throws. */
function notifyStep(step) {
  const p = emailStep(step).catch((err) => {
    console.warn(`[mail] notification for entity #${step.entityId} failed: ${err.message}`);
    return [];
  });
  pending.add(p);
  p.finally(() => pending.delete(p));
  return p;
}

/** Wait for every email started so far (tests). */
async function settled() {
  await Promise.allSettled([...pending]);
}

module.exports = { notifyStep, emailStep, settled, fill };
