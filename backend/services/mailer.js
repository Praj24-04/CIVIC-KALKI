/**
 * CIVIC-KALKI — sending email (nodemailer).
 *
 * Three ways, chosen from the environment, never from a request:
 *   - smtp:   SMTP_HOST is set in backend/.env → real email through that server
 *             (SMTP_PORT, SMTP_USER, SMTP_PASS; MAIL_FROM for the sender);
 *   - outbox: the default when nothing is configured → each email is written to
 *             backend/outbox/ as an .eml file you can open; nothing leaves the
 *             machine. Logged as "[mail] wrote outbox/…";
 *   - memory: under Jest → kept in `sent` so tests can read them.
 * MAIL_TRANSPORT=outbox|smtp|memory forces one.
 *
 * No secret is ever in the repository: SMTP credentials live only in .env.
 */

const fs = require('fs');
const path = require('path');
const nodemailer = require('nodemailer');

const OUTBOX_DIR = path.join(__dirname, '..', 'outbox');

/** @type {Array<{ to: string, subject: string, text: string, html: string }>} emails kept by the memory transport */
const sent = [];

function mode() {
  const forced = String(process.env.MAIL_TRANSPORT || '').trim().toLowerCase();
  if (['smtp', 'outbox', 'memory'].includes(forced)) return forced;
  if (process.env.JEST_WORKER_ID) return 'memory';
  return process.env.SMTP_HOST ? 'smtp' : 'outbox';
}

let smtpTransport = null;
function smtp() {
  if (!smtpTransport) {
    const port = Number(process.env.SMTP_PORT || 587);
    smtpTransport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465, // 465 is TLS from the start; 587 upgrades with STARTTLS
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' } : undefined,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
    });
  }
  return smtpTransport;
}

const fromAddress = () => process.env.MAIL_FROM || 'CIVIC-KALKI <no-reply@civic-kalki.local>';

/**
 * Send one email. Resolves with { mode, id } or rejects; callers decide what a
 * failure means (workflow emails only log it).
 * @param {{ to: string, subject: string, text: string, html?: string }} message
 */
async function sendMail({ to, subject, text, html }) {
  const how = mode();
  const message = { from: fromAddress(), to, subject, text, html };

  if (how === 'memory') {
    sent.push({ to, subject, text, html });
    return { mode: how, id: sent.length };
  }
  if (how === 'smtp') {
    const info = await smtp().sendMail(message);
    return { mode: how, id: info.messageId };
  }
  // outbox: build the real message and write it as an .eml file
  const info = await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' }).sendMail(message);
  await fs.promises.mkdir(OUTBOX_DIR, { recursive: true });
  const safeTo = String(to).replace(/[^a-z0-9@._-]/gi, '_');
  const file = `${new Date().toISOString().replace(/[:.]/g, '-')}-${safeTo}.eml`;
  await fs.promises.writeFile(path.join(OUTBOX_DIR, file), info.message);
  console.log(`[mail] wrote outbox/${file} (${subject})`);
  return { mode: how, id: file };
}

module.exports = { sendMail, sent, mode, OUTBOX_DIR };
