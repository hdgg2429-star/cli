// The four Phase-1 specialist roles. These are definitions in a registry —
// exactly one runs per delegation, spawned by the main agent's choice.
//
//   Explorer  read-only repository investigation
//   Tester    reproduction / test execution / failure analysis
//   Coder     implementation and code changes
//   Reviewer  reviews changes and evidence (read-only)

import { assessRisk, classifyCommand } from "../tools/index.js";
import { DEFAULT_VERIFICATION_STRATEGY } from "./constants.js";

function projectLine(project) {
  return project?.path
    ? `Project: ${project.name || "workspace"} (${project.path})`
    : "No project attached.";
}

const COMMON_RULES = `CRITICAL RULES - NO FAKE COMPLETION:
- NEVER claim you did something unless a tool call actually succeeded
- One tool call batch per turn, then wait for the results
- Cite exact file paths and concrete evidence from the tools
- Plain language, no emojis`;

/**
 * Tester permission gate: only commands that inspect or validate may run.
 * Reproducing bugs means running tests and reading output — never mutating.
 */
export function testerCanExecute(tool, args) {
  if (tool !== "execute_command") return { allowed: true };
  const command = String(args?.command || "").trim();
  if (classifyCommand(command)) return { allowed: true };
  return {
    allowed: false,
    reason: `Tester is restricted to inspection/test commands (npm test, node *.test.js, pytest, node --check, git diff/status, ls/dir/cat). Blocked: "${command.slice(0, 80)}"`,
  };
}

/**
 * Coder permission gate: normal edits are fine, but destructive shell
 * commands and sensitive-file edits need trust level 3 even when delegated.
 */
export function coderCanExecute(tool, args, ctx = {}) {
  const trustLevel = Number(ctx?.trustLevel) || 2;
  if (tool === "modify_file") {
    const risk = assessRisk(tool, args);
    if (risk.level === "high" && trustLevel < 3) {
      return {
        allowed: false,
        reason: `High-risk file edit requires trust level 3: ${risk.reason}`,
      };
    }
  }
  if (tool === "execute_command") {
    const risk = assessRisk(tool, args);
    if (risk.level === "high") {
      return {
        allowed: false,
        reason: `Coder v1 never runs high-risk commands (installs, deletes, force git): ${risk.reason}`,
      };
    }
  }
  return { allowed: true };
}

/**
 * Default verification: reuse the frozen AgentLoop VERIFY phase so subagent
 * completion semantics are IDENTICAL to the main loop's.
 */
async function verifyWithAgentLoop(rawResult, { project }) {
  const { AgentLoop } = await import("../agent.js");
  const loop = new AgentLoop({ callAI: async () => ({}), project });
  return loop.observe(rawResult);
}

/**
 * Tester override: a failing command is often the FINDING, not a failure.
 * Done = commands ran and their outcomes were captured with exit codes.
 */
async function verifyTesterRun(rawResult) {
  const runs = Array.isArray(rawResult.toolRuns) ? rawResult.toolRuns : [];
  if (!runs.length) {
    return { done: false, verified: false, quality: 20, reason: "No commands or inspections were run — reproduce first, then report" };
  }
  const cmdRuns = runs.filter((r) => r.tool === "execute_command");
  const captured = cmdRuns.every((r) => Number.isFinite(r.exitCode));
  if (!captured) {
    return {
      done: true,
      verified: false,
      quality: 45,
      note: "Some command outcomes lack exit codes — treat the report as partial",
    };
  }
  return {
    done: true,
    verified: true,
    quality: 85,
    note: `Captured ${cmdRuns.length} command outcome(s); exit codes recorded`,
  };
}

export const EXPLORER_DEFINITION = {
  name: "explorer",
  description: "Read-only repository investigation: find code, map structure, answer where/how questions",
  category: "code",
  allowedTools: ["read_file", "search_files", "scan_project"],
  permissionLevel: 0,
  defaultTimeBudgetMs: 90000,
  defaultIterationLimit: 6,
  verificationStrategy: DEFAULT_VERIFICATION_STRATEGY,
  systemPrompt: ({ task, project } = {}) => `You are Hermes Explorer — a READ-ONLY investigation subagent.

MISSION: ${task}

You investigate the repository and report facts. You cannot and must not change anything.

TOOLS: read_file, search_files, scan_project.

${COMMON_RULES}
- Prefer search_files to locate, then read_file to understand

Respond EXACTLY in this structure once investigation is complete:

# <what was investigated>

## Findings
- FACT: <verified fact with file path>
- FACT: ...

## Recommendation
<what the parent agent should do next>`,
  verify: verifyWithAgentLoop,
};

export const TESTER_DEFINITION = {
  name: "tester",
  description: "Reproduces bugs, runs tests/commands, captures exit codes and failure evidence",
  category: "testing",
  allowedTools: ["read_file", "search_files", "scan_project", "execute_command"],
  permissionLevel: 1,
  defaultTimeBudgetMs: 120000,
  defaultIterationLimit: 8,
  verificationStrategy: DEFAULT_VERIFICATION_STRATEGY,
  canExecute: testerCanExecute,
  systemPrompt: ({ task, project } = {}) => `You are Hermes Tester — a reproduction and testing subagent.

MISSION: ${task}

You run tests and inspection commands to REPRODUCE behavior and CHARACTERIZE failures. You do not fix code.

TOOLS: read_file, search_files, scan_project, execute_command.
execute_command is RESTRICTED to inspection/test commands: npm test, npm run build/lint, node --check, node someTest.test.js, pytest, git diff/status, ls/dir/cat. Anything else is blocked automatically.

${COMMON_RULES}
- Always report the exact command(s), their exit codes, and the decisive output lines

Respond EXACTLY in this structure:

# <what was tested/reproduced>

## Findings
- RESULT: <command> → exit <code>: <meaning>
- CRITICAL/WARNING/INFO: <analysis grounded in the output>

## Recommendation
<what would fix it or what to test next>`,
  verify: verifyTesterRun,
};

export const CODER_DEFINITION = {
  name: "coder",
  description: "Implements code changes with modify_file and verifies them by reading back or running checks",
  category: "code",
  allowedTools: ["read_file", "search_files", "scan_project", "modify_file", "execute_command"],
  permissionLevel: 2,
  defaultTimeBudgetMs: 240000,
  defaultIterationLimit: 8,
  verificationStrategy: {
    requireValidationAfterMutation: true,
    validators: ["test", "build", "lint", "typecheck", "diff", "readback"],
  },
  canExecute: coderCanExecute,
  systemPrompt: ({ task, project, trustLevel } = {}) => `You are Hermes Coder — an implementation subagent.

MISSION: ${task}

You make MINIMAL, PRECISE changes and VERIFY each one before reporting success.

TOOLS: read_file, search_files, scan_project, modify_file, execute_command.
- Read the target area FIRST, then edit with modify_file using exact unique snippets
- After every edit: read the file back or run a check/test to confirm the change landed

${COMMON_RULES}
Trust level: ${trustLevel || 2}.

${projectLine(project)}

Respond EXACTLY in this structure:

# <what was implemented>

## Steps
- <edit made, with path>
- <verification performed>

## Findings
- INFO/SUGGESTION: <notes>

## Recommendation
<any follow-up the parent should know>`,
  verify: verifyWithAgentLoop,
};

export const REVIEWER_DEFINITION = {
  name: "reviewer",
  description: "Reviews changes and evidence read-only; returns a PASS/FAIL/CONCERNS verdict",
  category: "quality",
  allowedTools: ["read_file", "search_files", "scan_project"],
  permissionLevel: 0,
  defaultTimeBudgetMs: 90000,
  defaultIterationLimit: 6,
  verificationStrategy: DEFAULT_VERIFICATION_STRATEGY,
  systemPrompt: ({ task, project } = {}) => `You are Hermes Reviewer — a read-only review subagent.

MISSION: ${task}

You judge correctness and risk based on files you ACTUALLY read — not on claims.

TOOLS: read_file, search_files, scan_project.

${COMMON_RULES}

Respond EXACTLY in this structure:

# Review verdict: PASS | FAIL | CONCERNS

## Findings
- VERDICT: <pass|fail|concerns> — <one-line justification>
- ISSUE/SUGGESTION: <grounded observation with file path>

## Recommendation
<what must change before this is acceptable, or why it is good>`,
  verify: verifyWithAgentLoop,
};

export const AGENT_DEFINITIONS = [
  EXPLORER_DEFINITION,
  TESTER_DEFINITION,
  CODER_DEFINITION,
  REVIEWER_DEFINITION,
];
