// SubagentContext — everything a subagent run is allowed to know and touch.
// Built by the SubagentManager from the agent definition plus parent scope;
// permission narrowing (parent trust, tool allowlist) happens HERE so it is
// impossible for the runner to forget it.

import { toolRegistry } from "../tools/index.js";
import { CONTEXT_LIMITS, DELEGATE_TOOL_NAME, MUTATING_TOOLS } from "./constants.js";

function clamp(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * @param {object} opts
 * @param {string} opts.taskId           Unique id for this delegation
 * @param {object} opts.definition       Registered subagent definition
 * @param {string} opts.task             Self-contained task instructions
 * @param {object|null} opts.project     { name, path }
 * @param {Function} opts.callAI         Provider call injected from the parent
 * @param {number} [opts.parentTrustLevel] Trust of the delegating scope (0-3)
 * @param {number} [opts.depth]          Delegation depth (0 = main agent)
 * @param {AbortSignal} [opts.signal]
 * @param {number} [opts.timeBudgetMs]   Override the definition default
 * @param {number} [opts.iterationLimit] Override the definition default
 */
export function createSubagentContext({
  taskId,
  definition,
  task,
  project = null,
  callAI,
  parentTrustLevel = 2,
  depth = 0,
  signal = null,
  timeBudgetMs,
  iterationLimit,
} = {}) {
  if (!taskId) throw new TypeError("SubagentContext requires a taskId");
  if (!definition?.name) throw new TypeError("SubagentContext requires a definition");
  if (!task || !String(task).trim()) {
    throw new TypeError("SubagentContext requires a non-empty task");
  }
  if (typeof callAI !== "function") {
    throw new TypeError("SubagentContext requires a callAI function");
  }
  if (project && !project.path) {
    throw new TypeError("SubagentContext project must have a path");
  }

  // Effective permissions, computed once:
  //   1. start from the agent's declared allowlist
  //   2. drop tools that don't exist in the registry
  //   3. subagents can never re-delegate (maxDepth=1)
  //   4. a suggest-only parent (trust 1) strips every mutating tool
  const parsedTrust = Math.round(Number(parentTrustLevel));
  const trustLevel = Math.min(
    3,
    Math.max(0, Number.isFinite(parsedTrust) ? parsedTrust : 2),
  );
  const stripMutations = trustLevel < 2;
  const allowedTools = (definition.allowedTools || []).filter(
    (name) =>
      toolRegistry.has(name) &&
      name !== DELEGATE_TOOL_NAME &&
      !(stripMutations && MUTATING_TOOLS.includes(name)),
  );

  return {
    taskId,
    agentName: definition.name,
    task: String(task),
    project,
    callAI,
    signal,
    depth: Math.max(0, Math.round(Number(depth) || 0)),
    trustLevel,
    allowedTools,
    // Effective level: a suggest-only parent demotes every subagent to
    // read-only regardless of the role's declared level.
    permissionLevel: stripMutations ? 0 : (definition.permissionLevel ?? 1),
    timeBudgetMs: clamp(
      timeBudgetMs ?? definition.defaultTimeBudgetMs,
      CONTEXT_LIMITS.minTimeBudgetMs,
      CONTEXT_LIMITS.maxTimeBudgetMs,
      definition.defaultTimeBudgetMs,
    ),
    iterationLimit: clamp(
      iterationLimit ?? definition.defaultIterationLimit,
      CONTEXT_LIMITS.minIterations,
      CONTEXT_LIMITS.maxIterations,
      definition.defaultIterationLimit,
    ),
  };
}
