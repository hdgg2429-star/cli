// Subagent E2E: every Phase-1 path through the REAL user composition root —
// initHermes() → processTask() → real routing → real Brain → real AgentLoop →
// real CodingSkill → delegate_subagent → real subagent runner → real tools.
// No injected Brain anywhere.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { initHermes, processTask, subagentManager } from "../hermes.js";

await initHermes();

function makeSeqCallAI(sequence) {
  let i = 0;
  return async (messages, opts = {}) => {
    const s = sequence[Math.min(i++, sequence.length - 1)];
    await new Promise((r) => setTimeout(r, 2));
    if (opts.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return { content: s.content ?? "", toolCalls: s.toolCalls ?? [] };
  };
}

const PLAN = {
  understanding: "t",
  skill: "coding",
  confidence: 95,
  steps: [],
  toolsNeeded: [],
  contextRequired: [],
  estimatedComplexity: "simple",
};
const planTurn = () => ({ content: JSON.stringify(PLAN) });

let fx;
let ledgerMark;

beforeEach(async () => {
  fx = await makeCliFixture();
  ledgerMark = subagentManager.getLedger().length;
});
afterEach(async () => {
  if (fx) await fx.cleanup();
});

async function makeCliFixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "hermes-sub-cli-"));
  await fs.writeFile(
    path.join(dir, "calc.js"),
    `function add(a, b) { return a - b; }\nmodule.exports = { add };\n`,
  );
  await fs.writeFile(
    path.join(dir, "calc.test.js"),
    `const assert = require("assert");\nconst { add } = require("./calc");\nassert.strictEqual(add(2, 2), 4);\nconsole.log("TESTS PASSED");\n`,
  );
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "sub-cli-fix", scripts: { test: "node calc.test.js" } }),
  );
  return {
    dir,
    project: { name: "sub-cli-fix", path: dir },
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
    read: (f) => fs.readFile(path.join(dir, f), "utf-8"),
  };
}

function newDelegations() {
  return subagentManager.getLedger().slice(ledgerMark);
}

test("delegation infrastructure is live after initHermes", () => {
  assert.ok(subagentManager.registry.has("explorer"));
  assert.ok(subagentManager.registry.has("tester"));
  assert.ok(subagentManager.registry.has("coder"));
  assert.ok(subagentManager.registry.has("reviewer"));
});

test("CLI path: main → Explorer → structured findings (read-only)", async () => {
  const callAI = makeSeqCallAI([
    planTurn(),
    // main coding turn: delegate the investigation
    { toolCalls: [{ id: "d0", name: "delegate_subagent", args: { agent: "explorer", task: "Locate where add() is defined and describe what it currently does." } }] },
    // explorer investigates with REAL tools
    { toolCalls: [{ id: "e0", name: "search_files", args: { query: "function add" } }] },
    { content: "# Investigation\n## Findings\n- FACT: add is defined in calc.js\n- WARNING: it subtracts instead of adding\n## Recommendation\nSwitch the operator to +." },
    // main wraps up
    { content: "# Explored\nInvestigation found the target in calc.js." },
  ]);
  const before = await fx.read("calc.js");
  const res = await processTask("investigate how the add function works in calc.js", {
    project: fx.project,
    callAI,
    useAgentLoop: true,
    trustLevel: 2,
  });
  assert.equal(res.incomplete, false);
  assert.equal(res.verified, false); // informational result — nothing state-changing
  assert.equal(await fx.read("calc.js"), before);

  const delegations = newDelegations();
  assert.equal(delegations.length, 1);
  assert.equal(delegations[0].agent, "explorer");
  assert.equal(delegations[0].ok, true);
  assert.equal(delegations[0].toolCalls, 1);
});

test("CLI path: main → Coder → fix lands, main verifies independently", async () => {
  const callAI = makeSeqCallAI([
    planTurn(),
    { toolCalls: [{ id: "d0", name: "delegate_subagent", args: { agent: "coder", task: "Fix add() in calc.js so it returns a + b instead of a - b." } }] },
    // coder reads, edits, reads back (self-verification)
    { toolCalls: [{ id: "c0", name: "modify_file", args: { path: "calc.js", from: "return a - b;", to: "return a + b;" } }] },
    { toolCalls: [{ id: "c1", name: "read_file", args: { path: "calc.js" } }] },
    { content: "# Fixed\n## Steps\n- edited calc.js operator\n- read back confirmed\n## Findings\n- INFO: change verified by read-back" },
    // coding skill closes its loop after the delegation returns
    { content: "Delegated coder reports the fix landed; verifying independently now." },
    // main must still validate the delegated mutation itself
    planTurn(),
    { toolCalls: [{ id: "m0", name: "execute_command", args: { command: "npm test" } }] },
    { content: "# Done\nCoder fixed calc.js and npm test passes." },
  ]);
  const res = await processTask("fix the add function in calc.js", {
    project: fx.project,
    callAI,
    useAgentLoop: true,
    trustLevel: 2,
  });
  assert.equal(res.incomplete, false);
  // The parent DEMANDED its own validation after the delegated mutation
  // (iteration 1) and then independently re-ran npm test (iteration 2).
  // This is the Definition-of-Done chain: Delegate → Real Tools →
  // Structured Result → Main Agent → Verification.
  assert.ok(
    res.iterations >= 2,
    "parent must replan to validate the delegated mutation",
  );
  assert.ok(
    res.history.some(
      (h) =>
        h.phase === "verify" &&
        JSON.stringify(h.data).includes("never verified afterward"),
    ),
    "observer must demand validation after the delegated mutation",
  );
  assert.match(await fx.read("calc.js"), /a \+ b/);

  const delegations = newDelegations();
  assert.equal(delegations.length, 1);
  assert.equal(delegations[0].agent, "coder");
  assert.equal(delegations[0].changed, true);
  assert.equal(delegations[0].verified, true);
});

test("CLI path: main → Tester → failing tests reported as captured evidence", async () => {
  const callAI = makeSeqCallAI([
    planTurn(),
    { toolCalls: [{ id: "d0", name: "delegate_subagent", args: { agent: "tester", task: "Run npm test and report whether it passes, with the failing assertion." } }] },
    { toolCalls: [{ id: "t0", name: "execute_command", args: { command: "npm test" } }] },
    { content: "# Test run\n## Findings\n- RESULT: npm test → exit 1: assertion failed\n- CRITICAL: add(2,2) returned 0\n## Recommendation\nCheck the operator in calc.js." },
    { content: "# Status\nTests currently fail: add(2,2) returns 0." },
  ]);
  const res = await processTask("test the add function in calc.js and report whether it passes", {
    project: fx.project,
    callAI,
    useAgentLoop: true,
    trustLevel: 2,
  });
  assert.equal(res.incomplete, false);

  const delegations = newDelegations();
  assert.equal(delegations.length, 1);
  assert.equal(delegations[0].agent, "tester");
  assert.equal(delegations[0].verified, true); // command outcomes were captured
  // The bug is untouched — Tester never mutates.
  assert.match(await fx.read("calc.js"), /a - b/);
});

test("CLI path: main → Reviewer → verdict grounded in a real file read", async () => {
  // Pre-fix the file so there IS a good change to review.
  await fs.writeFile(
    path.join(fx.dir, "calc.js"),
    `function add(a, b) { return a + b; }\nmodule.exports = { add };\n`,
  );
  const callAI = makeSeqCallAI([
    planTurn(),
    { toolCalls: [{ id: "d0", name: "delegate_subagent", args: { agent: "reviewer", task: "Review calc.js: add() was changed from subtraction to addition. Is it correct?" } }] },
    { toolCalls: [{ id: "r0", name: "read_file", args: { path: "calc.js" } }] },
    { content: "# Review verdict: PASS\n## Findings\n- VERDICT: pass — add returns a + b and exports match usage\n## Recommendation" },
    { content: "# Reviewed\nThe change passes review." },
  ]);
  const res = await processTask("review the add function in calc.js", {
    project: fx.project,
    callAI,
    useAgentLoop: true,
    trustLevel: 2,
  });
  assert.equal(res.incomplete, false);

  const delegations = newDelegations();
  assert.equal(delegations.length, 1);
  assert.equal(delegations[0].agent, "reviewer");
  assert.equal(delegations[0].ok, true);
  assert.equal(delegations[0].changed, false);
});

test("CLI path: trust level 1 demotes Coder to suggest-only — nothing changes", async () => {
  const callAI = makeSeqCallAI([
    planTurn(),
    { toolCalls: [{ id: "d0", name: "delegate_subagent", args: { agent: "coder", task: "Fix add() in calc.js so it returns a + b." } }] },
    // coder asks for the edit — context stripped it, so it is blocked
    { toolCalls: [{ id: "c0", name: "modify_file", args: { path: "calc.js", from: "return a - b;", to: "return a + b;" } }] },
    { content: "# Blocked\n## Findings\n- CRITICAL: running in suggest-only mode; edit denied\n## Recommendation\nApply manually: change 'a - b' to 'a + b'." },
    { content: "# Suggestion\nI suggest changing 'return a - b;' to 'return a + b;' in calc.js." },
  ]);
  const res = await processTask("fix the add function in calc.js", {
    project: fx.project,
    callAI,
    useAgentLoop: true,
    trustLevel: 1,
  });
  assert.equal(res.incomplete, false);
  // THE critical assertion: the bug survives a delegated "fix" at trust 1.
  assert.match(await fx.read("calc.js"), /a - b/);

  const delegations = newDelegations();
  assert.equal(delegations.length, 1);
  assert.equal(delegations[0].agent, "coder");
  assert.equal(delegations[0].incomplete, true);
  assert.equal(delegations[0].verified, false);
});
