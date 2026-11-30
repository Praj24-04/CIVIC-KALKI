/**
 * Self-hosted model path: AI_PROVIDER=openai talks to any OpenAI-compatible
 * chat-completions server (vLLM on Modal, Ollama on this laptop). The same
 * fail-closed rules as the Gemini path apply. A real local HTTP server stands in
 * for the model server; no database is needed.
 */

const http = require('http');
const aiClient = require('../services/aiClient');
const { askJson } = require('../services/agentIntentRouter');

const KEY = 'test-secret-key-123';
let server;
let baseUrl;
let handler;
let requests;

function start() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const entry = { method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null };
        requests.push(entry);
        handler(entry, res);
      });
    });
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
      resolve();
    });
  });
}

const answer = (content) => (req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
};

const ENV = ['AI_PROVIDER', 'AI_BASE_URL', 'AI_API_KEY', 'AI_MODEL', 'AI_TIMEOUT_MS', 'GEMINI_API_KEY', 'AGENT_AI_TIMEOUT_MS'];
const saved = {};

beforeAll(async () => {
  for (const k of ENV) saved[k] = process.env[k];
  await start();
});

afterAll(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise((r) => server.close(r));
});

beforeEach(() => {
  requests = [];
  handler = answer('ready');
  process.env.AI_PROVIDER = 'openai';
  process.env.AI_BASE_URL = baseUrl;
  process.env.AI_API_KEY = KEY;
  process.env.AI_TIMEOUT_MS = '300';
  delete process.env.AI_MODEL;
  delete process.env.GEMINI_API_KEY;
  delete process.env.AGENT_AI_TIMEOUT_MS;
});

describe('provider choice', () => {
  test('unset AI_PROVIDER keeps Gemini', () => {
    delete process.env.AI_PROVIDER;
    expect(aiClient.getProvider()).toBe('gemini');
    expect(aiClient.isConfigured()).toBe(false); // no Gemini key
  });

  test('openai without a base URL is not configured and getModel fails closed', () => {
    delete process.env.AI_BASE_URL;
    expect(aiClient.isConfigured()).toBe(false);
    expect(() => aiClient.getModel()).toThrow(aiClient.AiUnavailableError);
  });

  test('plain http is refused for a remote host, allowed for this machine', () => {
    process.env.AI_BASE_URL = 'http://example.com/v1';
    expect(aiClient.isConfigured()).toBe(false);
    process.env.AI_BASE_URL = 'https://example.modal.run/v1/';
    expect(aiClient.getBaseUrl()).toBe('https://example.modal.run/v1');
    process.env.AI_BASE_URL = 'http://localhost:11434/v1';
    expect(aiClient.isConfigured()).toBe(true);
  });

  test('model name comes from AI_MODEL, default civic-llm', () => {
    expect(aiClient.getModelName()).toBe('civic-llm');
    process.env.AI_MODEL = 'qwen2.5:7b';
    expect(aiClient.getModelName()).toBe('qwen2.5:7b');
  });
});

describe('calls', () => {
  test('sends a chat-completions request and returns the text like the Gemini SDK', async () => {
    const model = aiClient.getModel({
      systemInstruction: 'You are a civic assistant.',
      generationConfig: { temperature: 0.1, responseMimeType: 'application/json', maxOutputTokens: 200 },
    });
    const result = await model.generateContent(['Part one.', { text: 'Part two.' }]);
    expect(result.response.text()).toBe('ready');
    expect(requests).toHaveLength(1);
    const [req] = requests;
    expect(req.url).toBe('/v1/chat/completions');
    expect(req.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(req.body).toEqual({
      model: 'civic-llm',
      messages: [
        { role: 'system', content: 'You are a civic assistant.' },
        { role: 'user', content: 'Part one.\nPart two.' },
      ],
      temperature: 0.1,
      max_tokens: 200,
      response_format: { type: 'json_object' },
    });
  });

  test('no key: no authorization header (Ollama)', async () => {
    delete process.env.AI_API_KEY;
    await aiClient.getModel().generateContent('hi');
    expect(requests[0].headers.authorization).toBeUndefined();
  });

  test('a reasoning model\'s <think> block is dropped', async () => {
    handler = answer('<think>hmm, let me see</think>\n{"intent":"report"}');
    const result = await aiClient.getModel().generateContent('hi');
    expect(result.response.text()).toBe('{"intent":"report"}');
  });

  test('server error: AiUnavailableError, key not leaked, handle stays unavailable', async () => {
    handler = (req, res) => {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `overloaded for ${KEY}` } }));
    };
    const model = aiClient.getModel();
    const err = await model.generateContent('hi').catch((e) => e);
    expect(aiClient.isAiUnavailable(err)).toBe(true);
    expect(err.message).not.toContain(KEY);
    await expect(model.generateContent('again')).rejects.toThrow(aiClient.AiUnavailableError);
    expect(requests).toHaveLength(1); // the second call never reached the server
  });

  test('a cold or hung server times out instead of hanging the chat', async () => {
    handler = () => {}; // never answers
    const started = Date.now();
    const err = await aiClient.getModel().generateContent('hi').catch((e) => e);
    expect(aiClient.isAiUnavailable(err)).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test('unreachable server: AiUnavailableError', async () => {
    process.env.AI_BASE_URL = 'http://127.0.0.1:1/v1';
    const err = await aiClient.getModel().generateContent('hi').catch((e) => e);
    expect(aiClient.isAiUnavailable(err)).toBe(true);
  });

  test('images are refused, not silently dropped', async () => {
    const err = await aiClient.getModel()
      .generateContent([{ inlineData: { mimeType: 'image/jpeg', data: 'AAAA' } }])
      .catch((e) => e);
    expect(aiClient.isAiUnavailable(err)).toBe(true);
    expect(requests).toHaveLength(0);
  });
});

describe('civic assistant through the self-hosted model', () => {
  test('askJson reads the JSON answer', async () => {
    handler = answer('```json\n{"intent":"report_issue"}\n```');
    const out = await askJson('Classify.', (d) => typeof d.intent === 'string');
    expect(out).toEqual({ data: { intent: 'report_issue' }, aiUnavailable: false });
  });

  test('askJson falls back to rules when the server is down', async () => {
    process.env.AI_BASE_URL = 'http://127.0.0.1:1/v1';
    const out = await askJson('Classify.', (d) => typeof d.intent === 'string');
    expect(out).toEqual({ data: null, aiUnavailable: true });
  });
});
