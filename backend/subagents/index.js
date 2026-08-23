// Subagents module — Phase 1 architecture:
//
//   SubagentRegistry   role definitions (Explorer/Tester/Coder/Reviewer)
//   SubagentManager    safety envelope (depth, concurrency, cancellation)
//   SubagentRunner     bounded tool-calling loop + verification
//   delegate tool      how the main agent reaches all of the above

import { toolRegistry } from "../tools/index.js";
import { SubagentRegistry } from "./registry.js";
import { AGENT_DEFINITIONS } from "./agents.js";
import { SubagentManager } from "./manager.js";
import { SubagentRunner } from "./runner.js";

export const subagentRegistry = new SubagentRegistry();
for (const definition of AGENT_DEFINITIONS) {
  subagentRegistry.register(definition);
}

export const subagentManager = new SubagentManager({
  registry: subagentRegistry,
  runner: new SubagentRunner({}),
});

let initialized = false;

/**
 * Registers the delegation tool. Idempotent; called from initHermes().
 */
export function initSubagents() {
  if (initialized) return;
  if (!toolRegistry.has("delegate_subagent")) {
    toolRegistry.register({
      name: "delegate_subagent",
      description: `Delegate a focused subtask to a specialist subagent and receive a structured report. Agents: ${subagentRegistry
        .list()
        .map((a) => `${a.name} (${a.description})`)
        .join("; ")}. Args: {"agent": "<name>", "task": "<self-contained instructions>"}`,
      parameters: {
        type: "object",
        properties: {
          agent: { type: "string" },
          task: { type: "string" },
        },
        required: ["agent", "task"],
      },
      requiresProject: true,
      riskLevel: "low",
      category: "agents",
      execute: async (args, { project, ctx }) => {
        const callAI = ctx?.callAI;
        const agent = String(args?.agent || "").trim().toLowerCase();
        const task = String(args?.task || "").trim();
        if (!callAI) throw new Error("No model provider available for delegation");
        if (!agent || !task) {
          throw new Error('delegate_subagent requires "agent" and "task"');
        }
        return subagentManager.delegate({
          agent,
          task,
          project,
          callAI,
          signal: ctx?.signal || null,
          parentTrustLevel: Number(ctx?.trustLevel) || 2,
          depth: 0,
          timeBudgetMs: Number(args?.timeBudgetMs) || undefined,
          iterationLimit: Number(args?.iterationLimit) || undefined,
        });
      },
    });
  }
  initialized = true;
  console.log(
    `[subagents] Registered ${subagentRegistry.names().join(", ")} (maxDepth=1, maxConcurrent=2)`,
  );
}
