/**
 * CIVIC-KALKI — the single path to the AI provider.
 *
 * Every service that calls Gemini gets its model from here, so that:
 *   - the model name is configured in one place (env GEMINI_MODEL);
 *   - every call has a hard timeout (env AI_TIMEOUT_MS, default 15 s), so a bad
 *     network cannot hang a request;
 *   - retries are bounded. Callers may ask again when the model ANSWERED but the
 *     answer could not be parsed. When the call itself failed (timeout, network,
 *     provider error) the model handle is marked unavailable and any further
 *     call on it fails at once, so one AI action waits at most one timeout.
 *
 * Callers stay fail-closed: on AiUnavailableError they return their own labeled
 * fallback; nothing here invents a response.
 *
 * Provider (env AI_PROVIDER):
 *   - "gemini" (default): Google Gemini, key in GEMINI_API_KEY.
 *   - "openai": any server that speaks the OpenAI chat-completions API — a model
 *     we host ourselves (vLLM on Modal, see scripts/modal/serve_llm.py) or one
 *     running on this laptop (Ollama, LM Studio). Configured with AI_BASE_URL,
 *     AI_MODEL and, if the server wants one, AI_API_KEY. Text prompts only.
 * Callers do not change: both providers return `{ response: { text() } }`.
 */

const { GoogleGenerativeAI } = require('@google/generative-ai');

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_TIMEOUT_MS = 15000;
/** Name the Modal script serves the model under (scripts/modal/serve_llm.py). */
const DEFAULT_OPENAI_MODEL = 'civic-llm';

class AiUnavailableError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'AiUnavailableError';
    this.code = 'AI_UNAVAILABLE';
    if (cause) this.cause = cause;
  }
}

/** Optional second model, used once when the first answers 503 or 429 (env GEMINI_FALLBACK_MODEL). */
function getFallbackModelName() {
  return (process.env.GEMINI_FALLBACK_MODEL || '').trim() || null;
}

/** The provider said "overloaded" (503) or "too many requests" (429). */
function isBusy(err) {
  const status = err && (err.status || err.statusCode);
  if (status === 503 || status === 429) return true;
  return /\[(503|429)\b/.test(String((err && err.message) || ''));
}

/** "gemini" (default) or "openai" (an OpenAI-compatible server we choose). */
function getProvider() {
  const p = (process.env.AI_PROVIDER || '').trim().toLowerCase();
  return p === 'openai' ? 'openai' : 'gemini';
}

function getModelName() {
  if (getProvider() === 'openai') return (process.env.AI_MODEL || '').trim() || DEFAULT_OPENAI_MODEL;
  const fromEnv = (process.env.GEMINI_MODEL || '').trim();
  return fromEnv || DEFAULT_MODEL;
}

/**
 * The OpenAI-compatible server's base URL (ending in /v1), or null when unset or
 * unsafe. Plain http is accepted only for this machine, so a key never crosses
 * the network unencrypted.
 */
function getBaseUrl() {
  const raw = (process.env.AI_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!raw) return null;
  let url;
  try { url = new URL(raw); } catch (err) { return null; }
  const local = ['localhost', '127.0.0.1', '[::1]', 'host.docker.internal'].includes(url.hostname);
  if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) return raw;
  return null;
}

function getTimeoutMs() {
  const n = Number(process.env.AI_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_TIMEOUT_MS;
}

function getApiKey() {
  return (process.env.GEMINI_API_KEY || '').trim();
}

function getOpenAiKey() {
  return (process.env.AI_API_KEY || '').trim();
}

/** True when the chosen provider is configured. Says nothing about whether the network works. */
function isConfigured() {
  if (getProvider() === 'openai') return getBaseUrl() !== null;
  return getApiKey() !== '';
}

function isAiUnavailable(err) {
  return Boolean(err && err.code === 'AI_UNAVAILABLE');
}

/** Flatten a Gemini-style payload (string, array of strings/parts, or { contents }) into text. */
function payloadToText(payload) {
  const parts = [];
  const visit = (item) => {
    if (item == null) return;
    if (typeof item === 'string') { parts.push(item); return; }
    if (Array.isArray(item)) { item.forEach(visit); return; }
    if (typeof item.text === 'string') { parts.push(item.text); return; }
    if (item.inlineData || item.fileData) {
      throw new AiUnavailableError('This AI provider takes text only.');
    }
    if (item.parts) { visit(item.parts); return; }
    if (item.contents) { visit(item.contents); }
  };
  visit(payload);
  return parts.join('\n');
}

function instructionToText(instruction) {
  if (!instruction) return '';
  if (typeof instruction === 'string') return instruction;
  return payloadToText(instruction);
}

/** Reasoning models (e.g. Qwen3) may think aloud first; only the answer is returned. */
function stripThinking(text) {
  return String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

/** A model handle for an OpenAI-compatible chat-completions server. */
function openAiModel(params, modelName, timeoutMs) {
  const baseUrl = getBaseUrl();
  const key = getOpenAiKey();
  const config = params.generationConfig || {};
  const system = instructionToText(params.systemInstruction);
  const scrub = (text) => (key ? String(text).split(key).join('[key hidden]') : String(text));

  async function generateContent(payload) {
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: payloadToText(payload) });
    const body = { model: modelName, messages };
    if (typeof config.temperature === 'number') body.temperature = config.temperature;
    if (Number.isFinite(config.maxOutputTokens)) body.max_tokens = config.maxOutputTokens;
    if (config.responseMimeType === 'application/json') body.response_format = { type: 'json_object' };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    let data;
    try {
      res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      data = await res.json().catch(() => ({}));
    } catch (err) {
      if (err && err.name === 'AbortError') throw new AiUnavailableError(`AI call timed out after ${timeoutMs} ms.`);
      throw new AiUnavailableError(`AI server unreachable: ${scrub(err && err.message ? err.message : err)}`, err);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      const reason = (data && data.error && (data.error.message || data.error)) || res.statusText || '';
      const err = new Error(scrub(`[${res.status}] ${reason}`));
      err.status = res.status;
      throw err;
    }
    const content = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : null;
    if (typeof content !== 'string') throw new Error('AI server answered without a message.');
    const text = stripThinking(content);
    return { response: { text: () => text } };
  }

  return { generateContent };
}

/**
 * Get a model handle. `params` are passed to the SDK (generationConfig,
 * systemInstruction, …); the model name always comes from configuration.
 *
 * @returns {{ modelName: string, generateContent: (payload: any) => Promise<any> }}
 * @throws {AiUnavailableError} when no API key is configured.
 */
function getModel(params = {}, { timeoutMs: timeoutOverride } = {}) {
  const provider = getProvider();
  const modelName = getModelName();
  // A caller may ask for a shorter wait than the default (the chat does).
  const timeoutMs = Number.isFinite(timeoutOverride) && timeoutOverride > 0 ? Math.min(timeoutOverride, getTimeoutMs()) : getTimeoutMs();

  let model;
  let fallback = null;
  let fallbackName = null;
  if (provider === 'openai') {
    if (!getBaseUrl()) {
      throw new AiUnavailableError('AI_BASE_URL is not configured (https, or http only for localhost).');
    }
    model = openAiModel(params, modelName, timeoutMs);
  } else {
    const apiKey = getApiKey();
    if (!apiKey) {
      throw new AiUnavailableError('GEMINI_API_KEY is not configured.');
    }
    const client = new GoogleGenerativeAI(apiKey);
    model = client.getGenerativeModel({ ...params, model: modelName }, { timeout: timeoutMs });
    fallbackName = getFallbackModelName();
    fallback = fallbackName && fallbackName !== modelName
      ? client.getGenerativeModel({ ...params, model: fallbackName }, { timeout: timeoutMs })
      : null;
  }

  let unavailable = null;

  async function generateContent(payload) {
    if (unavailable) throw unavailable;

    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new AiUnavailableError(`AI call timed out after ${timeoutMs} ms.`)),
        timeoutMs
      );
    });

    try {
      try {
        return await Promise.race([model.generateContent(payload), timeout]);
      } catch (first) {
        // Overloaded or rate-limited: answered quickly, so one try on the fallback
        // model fits in the same time window. Anything else is not retried.
        if (!fallback || isAiUnavailable(first) || !isBusy(first)) throw first;
        console.warn(`[AI CLIENT] ${modelName} is busy; trying ${fallbackName} once.`);
        return await Promise.race([fallback.generateContent(payload), timeout]);
      }
    } catch (err) {
      unavailable = isAiUnavailable(err)
        ? err
        : new AiUnavailableError(`AI call failed: ${err && err.message ? err.message : err}`, err);
      throw unavailable;
    } finally {
      clearTimeout(timer);
    }
  }

  return { modelName, provider, generateContent };
}

module.exports = {
  getModel,
  getModelName,
  getProvider,
  getBaseUrl,
  getTimeoutMs,
  isConfigured,
  isAiUnavailable,
  AiUnavailableError,
  DEFAULT_MODEL,
  DEFAULT_OPENAI_MODEL,
};
