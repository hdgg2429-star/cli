// CLI/runtime integration: real routing → real Brain → real AgentLoop → real tools.
// No injected Brain, no direct AgentLoop — the path a user actually hits.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { initHermes, processTask } from "../hermes.js";
import { formatThoughtStamp } from "../../cli/tui.js";

await initHermes();

function makeSeqCallAI(sequence) {
  let i = 0;
  return async (messages, opts = {}) => {
    const s = sequence[Math.min(i++, sequence.length - 1)];
    // tiny delay to exercise abort/timing paths
    await new Promise((r) => setTimeout(r, 2));
    if (opts.signal?.aborted) throw new DOMException("aborted", "AbortError");
    return { content: s.content ?? "", toolCalls: s.toolCalls ?? [] };
  };
}

let dir;
let project;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "hermes-cli-"));
  await fs.writeFile(
    path.join(dir, "calc.js"),
    "function add(a,b){return a - b;}\nmodule.exports={add};\n",
  );
  await fs.writeFile(
    path.join(dir, "calc.test.js"),
    'const assert=require("assert");const {add}=require("./calc");assert.strictEqual(add(2,2),4);assert.strictEqual(add(2,3),5);\n',
  );
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "cli-fix", scripts: { test: "node calc.test.js" } }),
  );
  project = { name: "cli-fix", path: dir };
});
afterEach(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

test("CLI path: simple greeting uses direct Brain (no AgentLoop iterations)", async () => {
  const callAI = makeSeqCallAI([
    {
      content: JSON.stringify({
        understanding: "greeting",
        skill: "general",
        confidence: 100,
        steps: [],
        toolsNeeded: [],
        contextRequired: [],
        estimatedComplexity: "simple",
      }),
    },
    { content: "Hello! How can I help?" },
  ]);
  // processTask auto-routing: greeting -> no tool skill -> direct Brain path
  const res = await processTask("hello", {
    project: null,
    callAI,
    useAgentLoop: undefined,
  });
  assert.ok(res.answer.length > 0);
  assert.ok(res.plan);
  // Direct path returns plan; AgentLoop path would return iterations
  assert.equal(res.iterations, undefined);
});

test("CLI path: coding task auto-routes through AgentLoop and verifies", async () => {
  const seq = [
    // Brain.plan
    {
      content: JSON.stringify({
        understanding: "fix add",
        skill: "coding",
        confidence: 92,
        steps: ["read", "fix", "verify"],
        toolsNeeded: ["read_file", "modify_file", "execute_command"],
        contextRequired: [],
        estimatedComplexity: "simple",
      }),
    },
    // CodingSkill loop — call 1: inspect
    {
      content: "",
      toolCalls: [{ id: "c0", name: "read_file", args: { path: "calc.js" } }],
    },
    // call 2: fix
    {
      content: "",
      toolCalls: [
        {
          id: "c1",
          name: "modify_file",
          args: { path: "calc.js", from: "return a - b;", to: "return a + b;" },
        },
      ],
    },
    // call 3: verify (read-back) — satisfies mutation+validation contract
    {
      content: "",
      toolCalls: [{ id: "c2", name: "read_file", args: { path: "calc.js" } }],
    },
    // call 4: done
    {
      content:
        "# Fixed\n## Steps\n- read calc.js\n- fixed operator\n- verified\n## Findings\n- ok\n## Recommendation\nDone",
    },
  ];
  const callAI = makeSeqCallAI(seq);
  const res = await processTask("fix the add function in calc.js", {
    project,
    callAI,
    useAgentLoop: undefined,
    // Autonomous file modification requires trust >= 2 (Phase 4 permission
    // matrix); the trust-1 default is suggest-only and blocks edits.
    trustLevel: 2,
  });
  assert.equal(res.incomplete, false);
  assert.equal(res.verified, true);
  assert.ok(res.iterations >= 1);
  assert.match(await fs.readFile(path.join(dir, "calc.js"), "utf-8"), /a \+ b/);
});

test("CLI path: explicit useAgentLoop=false forces direct Brain even for coding task", async () => {
  const callAI = makeSeqCallAI([
    {
      content: JSON.stringify({
        understanding: "fix",
        skill: "coding",
        confidence: 90,
        steps: [],
        toolsNeeded: [],
        contextRequired: [],
        estimatedComplexity: "simple",
      }),
    },
    { content: "I fixed it (no tools used in direct path)." },
  ]);
  const res = await processTask("fix calc.js", {
    project,
    callAI,
    useAgentLoop: false,
  });
  assert.ok(res.plan);
  assert.equal(res.iterations, undefined);
});

test("CLI TUI thought stamp follows real progress", () => {
  const exp = {
    status: "running",
    createdAt: 1_000,
    progress: ["Checking project", "Reading files", "Fixing bug"],
  };
  assert.equal(formatThoughtStamp(exp, 5_000), "+ Fixing bug: 4.0s");

  const idle = {
    status: "running",
    createdAt: 1_000,
    progress: [],
  };
  assert.equal(formatThoughtStamp(idle, 1_250), "+ Working: 250ms");
});

test("CLI binary: --help prints version and exits 0", async () => {
  const cliPath = fileURLToPath(
    new URL("../../cli/hermes.js", import.meta.url),
  );
  const proc = spawn(process.execPath, [cliPath, "--help"], { stdio: "pipe" });
  let out = "";
  for await (const chunk of proc.stdout) out += chunk;
  for await (const chunk of proc.stderr) out += chunk;
  const code = await new Promise((r) => proc.on("close", r));
  assert.equal(code, 0);
  assert.match(out, /hermes|Hermes|Usage|help/i);
});
