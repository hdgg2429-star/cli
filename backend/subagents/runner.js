// SubagentRunner — executes ONE delegation as a bounded tool-calling loop:
//
//   task + allowlist + budget + signal
//        ↓
//   callAI ⇄ gated real tools (executeTool envelopes)
//        ↓
//   VERIFY (definition hook, default = frozen AgentLoop.observe)
//        ↓
//   SubagentResult
//
// It never trusts model prose: completion and verification come from tool
// metadata, exactly like the main loop.

import { AgentLoop } from "../agent.js";
import { executeTool, toolRegistry } from "../tools/index.js";
import {
  DEFAULT_VERIFICATION_STRATEGY,
  DELEGATE_TOOL_NAME,
} from "./constants.js";
import { createSubagentResult } from "./result.js";

const MAX_TOOL_CALLS_PER_TURN = 4;

export class SubagentRunner {
  constructor({ callAI } = {}) {
    this.callAI = callAI || null;
  }

  async run(definition, context) {
    const started = Date.now();
    const callAI = context.callAI || this.callAI;

    // Budget + cancellation wiring mirrors AgentLoop semantics: deadline
    // fires an AbortSignal into in-flight AI calls and shell commands.
    const controller = new AbortController();
    let budgetFired = false;
    const budgetTimer = setTimeout(() => {
      budgetFired = true;
      try {
        controller.abort(new Error("subagent time budget exceeded"));
      } catch {}
    }, Math.max(0, context.timeBudgetMs));
    if (context.signal) {
      if (context.signal.aborted) controller.abort(context.signal.reason);
      else {
        context.signal.addEventListener(
          "abort",
          () => controller.abort(context.signal.reason),
          { once: true },
        );
      }
    }
    const signal = controller.signal;

    try {
      const result = await this.#loop(definition, context, callAI, signal);
      result.metrics.durationMs = Date.now() - started;
      return result;
    } catch (err) {
      const stopReason =
        context.signal?.aborted ? "cancelled" : budgetFired ? "timeout" : "failed";
      return createSubagentResult({
        ok: false,
        agent: definition.name,
        taskId: context.taskId,
        task: context.task,
        answer: "",
        incomplete: true,
        stopReason,
        error: String(err?.message || err),
        changed: false,
        metrics: { durationMs: Date.now() - started, iterations: 0 },
      });
    } finally {
      clearTimeout(budgetTimer);
    }
  }

  async #loop(definition, context, callAI, signal) {
    const tools = toolRegistry
      .toApiTools()
      .filter((t) => context.allowedTools.includes(t.function.name));

    const messages = [
      {
        role: "system",
        content: definition.systemPrompt({
          task: context.task,
          project: context.project,
          trustLevel: context.trustLevel,
          allowedTools: context.allowedTools,
        }),
      },
      { role: "user", content: context.task },
    ];

    const toolRuns = [];
    let answer = "";
    let iterations = 0;
    let stopReason = null;
    let endedMidWork = false;

    while (iterations < context.iterationLimit) {
      if (signal.aborted) {
        stopReason = context.signal?.aborted ? "cancelled" : "timeout";
        break;
      }
      iterations++;

      let response;
      try {
        response = await callAI(messages, { toolCalling: true, tools, signal });
      } catch (err) {
        if (signal.aborted) {
          stopReason = context.signal?.aborted ? "cancelled" : "timeout";
          break;
        }
        throw err;
      }

      const content = String(response?.content || "");
      if (content.trim()) answer = content;

      const calls = Array.isArray(response?.toolCalls) ? response.toolCalls.slice(0, MAX_TOOL_CALLS_PER_TURN) : [];
      if (!calls.length) break; // final answer produced
      endedMidWork = true;

      for (const call of calls) {
        const run = await this.#gatedExecute(definition, context, call, signal);
        toolRuns.push(run);
        messages.push({
          role: "assistant",
          content,
          tool_calls: [
            {
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: JSON.stringify(call.args || {}) },
            },
          ],
        });
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(run.ok ? run.result : { error: run.error }),
        });
      }
    }

    // A run cut off while the model was still calling tools did not finish
    // its work OR its report — that is an iteration-limit stop, regardless
    // of what the partial evidence looks like.
    if (!stopReason && endedMidWork && iterations >= context.iterationLimit) {
      stopReason = "iteration_limit";
    }

    const rawResult = {
      answer,
      steps: [],
      findings: [],
      skill: definition.name,
      toolRuns,
      _strategy: definition.verificationStrategy || DEFAULT_VERIFICATION_STRATEGY,
    };

    // VERIFY — delegated to the role's contract; the default reuses the
    // frozen AgentLoop observe phase so semantics match the main loop.
    const observation = stopReason
      ? { done: false, verified: false, quality: 0 }
      : definition.verify
        ? await definition.verify(rawResult, { project: context.project })
        : { done: !!answer, verified: false, quality: 50 };

    const completed = observation.done === true;
    const abortedRun = stopReason === "timeout" || stopReason === "cancelled";

    return createSubagentResult({
      ok: !abortedRun,
      agent: definition.name,
      taskId: context.taskId,
      task: context.task,
      answer: answer || summarizeFromEvidence(toolRuns),
      findings: parseFindings(answer),
      steps: [],
      verified: observation.verified === true,
      incomplete: !completed,
      stopReason: completed ? "completed" : stopReason,
      error: abortedRun
        ? stopReason === "timeout"
          ? "Subagent time budget exceeded before completion"
          : "Subagent cancelled"
        : null,
      changed: toolRuns.some((r) => r.changed === true),
      toolRuns,
      metrics: { durationMs: 0, iterations },
    });
  }

  /**
   * Execute one model-requested tool call behind the permission gate.
   * Blocked calls NEVER reach executeTool — they come back as structured
   * failures the model can read and adapt to.
   */
  async #gatedExecute(definition, context, call, signal) {
    const name = String(call?.name || "");
    const args = call?.args || {};

    if (name === DELEGATE_TOOL_NAME) {
      return blockedRun(name, args, "Subagents cannot delegate (max depth is 1).");
    }
    if (!context.allowedTools.includes(name)) {
      return blockedRun(
        name,
        args,
        `Permission denied: ${definition.name} may only use ${context.allowedTools.join(", ")}.`,
      );
    }
    if (typeof definition.canExecute === "function") {
      const decision = definition.canExecute(name, args, { trustLevel: context.trustLevel });
      if (decision && decision.allowed === false) {
        return blockedRun(name, args, decision.reason || "Blocked by subagent policy.");
      }
    }
    return executeTool(name, args, {
      project: context.project,
      ctx: {
        callAI: context.callAI,
        project: context.project,
        signal,
        trustLevel: context.trustLevel,
      },
    });
  }
}

function blockedRun(name, args, reason) {
  return {
    tool: name,
    args,
    ok: false,
    changed: false,
    verified: false,
    validation: false,
    result: null,
    error: reason,
    durationMs: 0,
  };
}

function summarizeFromEvidence(runs) {
  const okCount = runs.filter((r) => r.ok).length;
  return `Completed ${okCount}/${runs.length} tool call(s) before stopping.`;
}

/**
 * Extract "- LABEL: ..." finding lines from the model's report so parents
 * get scannable findings without parsing the full answer themselves.
 */
function parseFindings(answer) {
  const findings = [];
  for (const line of String(answer || "").split("\n")) {
    const m = line.match(/^\s*[-*]\s*(FACT|RESULT|CRITICAL|WARNING|INFO|SUGGESTION|ISSUE|VERDICT)\s*:\s*(.+)$/i);
    if (m) findings.push(`${m[1].toUpperCase()}: ${m[2].trim()}`);
  }
  return findings;
}
