// Phase 4 — Permissions & Trust: the tool x trust matrix, central
// enforcement inside executeTool, and subagent permission narrowing.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import os from "os";
import path from "path";

import {
  checkToolPermission,
  gatedToolDecision,
  normalizeTrustLevel,
} from "../tools/index.js";
import { executeTool, toolRegistry, assessRisk } from "../tools/index.js";
import { registerBuiltinTools } from "../tools/index.js";
import {
  TRUST_LEVELS,
  PERMISSION_MATRIX,
  describeTrustLevel,
  describeSubagentPermissions,
} from "../permissions.js";
import { createSubagentContext } from "../subagents/context.js";
import {
  EXPLORER_DEFINITION,
  TESTER_DEFINITION,
  CODER_DEFINITION,
  REVIEWER_DEFINITION,
} from "../subagents/agents.js";

registerBuiltinTools();

describe("trust normalization", () => {
  test("clamps to 0-3 and falls back sanely", () => {
    assert.equal(normalizeTrustLevel(0), 0);
    assert.equal(normalizeTrustLevel(2), 2);
    assert.equal(normalizeTrustLevel(99), 3);
    assert.equal(normalizeTrustLevel(-5), 0);
    assert.equal(normalizeTrustLevel("2"), 2);
    assert.equal(normalizeTrustLevel(undefined), 1);
    assert.equal(normalizeTrustLevel(null, 2), 2);
  });

  test("all four levels are described", () => {
    for (const level of [0, 1, 2, 3]) {
      const d = describeTrustLevel(level);
      assert.equal(d.level, level);
      assert.ok(d.name && d.label && d.rule);
      assert.ok(TRUST_LEVELS[level]);
    }
  });
});

describe("tool x trust matrix", () => {
  test("safe inspection tools run at every trust level including 0", () => {
    for (const trust of [0, 1, 2, 3]) {
      assert.equal(checkToolPermission("read_file", { path: "a.js" }, trust).action, "run");
      assert.equal(checkToolPermission("search_files", { query: "x" }, trust).action, "run");
      assert.equal(checkToolPermission("scan_project", {}, trust).action, "run");
      assert.equal(checkToolPermission("calculate", { expression: "1+1" }, trust).action, "run");
    }
  });

  test("read-only git operations run at trust 0; commits do not", () => {
    assert.equal(checkToolPermission("git", { operation: "status" }, 0).action, "run");
    assert.equal(checkToolPermission("git", { operation: "diff" }, 0).action, "run");
    assert.notEqual(checkToolPermission("git", { operation: "commit" }, 0).action, "run");
  });

  test("modify_file is blocked at trust 0 and 1, gated at 2, free at 3", () => {
    const args = { path: "src/util.js", from: "a", to: "b" };
    assert.equal(checkToolPermission("modify_file", args, 0).action, "block");
    const t1 = checkToolPermission("modify_file", args, 1);
    assert.equal(t1.action, "block");
    assert.match(t1.reason, /suggest/i);
    // medium-risk core file at trust 2 -> approval needed
    assert.equal(checkToolPermission("modify_file", args, 2).action, "ask");
    assert.equal(checkToolPermission("modify_file", args, 3).action, "run");
    // low-impact file auto-runs at trust 2
    const low = { path: "README.md", from: "a", to: "b" };
    assert.equal(checkToolPermission("modify_file", low, 2).action, "run");
  });

  test("execute_command follows the risk ladder", () => {
    const testCmd = { command: "npm test" };
    assert.equal(checkToolPermission("execute_command", testCmd, 0).action, "block");
    assert.equal(checkToolPermission("execute_command", testCmd, 1).action, "block");
    assert.equal(checkToolPermission("execute_command", testCmd, 2).action, "run");

    const custom = { command: "node scripts/migrate.js" }; // medium risk
    assert.equal(checkToolPermission("execute_command", custom, 2).action, "ask");
    assert.equal(checkToolPermission("execute_command", custom, 3).action, "run");

    const install = { command: "npm install left-pad" }; // high risk
    assert.equal(checkToolPermission("execute_command", install, 2).action, "ask");
    const atThree = checkToolPermission("execute_command", install, 3);
    assert.equal(atThree.action, "ask"); // destructive ops still flagged
    assert.ok(atThree.risk);
  });

  test("git commit requires explicit permission (trust 3)", () => {
    assert.equal(checkToolPermission("git", { operation: "commit", message: "x" }, 2).action, "ask");
    const t3 = checkToolPermission("git", { operation: "commit", message: "x" }, 3);
    assert.equal(t3.action, "run");
  });

  test("gatedToolDecision keeps its legacy contract", () => {
    // explicit allowlist bypasses everything
    assert.equal(
      gatedToolDecision("modify_file", { path: "x.js" }, 0, ["modify_file"]).action,
      "run",
    );
    // non-mutating tools never gate
    assert.equal(gatedToolDecision("read_file", {}, 0, []).action, "run");
    // trust 1 block message is stable
    const blocked = gatedToolDecision("modify_file", { path: "a.js" }, 1, []);
    assert.equal(blocked.action, "block");
    assert.match(blocked.reason, /suggest only/);
    // ask carries risk metadata
    const ask = gatedToolDecision("execute_command", { command: "node run.js" }, 2, []);
    assert.equal(ask.action, "ask");
    assert.ok(ask.risk);
  });

  test("permission matrix documents every registered mutating tool", () => {
    const tools = toolRegistry.list().map((t) => t.name);
    for (const expected of ["read_file", "search_files", "scan_project", "modify_file", "execute_command", "git"]) {
      assert.ok(tools.includes(expected), `missing tool ${expected}`);
    }
    assert.ok(PERMISSION_MATRIX.length >= 10);
  });
});

describe("central enforcement in executeTool", () => {
  async function makeProject() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "hermes-perm-"));
    await fs.writeFile(path.join(dir, "calc.js"), "function add(a, b) { return a - b; }\n");
    return { name: "perm-fix", path: dir };
  }

  test("no trust in context -> behaves exactly as before (back-compat)", async () => {
    const project = await makeProject();
    try {
      const run = await executeTool("read_file", { path: "calc.js" }, { project });
      assert.equal(run.ok, true);
      assert.equal(run.permissionBlocked, undefined);
      const edit = await executeTool(
        "modify_file",
        { path: "calc.js", from: "a - b", to: "a + b" },
        { project },
      );
      assert.equal(edit.ok, true);
      assert.equal(edit.changed, true);
    } finally {
      await fs.rm(project.path, { recursive: true, force: true });
    }
  });

  test("trust 0 blocks mutations with a structured envelope; file untouched", async () => {
    const project = await makeProject();
    try {
      const before = await fs.readFile(path.join(project.path, "calc.js"), "utf-8");
      const read = await executeTool(
        "read_file",
        { path: "calc.js" },
        { project, ctx: { trustLevel: 0 } },
      );
      assert.equal(read.ok, true);

      const edit = await executeTool(
        "modify_file",
        { path: "calc.js", from: "a - b", to: "a + b" },
        { project, ctx: { trustLevel: 0 } },
      );
      assert.equal(edit.ok, false);
      assert.equal(edit.permissionBlocked, true);
      assert.match(edit.error, /Permission denied/);
      assert.equal(edit.changed, false);

      const cmd = await executeTool(
        "execute_command",
        { command: "echo pwned > injected.txt" },
        { project, ctx: { trustLevel: 0 } },
      );
      assert.equal(cmd.ok, false);
      assert.equal(cmd.permissionBlocked, true);

      const after = await fs.readFile(path.join(project.path, "calc.js"), "utf-8");
      assert.equal(after, before);
      await assert.rejects(() => fs.access(path.join(project.path, "injected.txt")));
    } finally {
      await fs.rm(project.path, { recursive: true, force: true });
    }
  });

  test("trust 1 blocks edits and tells the model to suggest instead", async () => {
    const project = await makeProject();
    try {
      const edit = await executeTool(
        "modify_file",
        { path: "calc.js", from: "a - b", to: "a + b" },
        { project, ctx: { trustLevel: 1 } },
      );
      assert.equal(edit.ok, false);
      assert.match(edit.error, /Suggest the change/);
    } finally {
      await fs.rm(project.path, { recursive: true, force: true });
    }
  });

  test("trust 2 still executes routine work (asks are soft boundaries here)", async () => {
    const project = await makeProject();
    try {
      const edit = await executeTool(
        "modify_file",
        { path: "calc.js", from: "a - b", to: "a + b" },
        { project, ctx: { trustLevel: 2 } },
      );
      assert.equal(edit.ok, true);
      assert.equal(edit.verified, true);
    } finally {
      await fs.rm(project.path, { recursive: true, force: true });
    }
  });
});

describe("subagents never inherit unlimited permissions", () => {
  test("the four roles map to the planned permission levels", () => {
    assert.deepEqual([...EXPLORER_DEFINITION.allowedTools].sort(), ["read_file", "scan_project", "search_files"]);
    assert.equal(EXPLORER_DEFINITION.permissionLevel, 0);
    assert.ok(TESTER_DEFINITION.allowedTools.includes("execute_command"));
    assert.equal(TESTER_DEFINITION.permissionLevel, 1);
    assert.ok(CODER_DEFINITION.allowedTools.includes("modify_file"));
    assert.equal(CODER_DEFINITION.permissionLevel, 2);
    assert.equal(REVIEWER_DEFINITION.permissionLevel, 0);
    assert.ok(REVIEWER_DEFINITION.allowedTools.includes("delegate_subagent") === false);
  });

  test("describeSubagentPermissions predicts narrowing without running", () => {
    const coderAtTwo = describeSubagentPermissions(CODER_DEFINITION, 2);
    assert.equal(coderAtTwo.permissionLevel, 2);
    assert.ok(coderAtTwo.allowedTools.includes("modify_file"));

    const coderAtOne = describeSubagentPermissions(CODER_DEFINITION, 1);
    assert.equal(coderAtOne.permissionLevel, 0);
    assert.ok(!coderAtOne.allowedTools.includes("modify_file"));
    assert.ok(!coderAtOne.allowedTools.includes("execute_command"));

    const explorerAtZero = describeSubagentPermissions(EXPLORER_DEFINITION, 0);
    assert.equal(explorerAtZero.permissionLevel, 0);
  });

  test("createSubagentContext accepts parent trust 0 (read-only parent)", () => {
    const ctx = createSubagentContext({
      taskId: "t-perm-0",
      definition: TESTER_DEFINITION,
      task: "run npm test",
      callAI: async () => ({}),
      parentTrustLevel: 0,
    });
    assert.equal(ctx.trustLevel, 0);
    assert.equal(ctx.permissionLevel, 0);
    assert.ok(!ctx.allowedTools.includes("execute_command"));
  });
});
