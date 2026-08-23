// End-to-end AgentLoop tests: scripted model behavior driving REAL tools
// (filesystem + child processes) against a REAL fixture project.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  makeFixture,
  makeLoop,
  GOOD_EDIT,
  BAD_EDIT,
  RUN_TESTS,
} from "./helpers/e2e-harness.js";

let fx;

beforeEach(async () => {
  fx = await makeFixture();
});

afterEach(async () => {
  if (fx) await fx.cleanup();
});

const runLoop = async (steps, opts = {}) =>
  makeLoop(fx.project, steps).run("fix the add function", opts);

test("E2E: successful fix — edit + passing tests finish verified in one iteration", async () => {
  const res = await runLoop([
    { answer: "# Fixed\nUpdated calc.js with the correct operator.", toolCalls: [GOOD_EDIT, RUN_TESTS] },
  ]);
  assert.equal(res.incomplete, false);
  assert.equal(res.verified, true);
  assert.equal(res.iterations, 1);
  assert.match(await fx.read("calc.js"), /a \+ b/);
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
  assert.match(await fx.read("calc.js"), /a \+ b/);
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
  const pkg = JSON.parse(await fx.read("package.json"));
  assert.equal(pkg.name, "fixture-edited");
});

test("E2E: mutation without validation demands evidence, then verifies on retry", async () => {
  const res = await runLoop([
    { // mutation (writes file) but answer makes no claim and no validation after
      answer: "Made an internal change.",
      toolCalls: [{ tool: "execute_command", args: { command: `node -e "require('fs').writeFileSync('notes.txt','v1')"` } }],
    },
    { // same mutation plus read-back satisfies the verification demand
      answer: "Made an internal change and confirmed it.",
      toolCalls: [
        { tool: "execute_command", args: { command: `node -e "require('fs').writeFileSync('notes.txt','v1')"` } },
        { tool: "read_file", args: { path: "notes.txt" } },
      ],
    },
  ]);
  assert.equal(res.incomplete, false);
  assert.equal(res.verified, true);
  assert.equal(res.iterations, 2);
  assert.equal(await fx.read("notes.txt"), "v1");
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
    [{ hangUntilAborted: true, answer: "", toolCalls: [] }],
    { timeBudgetMs: 250, maxIterations: 5 },
  );
  assert.equal(res.stopReason, "time_budget_exceeded");
  assert.equal(res.incomplete, true);
  assert.equal(res.verified, false);
});

test("E2E: history records plan/execute/verify phases per iteration", async () => {
  const res = await runLoop([
    { answer: "# Fixed\nUpdated calc.js with the correct operator.", toolCalls: [GOOD_EDIT, RUN_TESTS] },
  ]);
  assert.deepEqual(res.history.map((h) => h.phase), ["plan", "execute", "verify"]);
});
