// Shared constants for the subagent subsystem.

// The delegation tool name. Subagents must NEVER see this tool (maxDepth=1
// is enforced both by excluding it from subagent toolsets and in the manager).
export const DELEGATE_TOOL_NAME = "delegate_subagent";

// Tools that change project state. A parent at trust level 1 (suggest-only)
// strips these from every subagent's effective toolset.
export const MUTATING_TOOLS = ["modify_file", "execute_command", "git"];

// Result payload caps — keeps delegation reports lean inside the parent's
// prompt budget (full tool envelopes stay internal to the runner).
export const RESULT_LIMITS = {
  answerChars: 8000,
  findings: 12,
  steps: 12,
  evidenceRuns: 20,
  errorChars: 500,
  ledgerEntries: 200,
};

export const STOP_REASONS = new Set([
  "completed",
  "cancelled",
  "timeout",
  "iteration_limit",
  "no_useful_progress",
  "blocked",
  "failed",
]);

export const CONTEXT_LIMITS = {
  minTimeBudgetMs: 1000,
  maxTimeBudgetMs: 10 * 60 * 1000,
  minIterations: 1,
  maxIterations: 16,
};

export const DEFAULT_VERIFICATION_STRATEGY = {
  requireValidationAfterMutation: true,
  validators: ["test", "diff", "readback"],
};
