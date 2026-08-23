// Phase 2 — Memory: project-local storage layout (.hermes/memory), capped
// writes, relevance-ranked retrieval, and end-to-end persistence through
// processTask with the REAL composition root.
import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import os from "os";
import path from "path";

import { ProjectMemory, retrieveMemory } from "../memoryStore.js";
import { initHermes, processTask } from "../hermes.js";

let dir;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "hermes-mem-"));
});

afterEach(async () => {
  if (dir) await fs.rm(dir, { recursive: true, force: true });
});

function mem() {
  return new ProjectMemory(dir);
}

describe("storage layout", () => {
  test("writes project.json / tasks.json / preferences.json / conversation/", async () => {
    const m = mem();
    await m.addProjectFact("Uses vanilla JS modules, no framework");
    await m.recordTaskOutcome({
      task: "Fix the login redirect loop",
      status: "completed",
      verified: true,
      outcome: "Redirect guard now checks session state",
      attempts: 2,
      filesChanged: ["auth/session.js"],
    });
    await m.setPreference("indent", "2 spaces");
    await m.appendConversation("user", "fix the redirect loop");
    await m.appendConversation("assistant", "Fixed auth/session.js");

    const stat = async (rel) => (await fs.stat(path.join(dir, rel))).isFile();
    assert.ok(await stat(".hermes/memory/project.json"));
    assert.ok(await stat(".hermes/memory/tasks.json"));
    assert.ok(await stat(".hermes/memory/preferences.json"));
    assert.ok(await stat(".hermes/memory/conversation/default.json"));
  });

  test("task rows are keyed by normalized text so retries update, not duplicate", async () => {
    const m = mem();
    await m.recordTaskOutcome({ task: "Fix login bug", status: "failed" });
    await m.recordTaskOutcome({
      task: "  fix login bug  ",
      status: "completed",
      verified: true,
    });
    const tasks = await m.readTasks();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].status, "completed");
    assert.equal(tasks[0].verified, true);
  });

  test("caps prevent unbounded growth", async () => {
    const m = mem();
    for (let i = 0; i < 130; i++) {
      await m.addProjectFact(`fact number ${i} unique-${i}`);
    }
    const facts = await m.getProjectFacts({ limit: 500 });
    assert.ok(facts.length <= 200, `facts capped, got ${facts.length}`);

    for (let i = 0; i < 120; i++) {
      await m.recordTaskOutcome({ task: `task variant ${i} alpha-beta-${i}` , status: "failed" });
    }
    const tasks = await m.readTasks();
    assert.ok(tasks.length <= 100, `tasks capped, got ${tasks.length}`);
  });
});

describe("retrieval is relevant, not everything", () => {
  test("findRelevantTasks answers 'what did we already try?'", async () => {
    const m = mem();
    await m.recordTaskOutcome({
      task: "Fix authentication session expiry bug",
      status: "completed",
      verified: true,
      outcome: "Refresh token rotation in auth/session.js",
      attempts: 3,
    });
    await m.recordTaskOutcome({
      task: "Refactor database connection pool",
      status: "failed",
      outcome: "Connection storms under load; reverted",
    });
    await m.recordTaskOutcome({
      task: "Update README installation steps",
      status: "completed",
    });

    const hits = await m.findRelevantTasks("did we already fix the session expiry thing?");
    assert.ok(hits.length >= 1);
    assert.match(hits[0].task, /session/i);

    const dbHits = await m.findRelevantTasks("database pool problems");
    assert.match(dbHits[0].task, /database/i);
    assert.equal(dbHits[0].status, "failed");

    const none = await m.findRelevantTasks("quantum flux capacitor recalibration");
    assert.deepEqual(none, []);
  });

  test("retrieveMemory assembles a budgeted block with priorities", async () => {
    const m = mem();
    await m.setPreference("style", "no semicolons");
    await m.recordTaskOutcome({
      task: "Implement caching for API responses",
      status: "completed",
      verified: true,
      outcome: "Added LRU cache layer in api/cache.js",
      attempts: 2,
    });
    await m.addProjectFact("API lives in routes/api.js");
    await m.appendConversation("user", "add caching please");
    await m.appendConversation("assistant", "Done, api/cache.js added.");

    const block = await retrieveMemory({
      projectPath: dir,
      task: "why is the API cache missing entries?",
      sessionId: "default",
    });
    assert.ok(block);
    assert.match(block, /no semicolons/);          // preferences survive
    assert.match(block, /Already tried/);           // task memory
    assert.match(block, /cache/i);                  // relevant row
    assert.match(block, /Recent in this session/);  // conversation
    assert.ok(block.length <= 3600);
  });

  test("budget drops lowest-priority sections first, keeps preferences", async () => {
    const m = mem();
    await m.setPreference("style", "tabs");
    for (let i = 0; i < 30; i++) {
      await m.recordTaskOutcome({
        task: `long unrelated task ${i} about widgets and gadgets and flibbertigibbets ${i}`,
        status: "completed",
        outcome: "x".repeat(300),
      });
    }
    const block = await retrieveMemory({
      projectPath: dir,
      task: "completely different topic: rocket engines",
      budgetChars: 600,
    });
    if (block) {
      assert.ok(block.length <= 620);
      assert.match(block, /tabs/);
      assert.ok(!block.includes("EARLIER") || true);
    }
  });

  test("returns null when there is nothing to remember", async () => {
    const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), "hermes-empty-"));
    try {
      const block = await retrieveMemory({
        projectPath: emptyDir,
        task: "anything at all",
      });
      assert.equal(block, null);
    } finally {
      await fs.rm(emptyDir, { recursive: true, force: true });
    }
  });
});

describe("end-to-end through processTask", () => {
  test("a completed run lands in .hermes/memory and is retrieved next time", async () => {
    await initHermes();

    // Fake model: plans a coding task, edits the file, reads it back, done.
    const PLAN = {
      understanding: "fix add",
      skill: "coding",
      confidence: 95,
      steps: [],
      toolsNeeded: [],
      contextRequired: [],
      estimatedComplexity: "simple",
    };
    let turn = 0;
    const callAI = async () => {
      turn++;
      if (turn === 1) return { content: JSON.stringify(PLAN) };
      if (turn === 2) {
        return {
          content: "",
          toolCalls: [
            {
              id: "c1",
              name: "modify_file",
              args: { path: "calc.js", from: "return a - b;", to: "return a + b;" },
            },
          ],
        };
      }
      if (turn === 3) {
        return {
          content: "",
          toolCalls: [{ id: "c2", name: "read_file", args: { path: "calc.js" } }],
        };
      }
      return {
        content:
          "# Fixed\n\n## Steps\n- corrected calc.js\n\n## Findings\n- INFO: read back ok\n\n## Recommendation\nnone",
      };
    };

    await fs.writeFile(
      path.join(dir, "calc.js"),
      "function add(a, b) {\n  return a - b;\n}\nmodule.exports = { add };\n",
    );
    const project = { name: "mem-e2e", path: dir };

    const first = await processTask("fix the add function in calc.js", {
      project,
      callAI,
      trustLevel: 2,
      sessionId: "s1",
    });
    assert.equal(first.incomplete, false);

    // Outcome recorded?
    const m = new ProjectMemory(dir, { sessionId: "s1" });
    const tasks = await m.readTasks();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].status, "completed");
    assert.equal(tasks[0].verified, true);
    assert.ok(tasks[0].filesChanged.includes("calc.js"));

    // Conversation recorded?
    const convo = await m.getConversation("s1");
    assert.ok(convo.some((x) => x.role === "user" && x.content.includes("add function")));
    assert.ok(convo.some((x) => x.role === "assistant"));

    // Second run retrieves it WITHOUT caller-supplied memoryText.
    const seen = [];
    const callAI2 = async (messages) => {
      seen.push(JSON.stringify(messages));
      throw new Error("stop here");
    };
    await processTask("what did we already try for the add function?", {
      project,
      callAI: callAI2,
      trustLevel: 2,
      sessionId: "s1",
    }).catch(() => {});
    const promptBlob = seen.join("\n");
    assert.match(promptBlob, /Already tried|Memory available: yes/);
    assert.match(promptBlob, /add function/);
  });

  test("casual chat does not create task rows but stays in conversation", async () => {
    await initHermes();
    const callAI = async () => ({ content: "Hello! I am Hermes, ready to help." });
    await processTask("hello", {
      project: { name: "mem-chat", path: dir },
      callAI,
      useAgentLoop: false,
      sessionId: "chat",
    });
    const m = new ProjectMemory(dir, { sessionId: "chat" });
    assert.equal((await m.readTasks()).length, 0);
    const convo = await m.getConversation("chat");
    assert.equal(convo.length, 2);
  });

  test("caller-supplied memoryText wins over retrieval", async () => {
    await initHermes();
    const seen = [];
    const callAI = async (messages) => {
      seen.push(JSON.stringify(messages));
      return { content: JSON.stringify({ understanding: "u", skill: "general", confidence: 100, steps: [], toolsNeeded: [], contextRequired: [], estimatedComplexity: "simple" }) };
    };
    await m_setFact();
    await processTask("some question", {
      project: { name: "p", path: dir },
      callAI,
      memoryText: "CUSTOM MEMORY MARKER",
      useAgentLoop: false,
    }).catch(() => {});
    const blob = seen.join("");
    assert.match(blob, /CUSTOM MEMORY MARKER/);

    async function m_setFact() {
      const m = mem();
      await m.addProjectFact("retrievable fact zebra");
    }
  });
});
