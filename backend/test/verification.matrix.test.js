// CONTRACT SUITE: per-skill verification strategies.
// This matrix IS the contract for "when is a task done vs verified vs replan".
// Strategies come from the REAL skill classes, not copies.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { AgentLoop } from "../agent.js";
import { BaseSkill } from "../skills/base.js";
import { CodingSkill } from "../skills/coding.js";
import { DebuggingSkill } from "../skills/debugging.js";

let dir;
let project;
let agent;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "hermes-matrix-"));
  await fs.writeFile(path.join(dir, "a.js"), "x\n");
  project = { name: "m", path: dir };
  agent = new AgentLoop({ callAI: async () => ({}), project });
});
afterEach(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

const obs = (answer, toolRuns, strategy) =>
  agent.observe({ answer, toolRuns, _strategy: strategy });

test("matrix row: Coding + mutation + validation -> done VERIFIED", async () => {
  const o = await obs(
    "# Fixed",
    [
      { tool: "modify_file", ok: true, changed: true, verified: true, validation: true, args: { path: "a.js" } },
      { tool: "execute_command", ok: true, validation: true, exitCode: 0, args: { command: "npm test" } },
    ],
    CodingSkill.verificationStrategy,
  );
  assert.equal(o.done, true);
  assert.equal(o.verified, true);
});

test("matrix row: Coding + mutation only -> REPLAN", async () => {
  const o = await obs(
    "# Changed stuff",
    [{ tool: "modify_file", ok: true, changed: true, verified: true, validation: false, args: { path: "a.js" } }],
    CodingSkill.verificationStrategy,
  );
  assert.equal(o.done, false);
  assert.equal(o.verified, false);
  assert.match(o.reason, /never verified/i);
});

test("matrix row: Coding + no mutation + no validation (read-only evidence) -> done UNVERIFIED", async () => {
  const o = await obs(
    "Here is my analysis of the module structure in detail.",
    [{ tool: "scan_project", ok: true, changed: false, validation: true, verified: true, args: {} }],
    CodingSkill.verificationStrategy,
  );
  assert.equal(o.done, true);
  assert.equal(o.verified, false); // informational answers are never 'verified'
});

test("matrix row: Debugging + mutation + test -> done VERIFIED", async () => {
  const o = await obs(
    "# Diagnosed and fixed",
    [
      { tool: "modify_file", ok: true, changed: true, verified: true, validation: true, args: { path: "a.js" } },
      { tool: "execute_command", ok: true, validation: true, exitCode: 0, args: { command: "node run.test.js" } },
    ],
    DebuggingSkill.verificationStrategy,
  );
  assert.equal(o.done, true);
  assert.equal(o.verified, true);
});

test("matrix row: Debugging + mutation without test -> REPLAN (repro/test required)", async () => {
  const o = await obs(
    "# Applied fix",
    [{ tool: "modify_file", ok: true, changed: true, verified: true, validation: false, args: { path: "a.js" } }],
    DebuggingSkill.verificationStrategy,
  );
  assert.equal(o.done, false);
  assert.equal(o.verified, false);
});

test("matrix row: Base skill + no mutation + answer -> done UNVERIFIED", async () => {
  const o = await obs(
    "A perfectly reasonable informational response for the user's question.",
    [],
    BaseSkill.verificationStrategy,
  );
  assert.equal(o.done, true);
  assert.equal(o.verified, false);
});

test("matrix row: strategy opt-out (requireValidationAfterMutation:false) + mutation -> done UNVERIFIED", async () => {
  const o = await obs(
    "# Did the thing",
    [{ tool: "modify_file", ok: true, changed: true, verified: true, validation: false, args: { path: "a.js" } }],
    { requireValidationAfterMutation: false, validators: [] },
  );
  assert.equal(o.done, true);
  assert.equal(o.verified, false);
  assert.ok(o.note);
});

test("matrix row: missing strategy falls back to SAFE default (replan on unvalidated mutation)", async () => {
  const o = await agent.observe({
    answer: "# Did the thing",
    toolRuns: [{ tool: "modify_file", ok: true, changed: true, verified: true, validation: false, args: { path: "a.js" } }],
    // no _strategy at all
  });
  assert.equal(o.done, false);
  assert.equal(o.verified, false);
});

// ---- Relevance contract (modify A / inspect B) ----
test("relevance: inspecting an UNRELATED file after edit does not verify", async () => {
  const o = await obs(
    "# Done",
    [
      { tool: "modify_file", ok: true, changed: true, verified: true, validation: false, args: { path: "a.js" } },
      { tool: "read_file", ok: true, changed: false, validation: true, verified: true, args: { path: "other.js" } },
    ],
    CodingSkill.verificationStrategy,
  );
  assert.equal(o.done, false);
  assert.match(o.reason, /unrelated/i);
});

test("relevance: reading back THE MODIFIED file verifies", async () => {
  const o = await obs(
    "# Done",
    [
      { tool: "modify_file", ok: true, changed: true, verified: true, validation: false, args: { path: "a.js" } },
      { tool: "read_file", ok: true, changed: false, validation: true, verified: true, args: { path: "a.js" } },
    ],
    CodingSkill.verificationStrategy,
  );
  assert.equal(o.done, true);
  assert.equal(o.verified, true);
});

test("relevance: project-wide command validation counts even with path mutations", async () => {
  const o = await obs(
    "# Done",
    [
      { tool: "modify_file", ok: true, changed: true, verified: true, validation: false, args: { path: "a.js" } },
      { tool: "execute_command", ok: true, validation: true, exitCode: 0, args: { command: "npm test" } },
      { tool: "read_file", ok: true, changed: false, validation: true, verified: true, args: { path: "whatever.txt" } },
    ],
    CodingSkill.verificationStrategy,
  );
  assert.equal(o.done, true);
  assert.equal(o.verified, true);
});
