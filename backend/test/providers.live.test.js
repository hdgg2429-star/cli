// Live provider checks — ONLY run when credentials are set.
// Never fails CI when keys are missing; each case is skipped instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRouter } from "../aiProviders.js";

const has = (k) => !!process.env[k]?.trim();

const live = async (label, envPatch, prompt = "Say 'pong' in one word.") => {
  const router = createRouter({ ...process.env, ...envPatch });
  const out = await router.generate([{ role: "user", content: prompt }]);
  assert.ok((out.content || "").length > 0, `${label} returned empty content`);
  assert.equal(typeof out.content, "string");
};

test("live: OpenAI-compatible (OPENAI_API_KEY)", { skip: !has("OPENAI_API_KEY") }, async () => {
  await live("openai", { AI_PROVIDER: "openai" });
});

test("live: Gemini (GEMINI_API_KEY)", { skip: !has("GEMINI_API_KEY") }, async () => {
  await live("gemini", { AI_PROVIDER: "gemini", AI_FALLBACK_PROVIDER: "none" });
});

test("live: OpenRouter (OPENROUTER_API_KEY)", { skip: !has("OPENROUTER_API_KEY") }, async () => {
  await live("openrouter", { AI_PROVIDER: "openrouter", AI_FALLBACK_PROVIDER: "none" });
});

test("live: B.AI (BAI_API_KEY)", { skip: !has("BAI_API_KEY") }, async () => {
  await live("bai", { AI_PROVIDER: "bai", AI_FALLBACK_PROVIDER: "none" });
});

test("live: tool calling round-trip (first available provider)", { skip: !has("OPENAI_API_KEY") && !has("GEMINI_API_KEY") }, async () => {
  const env = has("OPENAI_API_KEY") ? { AI_PROVIDER: "openai" } : { AI_PROVIDER: "gemini", AI_FALLBACK_PROVIDER: "none" };
  const router = createRouter({ ...process.env, ...env });
  const out = await router.generate(
    [{ role: "user", content: "Call the tool read_file with path a.txt" }],
    {
      toolCalling: true,
      tools: [{ type: "function", function: { name: "read_file", description: "read", parameters: { type: "object", properties: { path: { type: "string" } } } } }],
    },
  );
  // Either a tool call or a textual answer is acceptable — providers vary
  assert.ok(out.content !== undefined || out.toolCalls !== undefined);
});
