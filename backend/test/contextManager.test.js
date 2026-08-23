// Phase 3 — ContextManager: priority ordering, deterministic compaction,
// budget guarantees, and integration with the AgentLoop's replan cycle.
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { ContextManager } from "../contextManager.js";
import { AgentLoop } from "../agent.js";

function bigRun(i, extra = "") {
  return {
    tool: "read_file",
    args: { path: `file${i}.js` },
    ok: true,
    changed: false,
    validation: true,
    result: { content: `x`.repeat(2000) + extra },
  };
}

describe("section assembly", () => {
  test("renders labeled sections in priority order", () => {
    const cm = new ContextManager();
    cm.setTask("Fix the login bug");
    cm.addDecision("Keep refresh-token rotation");
    cm.setFiles([{ path: "auth.js", content: "const a = 1;" }]);
    cm.addToolRun(bigRun(1));
    cm.setMemory("User prefers tabs");
    cm.setConversation([
      { role: "user", content: "please fix it" },
      { role: "assistant", content: "investigating" },
    ]);

    const out = cm.build();
    const order = [
      out.indexOf("[CURRENT TASK]"),
      out.indexOf("[DECISIONS]"),
      out.indexOf("[FILES]"),
      out.indexOf("[RECENT TOOL RESULTS]"),
      out.indexOf("[MEMORY]"),
      out.indexOf("[EARLIER CONVERSATION]"),
    ];
    assert.deepEqual(
      [...order].sort((a, b) => a - b),
      order,
      "sections appear in priority order",
    );
    assert.match(out, /Fix the login bug/);
    assert.match(out, /refresh-token rotation/);
    assert.match(out, /auth\.js/);
  });

  test("current task and decisions always survive even in a tiny budget", () => {
    const cm = new ContextManager({ maxChars: 700 });
    cm.setTask("THE OBJECTIVE");
    cm.addDecision("decision one");
    for (let i = 0; i < 10; i++) cm.addToolRun(bigRun(i));
    cm.setMemory("m".repeat(5000));
    cm.setConversation(Array.from({ length: 20 }, (_, i) => ({ role: "user", content: `turn ${i} ` + "y".repeat(300) })));

    const out = cm.build();
    assert.ok(out.length <= 720, `budget respected, got ${out.length}`);
    assert.match(out, /THE OBJECTIVE/);
    assert.match(out, /decision one/);
    assert.ok(!out.includes("[EARLIER CONVERSATION]"), "lowest priority dropped first");
  });
});

describe("compaction", () => {
  test("older tool results collapse to summary lines; recent stay detailed", () => {
    const cm = new ContextManager({ recentToolResults: 2 });
    for (let i = 0; i < 6; i++) cm.addToolRun(bigRun(i));
    const out = cm.build();
    assert.match(out, /Earlier calls:/);
    assert.match(out, /- read_file\(file3\.js\) -> ok/); // summarized
    const detailedCount = (out.match(/result: \{/g) || []).length;
    assert.equal(detailedCount, 2, "only the N newest runs carry payloads");
  });

  test("failing and mutating runs keep their status markers when compacted", () => {
    const cm = new ContextManager({ recentToolResults: 0, maxChars: 4000 });
    cm.addToolRun({
      tool: "modify_file",
      args: { path: "src/app.js" },
      ok: false,
      changed: false,
      error: "snippet not found",
    });
    cm.addToolRun({
      tool: "execute_command",
      args: { command: "npm test" },
      ok: true,
      changed: true,
      exitCode: 1,
    });
    const out = cm.build();
    assert.match(out, /FAILED/);
    assert.match(out, /snippet not found/);
    assert.match(out, /exit=1/);
  });

  test("files drop lowest-value first under pressure", () => {
    const cm = new ContextManager({ maxChars: 1400 });
    cm.setTask("t");
    cm.setFiles([
      { path: "important.js", content: "i".repeat(600) },
      { path: "secondary.js", content: "s".repeat(600) },
      { path: "expendable.js", content: "e".repeat(600) },
    ]);
    const out = cm.build();
    assert.match(out, /important\.js/);
    assert.ok(!out.includes("expendable.js"), "least important file dropped");
  });

  test("conversation halves from the oldest side until it fits", () => {
    const cm = new ContextManager({ maxChars: 2200, maxTurns: 8 });
    cm.setTask("t");
    const turns = [];
    for (let i = 0; i < 8; i++) turns.push({ role: i % 2 ? "assistant" : "user", content: `T${i} ` + "c".repeat(400) });
    cm.setConversation(turns);
    const out = cm.build();
    if (out.includes("[EARLIER CONVERSATION]")) {
      // newest turn number must be present, earliest may have been dropped
      assert.match(out, /T7/);
    }
  });

  test("memory truncates with an explicit marker instead of vanishing silently", () => {
    const cm = new ContextManager({ maxChars: 1500 });
    cm.setTask("task here");
    cm.setMemory("M".repeat(1400));
    const out = cm.build();
    if (!out.includes("M".repeat(1400))) {
      assert.match(out, /\[\.\.\.memory truncated\]/);
    }
  });

  test("subagent results render status and findings", () => {
    const cm = new ContextManager();
    cm.setTask("t");
    cm.addSubagentResult({
      agent: "explorer",
      ok: true,
      verified: true,
      incomplete: false,
      answer: "Found auth logic in src/auth.js",
      findings: ["FACT: sessions expire after 60s"],
    });
    const out = cm.build();
    assert.match(out, /explorer \[done, verified\]/);
    assert.match(out, /FACT: sessions expire/);
  });
});

describe("AgentLoop integration", () => {
  test("iteration 2+ receives compacted evidence from iteration 1", async () => {
    const seenContextBlocks = [];

    class ScriptedBrain {
      constructor({ contextBlock }) {
        this.contextBlock = contextBlock || "";
      }
      async plan() {
        return {
          understanding: "u",
          skill: "coding",
          confidence: 90,
          steps: [],
          toolsNeeded: [],
          contextRequired: [],
          estimatedComplexity: "simple",
          _routedSkill: null,
        };
      }
      async execute(plan) {
        ScriptedBrain.calls = (ScriptedBrain.calls || 0) + 1;
        if (ScriptedBrain.calls === 1) {
          // First iteration: mutate + fail verification (no validation after).
          return {
            answer: "",
            steps: [],
            findings: ["CRITICAL: token expiry misconfigured"],
            skill: "coding",
            toolRuns: [
              {
                tool: "modify_file",
                args: { path: "a.js", from: "x", to: "y" },
                ok: true,
                changed: true,
                verified: true,
                validation: false,
              },
            ],
          };
        }
        seenContextBlocks.push(this.contextBlock);
        return {
          answer: "# Done\nFixed after seeing prior evidence.",
          steps: [],
          findings: [],
          skill: "coding",
          toolRuns: [],
        };
      }
    }

    const { ContextManager: CM } = await import("../contextManager.js");
    const cm = new CM({});
    const loop = new AgentLoop({
      callAI: async () => ({}),
      project: null,
      BrainClass: ScriptedBrain,
      contextManager: cm,
    });

    const result = await loop.run("fix it", { maxIterations: 4 });
    assert.equal(result.incomplete, false);
    assert.equal(seenContextBlocks.length, 1);
    assert.match(seenContextBlocks[0], /\[CURRENT TASK\]/);
    assert.match(seenContextBlocks[0], /modify_file/);
    assert.match(seenContextBlocks[0], /CRITICAL: token expiry/);
  });

  test("loop works unchanged without a ContextManager", async () => {
    class OkBrain {
      constructor() {}
      async plan() {
        return { understanding: "u", skill: "general", confidence: 100, steps: [], toolsNeeded: [], contextRequired: [], estimatedComplexity: "simple", _routedSkill: null };
      }
      async execute() {
        return { answer: "# Answer\nThis is a complete informational answer that is long enough.", steps: [], findings: [], skill: "general", toolRuns: [] };
      }
    }
    const loop = new AgentLoop({ callAI: async () => ({}), project: null, BrainClass: OkBrain });
    const result = await loop.run("question", { maxIterations: 2 });
    assert.equal(result.incomplete, false);
    assert.equal(result.iterations, 1);
  });
});
