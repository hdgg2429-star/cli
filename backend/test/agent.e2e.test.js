// End-to-end AgentLoop tests: scripted model behavior driving REAL tools
// (filesystem + child processes) against a REAL fixture project.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { AgentLoop } from "../agent.js";
import { executeTool, registerBuiltinTools } from "../tools/index.js";

registerBuiltinTools();

let dir;
let project;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "hermes-e2e-"));
  // Tiny node project with a deliberately buggy add()
  await fs.writeFile(
    path.join(dir, "calc.js"),
    `function add(a, b) { return a - b; }\nmodule.exports = { add };\n`,
  );
  await fs.writeFile(
    path.join(dir, "calc.test.js"),
    // Multiple cases so plausible-but-wrong fixes (a*b, a/b...) still fail
    `const assert = require("assert");\nconst { add } = require("./calc");\nassert.strictEqual(add(2, 2), 4);\nassert.strictEqual(add(2, 3), 5);\nassert.strictEqual(add(10, -4), 6);\nconsole.log("ALL TESTS PASSED");\n`,
  );
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fixture", scripts: { test: "node calc.test.js" } }),
  );
  project = { name: "fixture", path: dir };
});

afterEach(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

const GOOD_EDIT = {
  tool: "modify_file",
  args: {
    path: "calc.js",
    from: "return a - b;",
    to: "return a + b;",
  },
};
const BAD_EDIT = {
  tool: "modify_file",
  args: {
    path: "calc.js",
    from: "return a - b;",
    to: "return a * b;", // wrong fix — test still fails
  },
};
const RUN_TESTS = { tool: "execute_command", args: { command: "npm test" } };

// Builds a BrainClass whose execute() performs scripted REAL tool calls and
// returns results shaped exactly like CodingSkill's. The step cursor lives in
// the closure because AgentLoop instantiates a fresh Brain per iteration.
function scriptBrain(steps) {
  let i = 0;
  return class ScriptedBrain {
    async plan() {
      const s = steps[Math.min(i, steps.length - 1)];
      return s.plan || { understanding: "t", skill: "coding", confidence: 90 };
    }
    async execute(_plan, _task, { signal } = {}) {
      const s = steps[Math.min(i++, steps.length - 1)];
      if (s.hangUntilAborted) {
        await new Promise((_, reject) =>
          signal?.addEventListener("abort", () => reject(new Error("Request aborted"))),
        );
      }
      const toolRuns = [];
      for (const c of s.toolCalls || []) {
        toolRuns.push(await executeTool(c.tool, c.args, { project, ctx: { project, signal } }));
      }
      return {
        answer: s.answer,
        steps: [],
        findings: [],
        skill: "coding",
        toolRuns,
        _strategy: { requireValidationAfterMutation: true, validators: ["test", "diff", "readback"] },
        _skillName: "coding",
      };
    }
  };
}

const runLoop = async (steps, opts = {}) => {
  const loop = new AgentLoop({
    callAI: async () => ({}),
    project,
    BrainClass: scriptBrain(steps),
  });
  return loop.run("fix the add function", opts);
};

test("E2E: successful fix — edit + passing tests finish verified in one iteration", async () => {
  const res = await runLoop([
    { answer: "# Fixed\nUpdated calc.js with the correct operator.", toolCalls: [GOOD_EDIT, RUN_TESTS] },
  ]);
  assert.equal(res.incomplete, false);
  assert.equal(res.verified, true);
  assert.equal(res.iterations, 1);
  const calc = await fs.readFile(path.join(dir, "calc.js"), "utf-8");
  assert.match(calc, /a \+ b/);
});

test("E2E: failing tests force replan; fixed on second attempt", async () => {
  const res = await runLoop([
    { answer: "# Attempt", toolCalls: [BAD_EDIT, RUN_TESTS] }, // wrong fix -> tests fail
    // Corrective edit must target the content the BAD edit actually wrote
    {
      answer: "# Fixed now",
      toolCalls: [
        { tool: "modify_file", args: { path: "calc.js", from: "return a * b;", to: "return a + b;" } },
        RUN_TESTS,
      ],
    },
  ]);
  assert.equal(res.incomplete, false);
  assert.equal(res.verified, true);
  assert.equal(res.iterations, 2);
  assert.match(await fs.readFile(path.join(dir, "calc.js"), "utf-8"), /a \+ b/);
});

test("E2E: wrong-file modification is caught by failing tests", async () => {
  const res = await runLoop([
    {
      answer: "# I fixed the bug",
      toolCalls: [
        { tool: "modify_file", args: { path: "package.json", from: '"name":"fixture"', to: '"name":"fixture-edited"' } },
        RUN_TESTS,
      ],
    },
    { answer: "# Actually fixed", toolCalls: [GOOD_EDIT, RUN_TESTS] },
  ]);
  assert.equal(res.verified, true);
  assert.equal(res.iterations, 2);
  // package.json was collateral damage but the actual bug got fixed
  const pkg = JSON.parse(await fs.readFile(path.join(dir, "package.json"), "utf-8"));
  assert.equal(pkg.name, "fixture-edited");
});

test("E2E: mutation without validation demands evidence, then verifies on retry", async () => {
  const res = await runLoop([
    { // mutation (writes file) but no validation afterward
      answer: "Created notes.txt with the fix documentation.",
      toolCalls: [{ tool: "execute_command", args: { command: `node -e "require('fs').writeFileSync('notes.txt','v1')"` } }],
    },
    { // read-back AFTER the mutation satisfies the verification demand
      answer: "All work verified complete.",
      toolCalls: [
        { tool: "execute_command", args: { command: `node -e "require('fs').writeFileSync('notes.txt','v1')"` } },
        { tool: "read_file", args: { path: "notes.txt" } },
      ],
    },
  ]);
  assert.equal(res.incomplete, false);
  assert.equal(res.verified, true);
  assert.equal(res.iterations, 2);
  const notes = await fs.readFile(path.join(dir, "notes.txt"), "utf-8");
  assert.equal(notes, "v1");
});

test("E2E: history records plan/execute/verify phases per iteration", async () => {
  const res = await runLoop([
    { answer: "# Fixed\nUpdated calc.js with the correct operator.", toolCalls: [GOOD_EDIT, RUN_TESTS] },
  ]);
  const phases = res.history.map((h) => h.phase);
  assert.deepEqual(phases, ["plan", "execute", "verify"]);
});

test("E2E: repeated identical failure stops with no_useful_progress", async () => {
  const impossibleEdit = {
    tool: "modify_file",
    args: { path: "calc.js", from: "THIS SNIPPET DOES NOT EXIST", to: "x" },
  };
  const res = await runLoop([
    { answer: "trying", toolCalls: [impossibleEdit] },
    { answer: "trying again", toolCalls: [impossibleEdit] },
    { answer: "and again", toolCalls: [impossibleEdit] },
  ]);
  assert.equal(res.incomplete, true);
  assert.equal(res.stopReason, "no_useful_progress");
  assert.equal(res.verified, false);
  assert.ok(res.iterations <= 4);
});

test("E2E: external cancellation aborts the loop", async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(new Error("user cancelled")), 80);
  const res = await runLoop(
    [
      { hangUntilAborted: true, answer: "", toolCalls: [] },
      { answer: "never reached", toolCalls: [] },
    ],
    { maxIterations: 5, timeBudgetMs: 30000, signal: ac.signal },
  );
  assert.equal(res.stopReason, "cancelled");
  assert.equal(res.incomplete, true);
  assert.equal(res.verified, false);
});

test("E2E: time budget exceeded produces incomplete result", async () => {
  const res = await runLoop(
    [
      { hangUntilAborted: true, answer: "", toolCalls: [] },
    ],
    { timeBudgetMs: 250, maxIterations: 5 },
  );
  assert.equal(res.stopReason, "time_budget_exceeded");
  assert.equal(res.incomplete, true);
  assert.equal(res.verified, false);
});

test("E2E: multi-iteration flow with claim + validation finishes verified", async () => {
  const res = await runLoop([
    { answer: "exploring the project first", toolCalls: [{ tool: "scan_project", args: {} }] },
    { answer: "# Fixed\nUpdated calc.js with the correct operator.", toolCalls: [GOOD_EDIT, RUN_TESTS] },
  ]);
  assert.equal(res.incomplete, false);
  // First iteration is read-only exploration with a short answer -> done
  // (informational), so we accept either 1 or 2 iterations but require a
  // coherent history trail.
  assert.ok(res.iterations >= 1 && res.iterations <= 2);
  const phases = res.history.map((h) => h.phase);
  assert.ok(phases.includes("plan") && phases.includes("execute") && phases.includes("verify"));
});
