/**
 * CIVIC-KALKI — Governance Intelligence ("Donation checks"), director and admin.
 *
 * Every donation should go recorded → verified → matched with the bank
 * (reconciled) → audited → closed. The server's rule-based checks
 * (services/governanceIntelligence.js) flag the donations where something
 * is off; this page puts those first, in plain words, one row per donation.
 *
 * Same building blocks as the staff home pages (ws-head, ws-focus, ws-facts,
 * ws-panel, ws-list). The detail auditors need (stakeholder notes, the exact
 * evidence of each check) is kept, folded away under "More detail".
 * AI output, when AI is on, is labelled as such; the checks never depend on it.
 */

import { requireRole, getUser } from '../auth.js';
import { renderLayout, attachLayoutEvents } from '../components/layout.js';
import { governance as apiGovernance, entities as apiEntities } from '../api.js';
import { toastError } from '../components/toast.js';
import { navigate } from '../router.js';
import { icon } from '../components/icons.js';

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const ARROW = '<svg width="14" height="14" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M14 5l7 7m0 0l-7 7m7-7H3"/></svg>';

// Each check, in plain words: what is wrong, and what to do about it.
// Ordered from most to least serious; a donation's row leads with its most serious problem.
const CHECKS = {
  VERIFICATION_FAILED: { order: 1, what: () => 'Verification failed', todo: 'Check the receipt with the donor, then correct it or close it.' },
  HUMAN_TRANSITION_NO_ACTOR: { order: 2, what: () => 'A step was taken without recording who did it', todo: 'Find out who moved it and make sure steps are taken through the app.' },
  STATE_PARAMETER_MISMATCH: { order: 3, what: () => 'Its details do not match its stage', todo: 'Correct its verification or bank-matching status.' },
  VERIFICATION_STALE_7_DAYS: { order: 4, what: (ex) => `Waiting for verification${ex.age_days ? ` for ${ex.age_days} days` : ''}`, todo: 'Ask a coordinator to verify it, or mark it as failed.' },
  WORKFLOW_STALE_NO_ACTIVITY: { order: 5, what: (ex) => `No activity since it was recorded${ex.age_days ? ` (${ex.age_days} days)` : ''}`, todo: 'Assign it to a coordinator to verify.' },
  RECONCILIATION_UNRESOLVED: { order: 6, what: () => 'Not matched with the bank statement yet', todo: 'Match it with the bank statement before it moves on.' },
};
const checkOf = (ex) => CHECKS[ex.trigger_rule] || { order: 9, what: () => ex.observation || 'Needs a look', todo: ex.recommendation || '' };

const STAGE_WORDS = {
  recorded: 'Recorded',
  verified: 'Verified',
  reconciled: 'Matched with bank',
  audited: 'Audited',
  closed: 'Closed',
};
const stageWords = (s) => STAGE_WORDS[String(s || '').toLowerCase()] || String(s || '').replace(/_/g, ' ');

let currentData = null;
let isLoading = false;
let metaTypes = [];

export async function renderGovernanceIntelligence() {
  if (!requireRole(['director', 'admin'], navigate)) return;
  const typesRes = await apiEntities.listTypes().catch(() => ({ data: [] }));
  metaTypes = typesRes.data || [];
  await runChecks();
}

async function runChecks() {
  isLoading = true;
  render();
  try {
    const res = await apiGovernance.analyze();
    if (!res || !res.success) throw new Error(res?.error || 'The checks returned an invalid response');
    currentData = res.data;
  } catch (err) {
    toastError(err.message || 'The donation checks could not run');
    if (!currentData) {
      renderError(err.message);
      isLoading = false;
      return;
    }
  }
  isLoading = false;
  render();
}

/** One entry per donation with problems, its problems sorted most serious first. */
function groupByDonation(exceptions) {
  const byId = new Map();
  for (const ex of exceptions) {
    const id = ex.entity_id || Number((String(ex.evidence || '').match(/Entity #(\d+)/) || [])[1]) || null;
    const key = id || `?${byId.size}`;
    if (!byId.has(key)) byId.set(key, { id, name: ex.entity_name || `Donation #${id}`, stage: ex.entity_stage, problems: [] });
    byId.get(key).problems.push(ex);
  }
  const donations = [...byId.values()];
  for (const d of donations) d.problems.sort((a, b) => checkOf(a).order - checkOf(b).order);
  // Most serious first; among equals, the one waiting longest.
  donations.sort((a, b) => (checkOf(a.problems[0]).order - checkOf(b.problems[0]).order)
    || ((b.problems[0].age_days || 0) - (a.problems[0].age_days || 0)));
  return donations;
}

function donationRow(d) {
  const [first, ...rest] = d.problems;
  const lead = checkOf(first);
  const more = rest.length ? ` · and ${rest.length} more` : '';
  const inner = `
      <span style="min-width:0;">
        <span class="ws-item-title" title="${escapeHtml(d.name)}">${escapeHtml(d.name)}</span>
        <span class="ws-item-meta"><span>${escapeHtml(lead.what(first))}${escapeHtml(more)}</span><span>${escapeHtml(stageWords(d.stage))}</span></span>
      </span>
      <span class="ws-item-side">${d.id ? `<span class="ws-item-go">Open ${ARROW}</span>` : ''}</span>`;
  return `
    <div class="gov-row">
      ${d.id ? `<a class="ws-item" href="/entities/${Number(d.id)}">${inner}</a>` : `<div class="ws-item">${inner}</div>`}
      <details class="gov-why">
        <summary>What to do</summary>
        <ul>
          ${d.problems.map((ex) => `<li><strong>${escapeHtml(checkOf(ex).what(ex))}.</strong> ${escapeHtml(checkOf(ex).todo)}</li>`).join('')}
        </ul>
      </details>
    </div>`;
}

function fact(num, label, sub = '') {
  return `<div class="ws-fact"><div class="ws-fact-num">${escapeHtml(String(num))}</div><div class="ws-fact-label">${escapeHtml(label)}</div>${sub ? `<div class="gov-fact-sub">${sub}</div>` : ''}</div>`;
}

function render() {
  const app = document.getElementById('app');
  if (!app) return;

  if (!currentData) {
    app.innerHTML = renderLayout(`
      <div class="ws" aria-busy="true">
        <div class="ck-skeleton-shimmer" style="width:280px; height:30px; border-radius:8px;"></div>
        <div class="ck-skeleton-shimmer" style="width:100%; height:110px; border-radius:20px;"></div>
        <div class="ck-skeleton-shimmer" style="width:100%; height:260px; border-radius:20px;"></div>
      </div>`, 'Governance Intelligence', metaTypes);
    attachLayoutEvents();
    return;
  }

  const d = currentData;
  const m = d.summary_metrics || {};
  const pipeline = (d.process_health && d.process_health.pipeline) || [];
  const exceptions = d.exceptions || [];
  const donations = groupByDonation(exceptions);
  const ai = d.ai_summary || null;
  const isAI = d.analysis_mode === 'AI_ASSISTED' && ai;
  const role = getUser()?.role;
  const checkedAt = d.analyzed_at ? new Date(d.analyzed_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';

  const focus = donations.length
    ? `<section class="ws-focus" aria-live="polite">
        <div class="ws-focus-num">${donations.length}</div>
        <div class="ws-focus-text"><strong>${donations.length === 1 ? 'donation needs' : 'donations need'} attention</strong><span>Most serious first. Open one to see its details and history.</span></div>
        ${donations[0].id ? `<a class="btn" href="/entities/${Number(donations[0].id)}">Open the first ${ARROW}</a>` : ''}
      </section>`
    : `<section class="ws-focus is-clear" aria-live="polite">
        <div class="ws-focus-num" aria-hidden="true">${icon('check', { size: 30, strokeWidth: 2.5 })}</div>
        <div class="ws-focus-text"><strong>All donations are in order</strong><span>No check found anything to look at.</span></div>
      </section>`;

  const journey = pipeline.map((s) => fact(
    s.count,
    stageWords(s.stage),
    `${s.exception_count ? `<span class="gov-flag">${icon('alert', { size: 12 })} ${s.exception_count} need${s.exception_count === 1 ? 's' : ''} attention</span>` : `<span class="gov-ok">${icon('checkCircle', { size: 12 })} In order</span>`}
     ${s.avg_days_in_stage !== null && s.avg_days_in_stage !== undefined ? `<span>${icon('timer', { size: 12 })} ${escapeHtml(String(s.avg_days_in_stage))} days on average</span>` : ''}`,
  )).join('');

  app.innerHTML = renderLayout(`
    <div class="ws gov">
      <header class="ws-head">
        <div>
          <div class="eyebrow">Governance intelligence · ${role === 'admin' ? 'administrator' : 'director'}</div>
          <h1>Donation checks</h1>
          <p>Every donation should be recorded, verified, matched with the bank, audited and closed. These checks flag the ones where something is off.</p>
        </div>
        <div class="ws-head-actions">
          <button type="button" class="btn btn-secondary" id="gov-run" ${isLoading ? 'disabled' : ''}>
            ${icon('loading', { size: 14, spin: isLoading })} ${isLoading ? 'Checking…' : 'Run the checks again'}
          </button>
        </div>
      </header>

      <div class="alert alert-info gov-note" role="note">
        <strong>Practice data.</strong> These ${escapeHtml(String(m.total_transactions ?? ''))} donations were created by the demo setup to show how the checks work. They are not real money or people.
      </div>

      ${focus}

      <section class="ws-panel" aria-label="Donations at a glance">
        <div class="ws-facts" style="border-top:0;">
          ${fact(m.total_transactions ?? 0, 'Donations')}
          ${fact(donations.length, 'Need attention')}
          ${fact(m.pending_verification_count ?? 0, 'Waiting to be verified')}
          ${fact(m.unresolved_reconciliation_count ?? 0, 'Not matched with the bank')}
        </div>
      </section>

      ${donations.length ? `
      <section class="ws-panel" aria-labelledby="gov-attn">
        <div class="ws-panel-head">
          <div><h2 id="gov-attn">Needs attention</h2><p>One row per donation. "What to do" lists every problem found.</p></div>
        </div>
        <div class="ws-list">${donations.map(donationRow).join('')}</div>
      </section>` : ''}

      <section class="ws-panel" aria-labelledby="gov-journey">
        <div class="ws-panel-head">
          <div><h2 id="gov-journey">Where donations are</h2><p>The five checkpoints, how many donations sit at each, and how long they wait there.</p></div>
        </div>
        <div class="ws-facts gov-journey">${journey}</div>
      </section>

      ${isAI ? `
      <section class="ws-panel" aria-labelledby="gov-ai">
        <div class="ws-panel-head">
          <div><h2 id="gov-ai">Summary</h2><p>Written by AI from the findings above. Check it against them before acting.</p></div>
          <span class="ws-pill is-neutral">AI-generated</span>
        </div>
        <div class="gov-ai-body">
          ${ai.process_health_narrative ? `<p>${escapeHtml(ai.process_health_narrative)}</p>` : ''}
          ${ai.risk_narrative ? `<p>${escapeHtml(ai.risk_narrative)}</p>` : ''}
          ${Array.isArray(ai.recommendations) && ai.recommendations.length ? `<ul>${ai.recommendations.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>` : ''}
        </div>
      </section>` : ''}

      <details class="ws-panel gov-more">
        <summary><strong>More detail</strong> <span>for auditors: who is affected, and the exact evidence behind each check</span></summary>
        <div class="gov-more-body">
          ${(d.stakeholder_intelligence || []).length ? `
          <h3>Who is affected</h3>
          <ul>${d.stakeholder_intelligence.map((s) => `<li><strong>${escapeHtml(s.stakeholder)}</strong>: ${escapeHtml(s.concern)} <em>${escapeHtml(s.evidence)}</em></li>`).join('')}</ul>` : ''}
          ${exceptions.length ? `
          <h3>Evidence of each check</h3>
          <ul>${exceptions.map((ex) => `<li><code>${escapeHtml(ex.trigger_rule)}</code> ${escapeHtml(ex.evidence)}</li>`).join('')}</ul>` : ''}
          <p class="gov-meta">Checked by fixed rules${isAI ? ', summary by AI' : ' (no AI)'}${checkedAt ? ` at ${escapeHtml(checkedAt)}` : ''}. Module: ${escapeHtml(d.entity_type_name || 'Donation Transaction')}.</p>
        </div>
      </details>
    </div>
  `, 'Governance Intelligence', metaTypes);
  attachLayoutEvents();
  document.getElementById('gov-run')?.addEventListener('click', () => runChecks());
}

function renderError(message) {
  const app = document.getElementById('app');
  if (!app) return;
  app.innerHTML = renderLayout(`
    <div class="ws">
      <header class="ws-head"><div><h1>Donation checks</h1></div></header>
      <div class="alert alert-error" role="alert">
        <strong>The checks could not run.</strong> ${escapeHtml(message || '')}
        <div style="margin-top:10px;"><button type="button" class="btn btn-secondary" id="gov-retry">Try again</button></div>
      </div>
    </div>
  `, 'Governance Intelligence', metaTypes);
  attachLayoutEvents();
  document.getElementById('gov-retry')?.addEventListener('click', () => runChecks());
}
