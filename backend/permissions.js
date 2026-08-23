// Permissions & Trust (Phase 4) — the readable policy layer over the
// enforcement primitives that live next to the tool registry.
//
//   Trust 0  read_only         inspection tools only
//   Trust 1  suggest           mutations refused; propose changes instead
//   Trust 2  modify_project    edits + routine validation auto-run
//   Trust 3  execute_broad     installs / state-changing commands / git commits
//
// Subagents never inherit unlimited permissions: their effective trust is
// capped by the parent's, and each role declares its own allowlist
// (Explorer/Reviewer read-only, Tester read+test commands, Coder modify).

import {
  TRUST_LEVELS,
  checkToolPermission,
  normalizeTrustLevel,
} from "./tools/index.js";

export { TRUST_LEVELS, checkToolPermission, normalizeTrustLevel };

export const PERMISSION_MATRIX = [
  { tool: "read_file", risk: "safe", minTrustAutoRun: 0 },
  { tool: "search_files", risk: "safe", minTrustAutoRun: 0 },
  { tool: "scan_project", risk: "safe", minTrustAutoRun: 0 },
  { tool: "calculate", risk: "safe", minTrustAutoRun: 0 },
  { tool: "parse_json", risk: "safe", minTrustAutoRun: 0 },
  { tool: "search_web", risk: "safe", minTrustAutoRun: 0 },
  { tool: "analyze_image", risk: "safe", minTrustAutoRun: 0 },
  { tool: "delegate_subagent", risk: "safe*", minTrustAutoRun: 0 },
  { tool: "modify_file", risk: "by path", minTrustAutoRun: 2 },
  { tool: "execute_command", risk: "by command", minTrustAutoRun: 2 },
  { tool: "git (read)", risk: "safe", minTrustAutoRun: 2 },
  { tool: "git commit", risk: "explicit", minTrustAutoRun: 3 },
];

export function describeTrustLevel(level) {
  const trust = normalizeTrustLevel(level);
  return { level: trust, ...TRUST_LEVELS[trust] };
}

/**
 * Effective permission map for a subagent role at a given parent trust.
 * Mirrors createSubagentContext narrowing so callers can predict what a
 * delegation may do WITHOUT running it.
 */
export function describeSubagentPermissions(definition, parentTrustLevel = 2) {
  const trust = normalizeTrustLevel(parentTrustLevel, 2);
  const stripMutations = trust < 2;
  return {
    parentTrustLevel: trust,
    permissionLevel: stripMutations ? 0 : definition.permissionLevel ?? 1,
    allowedTools: (definition.allowedTools || []).filter(
      (name) => !(stripMutations && MUTATING_TOOL_NAMES.includes(name)),
    ),
  };
}

const MUTATING_TOOL_NAMES = ["modify_file", "execute_command", "git"];
