// Shared end-to-end test harness: a real fixture project + scripted model
// behavior driving REAL tools through executeTool().
import fs from "fs/promises";
import os from "os";
import path from "path";
import { AgentLoop } from "../../agent.js";
import { executeTool, registerBuiltinTools } from "../../tools/index.js";

registerBuiltinTools();

export const GOOD_EDIT = {
  tool: "modify_file",
  args: { path: "calc.js", from: "return a - b;", to: "return a + b;" },
};
export const BAD_EDIT = {
  tool: "modify_file",
  args: { path: "calc.js", from: "return a - b;", to: "return a * b;" },
};
export const RUN_TESTS = { tool: "execute_command", args: { command: "npm test" } };

export async function makeFixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "hermes-e2e-"));
  // Multiple assertions so plausible-but-wrong fixes (a*b etc.) still fail
  await fs.writeFile(
    path.join(dir, "calc.js"),
    `function add(a, b) { return a - b; }\nmodule.exports = { add };\n`,
  );
  await fs.writeFile(
    path.join(dir, "calc.test.js"),
    `const assert = require("assert");\nconst { add } = require("./calc");\nassert.strictEqual(add(2, 2), 4);\nassert.strictEqual(add(2, 3), 5);\nassert.strictEqual(add(10, -4), 6);\nconsole.log("ALL TESTS PASSED");\n`,
  );
  await fs.writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "fixture", scripts: { test: "node calc.test.js" } }),
  );
  const project = { name: "fixture", path: dir };
  return {
    dir,
    project,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
    read: (f) => fs.readFile(path.join(dir, f), "utf-8"),
    write: (f, content) => fs.writeFile(path.join(dir, f), content),
  };
}

// The step cursor lives in the closure because AgentLoop instantiates a fresh
// Brain per iteration.
export function scriptBrain(steps, project, strategy) {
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
        _strategy:
          s.strategy ||
          strategy || { requireValidationAfterMutation: true, validators: ["test", "diff", "readback"] },
        _skillName: "coding",
      };
    }
  };
}

export function makeLoop(project, steps, opts = {}) {
  return new AgentLoop({
    callAI: async () => ({}),
    project,
    BrainClass: scriptBrain(steps, project),
    ...opts,
  });
}
