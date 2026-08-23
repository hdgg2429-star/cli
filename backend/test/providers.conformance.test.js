// Provider conformance suite — every supported provider must satisfy the
// same contract for text, tool calling, errors, timeout, abort, fallback.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  createRouter,
  ProviderError,
  GeminiProvider,
  OpenAICompatibleProvider,
  OpenRouterProvider,
} from "../aiProviders.js";

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = realFetch;
});

// ---------- shared helpers ----------
const okJson = (body) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const errJson = (status, text) => new Response(text, { status });
const chatChoices = (messages) => ({
  id: "chatcmpl-test",
  object: "chat.completion",
  choices: messages.map((m, i) => ({
    index: i,
    message: m,
    finish_reason: m.tool_calls ? "tool_calls" : "stop",
  })),
});
const sseResponse = (chunks) => {
  const enc = new TextEncoder();
  const lines = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(enc.encode(lines));
      c.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
};

function mockFetch(fn) {
  globalThis.fetch = fn;
}

// ---------- OpenAI-compatible (OpenAI / B.AI / OpenCode Zen share the impl) ----------
function openAiEnv(overrides = {}) {
  return {
    OPENAI_API_KEY: "k",
    OPENAI_BASE_URL: "https://fake.test/v1",
    OPENAI_MODEL: "m1",
    OPENAI_FALLBACK_MODELS: "",
    ...overrides,
  };
}

test("conformance/openai: basic text response", async () => {
  const p = new OpenAICompatibleProvider(openAiEnv());
  mockFetch(async () => okJson(chatChoices([{ role: "assistant", content: "hello world" }])));
  const out = await p.generate([{ role: "user", content: "hi" }], {}, 5000);
  assert.equal(out.content, "hello world");
  assert.equal(out.toolCalls.length, 0);
});

test("conformance/openai: single tool call", async () => {
  const p = new OpenAICompatibleProvider(openAiEnv());
  mockFetch(async () =>
    okJson(
      chatChoices([{
        role: "assistant",
        content: "",
        tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: JSON.stringify({ path: "a.txt" }) } }],
      }]),
    ),
  );
  const out = await p.generate([{ role: "user", content: "read it" }], { toolCalling: true, tools: [{ type: "function", function: { name: "read_file" } }] }, 5000);
  assert.equal(out.toolCalls.length, 1);
  assert.equal(out.toolCalls[0].name, "read_file");
  assert.equal(out.toolCalls[0].args.path, "a.txt");
});

test("conformance/openai: multiple tool calls in one turn", async () => {
  const p = new OpenAICompatibleProvider(openAiEnv());
  mockFetch(async () =>
    okJson(
      chatChoices([{
        role: "assistant",
        content: "",
        tool_calls: [
          { id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"a.txt"}' } },
          { id: "c2", type: "function", function: { name: "search_files", arguments: '{"query":"hello"}' } },
        ],
      }]),
    ),
  );
  const out = await p.generate([{ role: "user", content: "hi" }], { toolCalling: true, tools: [] }, 5000);
  assert.equal(out.toolCalls.length, 2);
  assert.equal(out.toolCalls[1].name, "search_files");
});

test("conformance/openai: malformed tool args produce raw field, no crash", async () => {
  const p = new OpenAICompatibleProvider(openAiEnv());
  mockFetch(async () =>
    okJson(
      chatChoices([{
        role: "assistant",
        content: "",
        tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: "{broken" } }],
      }]),
    ),
  );
  const out = await p.generate([{ role: "user", content: "hi" }], { toolCalling: true, tools: [] }, 5000);
  assert.equal(out.toolCalls[0].args.raw, "{broken");
});

test("conformance/openai: invalid response (empty message) throws ProviderError", async () => {
  const p = new OpenAICompatibleProvider(openAiEnv());
  mockFetch(async () => okJson({ choices: [{ message: {}, finish_reason: "stop" }] }));
  await assert.rejects(() => p.generate([{ role: "user", content: "hi" }], {}, 5000), (e) => e instanceof ProviderError);
});

test("conformance/openai: 5xx surfaces as ProviderError with server code", async () => {
  const p = new OpenAICompatibleProvider(openAiEnv());
  mockFetch(async () => errJson(500, "internal server error"));
  const err = await p.generate([{ role: "user", content: "hi" }], {}, 5000).catch((e) => e);
  assert.ok(err instanceof ProviderError);
  assert.equal(err.code, "server");
});

test("conformance/openai: 429 retries once and can succeed on retry", async () => {
  const p = new OpenAICompatibleProvider(openAiEnv());
  let calls = 0;
  mockFetch(async () => {
    calls++;
    if (calls === 1) return errJson(429, "rate limit exceeded");
    return okJson(chatChoices([{ role: "assistant", content: "recovered" }]));
  });
  const out = await p.generate([{ role: "user", content: "hi" }], {}, 5000);
  assert.equal(out.content, "recovered");
  assert.equal(calls, 2);
});

test("conformance/openai: request timeout surfaces as ProviderError", async () => {
  const p = new OpenAICompatibleProvider(openAiEnv());
  mockFetch(() => new Promise((resolve) => setTimeout(() => resolve(okJson(chatChoices([{ role: "assistant", content: "late" }]))), 400)));
  await assert.rejects(() => p.generate([{ role: "user", content: "hi" }], {}, 50), (e) => e instanceof ProviderError);
}, 5000);

test("conformance/openai: abort signal rejects as code=aborted, not retried", async () => {
  const p = new OpenAICompatibleProvider(openAiEnv());
  mockFetch((_, opts) =>
    new Promise((_, reject) => {
      if (opts.signal?.aborted) return reject(new DOMException("aborted", "AbortError"));
      opts.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }),
  );
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 20);
  const err = await p.generate([{ role: "user", content: "hi" }], { signal: ac.signal }, 5000).catch((e) => e);
  assert.ok(err instanceof ProviderError);
  assert.equal(err.code, "aborted");
  assert.equal(err.retryable, false);
});

test("conformance/openai: streaming yields tokens", async () => {
  const p = new OpenAICompatibleProvider(openAiEnv());
  mockFetch(async () =>
    sseResponse([
      { choices: [{ delta: { content: "hel" } }] },
      { choices: [{ delta: { content: "lo" } }] },
    ]),
  );
  const tokens = [];
  for await (const chunk of p.generateStream([{ role: "user", content: "hi" }], {}, 5000)) {
    if (chunk.token) tokens.push(chunk.token);
  }
  assert.equal(tokens.join(""), "hello");
});

// ---------- Gemini (stubbed client, not fetch) ----------
function fakeGeminiResponse(parts, finishReason = "STOP") {
  return { candidates: [{ content: { parts }, finishReason }] };
}

test("conformance/gemini: basic text", async () => {
  const p = new GeminiProvider({ GEMINI_API_KEY: "k", GEMINI_MODEL: "gemini-test" });
  // Stub the underlying GoogleGenAI client
  let capturedConfig = null;
  p.client = {
    models: {
      async generateContent({ model, contents, config }) {
        capturedConfig = config;
        assert.ok(model);
        assert.ok(Array.isArray(contents));
        return fakeGeminiResponse([{ text: "gemini hello" }]);
      },
    },
  };
  const out = await p.generate([{ role: "user", content: "hi" }], {}, 5000);
  assert.equal(out.content, "gemini hello");
  assert.equal(out.toolCalls.length, 0);
  assert.ok(capturedConfig);
});

test("conformance/gemini: tool call parts are normalized", async () => {
  const p = new GeminiProvider({ GEMINI_API_KEY: "k" });
  p.client = {
    models: {
      async generateContent() {
        return fakeGeminiResponse([
          { text: "" },
          { functionCall: { name: "read_file", args: { path: "b.js" } } },
        ]);
      },
    },
  };
  const out = await p.generate(
    [{ role: "user", content: "hi" }],
    { toolCalling: true, tools: [{ type: "function", function: { name: "read_file" } }] },
    5000,
  );
  assert.equal(out.toolCalls[0].name, "read_file");
  assert.equal(out.toolCalls[0].args.path, "b.js");
});

test("conformance/gemini: empty candidates throws ProviderError empty (retryable)", async () => {
  const p = new GeminiProvider({ GEMINI_API_KEY: "k" });
  p.client = { models: { async generateContent() { return { candidates: [] }; } } };
  await assert.rejects(() => p.generate([{ role: "user", content: "hi" }], {}, 5000), (e) => e instanceof ProviderError && e.code === "empty");
});

test("conformance/gemini: MAX_TOKENS maps to bad_request, not retried as server", async () => {
  const p = new GeminiProvider({ GEMINI_API_KEY: "k" });
  p.client = {
    models: {
      async generateContent() {
        return fakeGeminiResponse([{ text: "partial" }], "MAX_TOKENS");
      },
    },
  };
  const err = await p.generate([{ role: "user", content: "hi" }], {}, 5000).catch((e) => e);
  assert.equal(err.code, "bad_request");
});

test("conformance/gemini: abortSignal is forwarded in config", async () => {
  const p = new GeminiProvider({ GEMINI_API_KEY: "k" });
  const ac = new AbortController();
  let seenSignal = "not-captured";
  p.client = {
    models: {
      async generateContent({ config }) {
        seenSignal = config.abortSignal;
        // Respect abort immediately
        if (seenSignal?.aborted) throw new DOMException("aborted", "AbortError");
        return fakeGeminiResponse([{ text: "ok" }]);
      },
    },
  };
  ac.abort();
  const err = await p.generate([{ role: "user", content: "hi" }], { signal: ac.signal }, 5000).catch((e) => e);
  // Either the provider maps AbortError -> code aborted, or the stub threw
  assert.ok(err instanceof ProviderError);
  assert.equal(err.code, "aborted");
  assert.equal(seenSignal, ac.signal);
});

test("conformance/gemini: 429 maps to rate_limit and is retryable once then succeeds", async () => {
  const p = new GeminiProvider({ GEMINI_API_KEY: "k" });
  let calls = 0;
  p.client = {
    models: {
      async generateContent() {
        calls++;
        if (calls === 1) {
          const e = new Error("rate limit exceeded");
          e.status = 429;
          throw e;
        }
        return fakeGeminiResponse([{ text: "recovered" }]);
      },
    },
  };
  const out = await p.generate([{ role: "user", content: "hi" }], {}, 5000);
  assert.equal(out.content, "recovered");
  assert.equal(calls, 2);
});

// ---------- OpenRouter ----------
test("conformance/openrouter: basic text via fetch", async () => {
  const p = new OpenRouterProvider({ OPENROUTER_API_KEY: "k", OPENROUTER_MODEL: "mX" });
  mockFetch(async () =>
    okJson({ choices: [{ message: { content: "or hello" }, finish_reason: "stop" }] }),
  );
  const out = await p.generate([{ role: "user", content: "hi" }], {}, 5000);
  assert.equal(out.content, "or hello");
});

test("conformance/openrouter: abort is not retried, surfaces as aborted", async () => {
  const p = new OpenRouterProvider({ OPENROUTER_API_KEY: "k" });
  mockFetch((_, opts) =>
    new Promise((_, reject) => {
      opts.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }),
  );
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 10);
  const err = await p.generate([{ role: "user", content: "hi" }], { signal: ac.signal }, 5000).catch((e) => e);
  assert.equal(err.code, "aborted");
});

// ---------- Router fallback contract ----------
test("conformance/router: rate_limit falls through to next provider", async () => {
  const a = {
    id: "a",
    label: "A",
    model: "a1",
    supportsVision: true,
    isAvailable: () => ({ available: true, reason: "" }),
    async generate() { throw new ProviderError("rate_limit", "slow down", { retryable: true, provider: "A", model: "a1" }); },
  };
  const b = {
    id: "b",
    label: "B",
    model: "b1",
    supportsVision: true,
    isAvailable: () => ({ available: true, reason: "" }),
    async generate() { return { content: "from B", toolCalls: [] }; },
  };
  const router = createRouter({ AI_PROVIDER: "a", AI_FALLBACK_PROVIDER: "b" }, { providers: { a, b } });
  const out = await router.generate([{ role: "user", content: "hi" }]);
  assert.equal(out.content, "from B");
});

test("conformance/router: auth never falls through (config problem)", async () => {
  const a = {
    id: "a",
    label: "A",
    model: "a1",
    supportsVision: true,
    isAvailable: () => ({ available: true, reason: "" }),
    async generate() { throw new ProviderError("auth", "bad key", { provider: "A" }); },
  };
  let bCalled = false;
  const b = {
    id: "b",
    label: "B",
    model: "b1",
    supportsVision: true,
    isAvailable: () => ({ available: true, reason: "" }),
    async generate() { bCalled = true; return { content: "x", toolCalls: [] }; },
  };
  const router = createRouter({ AI_PROVIDER: "a", AI_FALLBACK_PROVIDER: "b" }, { providers: { a, b } });
  await assert.rejects(() => router.generate([{ role: "user", content: "hi" }]));
  assert.equal(bCalled, false);
});

test("conformance/router: aborted never falls through", async () => {
  const a = {
    id: "a",
    label: "A",
    model: "a1",
    supportsVision: true,
    isAvailable: () => ({ available: true, reason: "" }),
    async generate() { throw new ProviderError("aborted", "cancelled", { retryable: false, provider: "A" }); },
  };
  let bCalled = false;
  const b = {
    id: "b",
    label: "B",
    model: "b1",
    supportsVision: true,
    isAvailable: () => ({ available: true, reason: "" }),
    async generate() { bCalled = true; return { content: "x", toolCalls: [] }; },
  };
  const router = createRouter({ AI_PROVIDER: "a", AI_FALLBACK_PROVIDER: "b" }, { providers: { a, b } });
  await assert.rejects(() => router.generate([{ role: "user", content: "hi" }]));
  assert.equal(bCalled, false);
});
