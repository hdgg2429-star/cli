// SubagentResult — the structured contract every delegation returns to the
// main agent. The parent never parses prose: it reads ok / verified /
// incomplete / changed and the compact evidence list.

import { RESULT_LIMITS, STOP_REASONS } from "./constants.js";

let taskIdCounter = 0;

export function nextSubagentTaskId() {
  taskIdCounter += 1;
  return `sub_${Date.now().toString(36)}_${taskIdCounter}`;
}

/**
 * Compact, payload-free view of a tool run envelope (no file contents or
 * stdout — those stay inside the runner for verification only).
 */
export function compactRun(run) {
  if (!run || typeof run !== "object") return { tool: "unknown", ok: false };
  return {
    tool: run.tool,
    ok: run.ok !== false,
    changed: run.changed === true,
    verified: run.verified === true,
    validation: run.validation === true,
    exitCode: Number.isFinite(run.exitCode) ? run.exitCode : undefined,
    error: run.error ? String(run.error).slice(0, RESULT_LIMITS.errorChars) : undefined,
    durationMs: Number.isFinite(run.durationMs) ? Math.round(run.durationMs) : 0,
  };
}

function capList(value, limit) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => item !== undefined && item !== null && String(item).trim() !== "")
    .map((item) => String(item))
    .slice(0, limit);
}

/**
 * Build a SubagentResult. Normalizes and enforces the contract:
 *   ok          - the delegation executed and produced a structured result
 *   verified    - the subagent's own verification succeeded
 *   incomplete  - the subagent did NOT reach a done state
 *   changed     - project state was mutated by this delegation
 * Invariant: incomplete results are never verified.
 */
export function createSubagentResult({
  ok = true,
  agent,
  taskId,
  task = "",
  answer = "",
  findings = [],
  steps = [],
  verified = null,
  incomplete = false,
  stopReason = null,
  error = null,
  changed = false,
  toolRuns = [],
  metrics = {},
} = {}) {
  if (!agent || typeof agent !== "string") {
    throw new TypeError("SubagentResult requires an agent name");
  }
  if (typeof ok !== "boolean") {
    throw new TypeError("SubagentResult.ok must be a boolean");
  }
  const reason = stopReason === undefined ? null : stopReason;
  if (reason !== null && !STOP_REASONS.has(reason)) {
    throw new TypeError(`Invalid SubagentResult.stopReason: ${reason}`);
  }
  const runs = Array.isArray(toolRuns) ? toolRuns : [];
  const evidenceRuns = runs.slice(0, RESULT_LIMITS.evidenceRuns).map(compactRun);
  const isIncomplete = incomplete === true;
  // Contract invariant: an incomplete subagent run is never reported verified.
  const isVerified = isIncomplete ? false : verified === true;

  return {
    ok,
    agent,
    taskId: taskId || nextSubagentTaskId(),
    task: String(task || "").slice(0, 2000),
    answer: String(answer || "").slice(0, RESULT_LIMITS.answerChars),
    findings: capList(findings, RESULT_LIMITS.findings),
    steps: capList(steps, RESULT_LIMITS.steps),
    verified: isVerified,
    incomplete: isIncomplete,
    // null = ended naturally without reaching a verified done state
    stopReason: reason,
    error: error ? String(error).slice(0, RESULT_LIMITS.errorChars) : null,
    changed: changed === true || runs.some((r) => r?.changed === true),
    evidence: {
      toolCalls: runs.length,
      runs: evidenceRuns,
    },
    metrics: {
      durationMs: Math.max(0, Math.round(Number(metrics.durationMs) || 0)),
      iterations: Math.max(0, Math.round(Number(metrics.iterations) || 0)),
    },
  };
}

/** Quick structural check used by tests and defensive callers. */
export function isValidSubagentResult(result) {
  return Boolean(
    result &&
    typeof result === "object" &&
    typeof result.ok === "boolean" &&
    typeof result.agent === "string" &&
    typeof result.answer === "string" &&
    Array.isArray(result.findings) &&
    typeof result.incomplete === "boolean" &&
    result.evidence &&
    typeof result.evidence.toolCalls === "number" &&
    Array.isArray(result.evidence.runs) &&
    result.metrics &&
    Number.isFinite(result.metrics.durationMs)
  );
}
