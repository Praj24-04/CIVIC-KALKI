// ── Centralized API layer ──────────────────────────────────────────────────
// All network calls go through here. Uses the Vite proxy: /api → localhost:3000
// Authentication is cookie-based (ck_session httpOnly). Token never in JS.

import { clearAuth } from './auth.js';

const BASE = '/api';

// Files the server stores under /uploads are served by the API (GET /uploads/:name),
// so in the browser their address goes through the same /api prefix as every call.
// Other addresses (data: URLs, absolute URLs, app assets) are returned unchanged.
export function mediaUrl(url) {
  if (typeof url !== 'string' || !url) return url;
  return url.startsWith('/uploads/') ? `${BASE}${url}` : url;
}

// A response without a JSON body did not come from the API: the dev proxy
// answers an empty 5xx when the backend is not listening (still starting,
// stopped or crashed). Say that, instead of blaming the user's input.
const SERVER_UNREACHABLE = 'Cannot reach the CIVIC-KALKI server. Please try again in a moment.';
function readJson(res) {
  return res.json().catch(() => ({
    success: false,
    error: res.status >= 500 ? SERVER_UNREACHABLE : `Unexpected server response (HTTP ${res.status})`,
  }));
}

export async function request(method, path, body = null, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    // Required by CSRF middleware for all same-origin requests
    'X-Requested-With': 'ck-web',
  };

  const config = {
    method,
    headers,
    // Include the ck_session httpOnly cookie on every request
    credentials: 'include',
    ...options,
  };
  if (body !== null) config.body = JSON.stringify(body);

  const res = await fetch(`${BASE}${path}`, config);

  // If 401 from server, clear stale in-memory session state
  if (res.status === 401) {
    clearAuth();
    window.dispatchEvent(new CustomEvent('auth:expired'));
  }

  const data = await readJson(res);

  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }

  return data;
}

// Multipart POST (fields + files), for steps that take photos. The browser sets
// the multipart Content-Type itself, so only the CSRF header is added.
export async function sendForm(path, fields, files, fileField) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== null && v !== undefined) form.append(k, v);
  for (const f of files) form.append(fileField, f);
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'X-Requested-With': 'ck-web' },
    credentials: 'include',
    body: form,
  });
  if (res.status === 401) {
    clearAuth();
    window.dispatchEvent(new CustomEvent('auth:expired'));
  }
  const data = await readJson(res);
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

// ── Auth ─────────────────────────────────────────────────────────────────
export const auth = {
  login:          (email, password)             => request('POST', '/auth/login',           { email, password }),
  signup:         (name, email, password)       => request('POST', '/auth/signup',          { name, email, password }),
  changePassword: (current_password, new_password) => request('POST', '/auth/change-password', { current_password, new_password }),
  me:             ()                            => request('GET',  '/auth/me'),
  logout:         ()                            => request('POST', '/auth/logout'),
};

// ── Admin ─────────────────────────────────────────────────────────────────
export const admin = {
  listUsers: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request('GET', `/admin/users${q ? '?' + q : ''}`);
  },
  getUser:   (id)          => request('GET', `/admin/users/${id}`),
  setRole:   (id, role, assignedArea) => request('POST', `/admin/users/${id}/role`, { role, assignedArea }),
  // Add an account with a role; the response carries a temporary password, once.
  createUser: (body)       => request('POST', '/admin/users', body),
};

// ── Entities ──────────────────────────────────────────────────────────────
export const entities = {
  list: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request('GET', `/entities${q ? '?' + q : ''}`);
  },
  listTypes:  ()                => request('GET',    '/entities/entity-types'),
  createType: (body)            => request('POST',   '/entities/entity-types', body),
  createRule: (body)            => request('POST',   '/entities/rules', body),
  get:        (id)              => request('GET',    `/entities/${id}`),
  create:     (body)            => request('POST',   '/entities', body),
  update:     (id, body)        => request('PUT',    `/entities/${id}`, body),
  softDelete: (id)              => request('DELETE', `/entities/${id}`),
  transition: (id, to_status, reason, photos = []) => (photos.length
    ? sendForm(`/entities/${id}/transition`, { to_status, reason }, photos, 'photos')
    : request('POST', `/entities/${id}/transition`, { to_status, reason })),
  fireRules:  (id, eventType)   => request('POST',   `/entities/${id}/fire-rules`, { eventType }),
  aiAnalysis: (id)              => request('POST',   `/entities/${id}/ai-analysis`),
  casePanel:  (id)              => request('GET',    `/entities/${id}/case-panel`),
  caseBrief:  (id)              => request('POST',   `/entities/${id}/case-panel/brief`),
  caseSuggestionOutcome: (id, body) => request('POST', `/entities/${id}/case-panel/suggestion`, body),
  audit:      (id)              => request('GET',    `/entities/${id}/audit`),
  getLineage: (id)              => request('GET',    `/entities/${id}/lineage`),
  workflow:   (id)              => request('GET',    `/entities/${id}/workflow`),
  notifications: (limit = 30)   => request('GET',    `/entities/notifications?limit=${encodeURIComponent(limit)}`),
  nearby:     (lat, lng, radius_km = 10) => request('GET', `/entities/nearby?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}&radius_km=${encodeURIComponent(radius_km)}`),
};

// ── Parameter Values ─────────────────────────────────────────────────────
export const values = {
  list:   (entityId)        => request('GET',  `/entities/${entityId}/values`),
  create: (entityId, vals)  => request('POST', `/entities/${entityId}/values`, { values: vals }),
  upsert: (entityId, vals)  => request('PUT',  `/entities/${entityId}/values`, { values: vals }),
};

// ── Forms ─────────────────────────────────────────────────────────────────
export const forms = {
  getMetadata:      ()                     => request('GET',  '/forms/metadata'),
  schema:           (formId)               => request('GET',  `/forms/${formId}/schema`),
  create:           (body)                 => request('POST', '/forms', body),
  addSection:       (formId, body)         => request('POST', `/forms/${formId}/sections`, body),
  addSubsection:    (sectionId, body)      => request('POST', `/sections/${sectionId}/subsections`, body),
  addParameter:     (subsectionId, body)   => request('POST', `/subsections/${subsectionId}/parameters`, body),
  // Civic assistant settings of an existing module (admin, director)
  getAssistant:     (entityTypeId)         => request('GET',  `/forms/assistant/${entityTypeId}`),
  saveAssistant:    (entityTypeId, body)   => request('PUT',  `/forms/assistant/${entityTypeId}`, body),
};

// ── Reports ───────────────────────────────────────────────────────────────
export const reports = {
  list:    (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request('GET', `/reports${q ? '?' + q : ''}`);
  },
  get:     (id)          => request('GET', `/reports/${id}`),
  create:  (body)        => request('POST', '/reports', body),
  execute: (id, params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request('GET', `/reports/${id}/execute${q ? '?' + q : ''}`);
  },
};

// ── Module Builder ────────────────────────────────────────────────────────
export const moduleBuilder = {
  validate: (body) => request('POST', '/module-builder/validate', body),
  deploy:   (body) => request('POST', '/module-builder/deploy', body),
};

// ── Jurisdictions ─────────────────────────────────────────────────────────
export const jurisdictions = {
  /** List children of a parent (or roots if parent_id omitted) */
  list: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request('GET', `/jurisdictions${q ? '?' + q : ''}`);
  },
  /** Full active tree (Country → … → Ward) */
  tree: () => request('GET', '/jurisdictions?tree=true'),
  /** Single node with ancestor path */
  get: (id) => request('GET', `/jurisdictions/${id}`),
  /** Admin-only create */
  create: (body) => request('POST', '/jurisdictions', body),
  /** Admin-only update */
  update: (id, body) => request('PUT', `/jurisdictions/${id}`, body),
  /** Admin-only non-destructive deactivation */
  deactivate: (id) => request('DELETE', `/jurisdictions/${id}`),
};

// ── Files ─────────────────────────────────────────────────────────────────
export const files = {
  /** Upload files for an entity parameter (multipart) */
  upload: async (entityId, parameterId, fileList) => {
    const headers = {
      'X-Requested-With': 'ck-web',
    };
    const res = await fetch(`${BASE}/files/upload`, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: formData,
    });
    const data = await readJson(res);
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  },
  /** List all files for an entity */
  listByEntity: (entityId) => request('GET', `/files/entity/${entityId}`),
  /** Get download URL for a file */
  download: (fileId) => `${BASE}/files/${fileId}`,
};

// ── Governance Intelligence ───────────────────────────────────────────────
export const governance = {
  getConfig: () => request('GET', '/governance/config'),
  analyze: (entityTypeId) => request('POST', '/governance/analyze', entityTypeId ? { entity_type_id: entityTypeId } : {}),
};

// ── Conversational Agent ──────────────────────────────────────────────────
export const agent = {
  /** Send one message turn to the agent.
   *  @param {string} sessionId  - UUID generated client-side per conversation
   *  @param {string} message    - Citizen's free-text message
   *  @param {File|null} attachment - Optional document/photo file
   */
  chat: async (sessionId, message, attachment = null, lang = 'en', edits = null) => {
    // lang: the language picked in the app; the assistant replies in it (with AI).
    // edits: changes made on the summary card, { key: value }.
    if (!attachment) {
      return request('POST', '/agent/chat', edits ? { sessionId, message, lang, edits } : { sessionId, message, lang });
    }
    const formData = new FormData();
    formData.append('sessionId', sessionId);
    formData.append('message', message || '');
    formData.append('lang', lang || 'en');
    formData.append('attachment', attachment);

    const headers = {
      'X-Requested-With': 'ck-web',
    };

    const res = await fetch(`${BASE}/agent/chat`, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: formData,
    });

    if (res.status === 401) {
      clearAuth();
      window.dispatchEvent(new CustomEvent('auth:expired'));
    }

    const data = await readJson(res);
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  },

  /** Clear session on page navigate away */
  clearSession: (sessionId) => request('DELETE', `/agent/chat/${sessionId}`).catch(() => {}),
};

// ── Civic Meme Studio & Buzz ──────────────────────────────────────────────
export const meme = {
  getConfig:        ()                     => request('GET',  '/meme/config'),
  checkEligibility: (issueId)              => request('GET',  `/meme/eligibility/${issueId}`),
  generateCaptions: (body)                 => request('POST', '/meme/captions', body),
  checkSafety:      (body)                 => request('POST', '/meme/safety-check', body),
  createCampaign:   (body)                 => request('POST', '/meme/campaigns', body),
  submitCampaign:   (id)                   => request('POST', `/meme/campaigns/${id}/submit`),
  transition:       (id, to_status, reason)=> request('POST', `/meme/campaigns/${id}/transition`, { to_status, reason }),
  report:           (id, reason)           => request('POST', `/meme/campaigns/${id}/report`, { reason }),
  recordEvent:      (id, event_type, session_key) => request('POST', `/meme/campaigns/${id}/event`, { event_type, session_key }),
  getImpact:        (id)                   => request('GET',  `/meme/campaigns/${id}/impact`),
  getFeed:          (params = {})          => {
    const q = new URLSearchParams(params).toString();
    return request('GET', `/meme/feed${q ? '?' + q : ''}`);
  },
  getMy:            ()                     => request('GET',  '/meme/my'),
  getCampaign:      (id)                   => request('GET',  `/meme/campaigns/${id}`),
  listModeration:   (params = {})          => {
    const q = new URLSearchParams(params).toString();
    return request('GET', `/meme/campaigns${q ? '?' + q : ''}`);
  },
};

// ── Health ────────────────────────────────────────────────────────────────

// ── Civic Buzz (Youth-Powered Civic Conversations) ──────────────────────────
export const buzz = {
  list: (params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request('GET', `/buzz${q ? '?' + q : ''}`);
  },
  get:              (id)              => request('GET',   `/buzz/${id}`),
  create:           (body)            => request('POST',  '/buzz', body),
  update:           (id, body)        => request('PATCH', `/buzz/${id}`, body),
  vote:             (id)              => request('POST',  `/buzz/${id}/vote`),
  follow:           (id)              => request('POST',  `/buzz/${id}/follow`),
  getComments:      (id, params = {}) => {
    const q = new URLSearchParams(params).toString();
    return request('GET', `/buzz/${id}/comments${q ? '?' + q : ''}`);
  },
  addComment:       (id, text)        => request('POST',  `/buzz/${id}/comments`, { text }),
  logEvent:         (id, type)        => request('POST',  `/buzz/${id}/event`, { type }),
  getStats:         (id)              => request('GET',   `/buzz/${id}/stats`),
  generateCaptions: (body)            => request('POST',  '/buzz/captions', body),
  uploadImage:      (imageData)       => request('POST',  '/buzz/upload-image', { image_data: imageData }),
  report:           (id, reason)      => request('POST',  `/buzz/${id}/report`, { reason }),
  // Admin only: posts go public directly; the admin takes one down or restores it.
  reviewList:       (params = {})     => request('GET',   `/buzz?${new URLSearchParams({ ...params, review: '1' })}`),
  moderate:         (id, action, note) => request('POST', `/buzz/${id}/moderate`, { action, note }),
};

export const health = () => request('GET', '/health');