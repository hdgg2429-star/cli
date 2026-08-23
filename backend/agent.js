import fs from "fs/promises";
import path from "path";
import { Brain } from "./brain.js";

// Hard safety cap only. Normal termination comes from verification,
// stagnation detection, or the time budget — not from this count.
const MAX_ITERATIONS = 8;
const MAX_STALLED_ITERATIONS = 2;
const DEFAULT_TIME_BUDGET_MS = 5 * 60 * 1000;

// Commands that inspect/validate rather than change project state.
const VALIDATION_CMD_RE =
  /\b(?:npm (?:test|run (?:test|build|lint|typecheck|check|verify))|(?:npx\s+)?(?:tsc(?:\s+--noEmit)?|eslint|oxlint)|node --check|pytest|(?:python -m )?pytest|git (?:diff|status|show)|(?:ls|dir|cat|type|Get-ChildItem|Get-Content)\b)/i;

export class AgentLoop {
  constructor({ callAI, project, memoryText, trustLevel, brainstormConfig, imageDataUrl, BrainClass, contextManager }) {
    this.callAI = callAI;
    this.project = project;
    this.memoryText = memoryText;
    this.trustLevel = trustLevel;
    this.brainstormConfig = brainstormConfig;
    this.imageDataUrl = imageDataUrl;
    // Injectable for end-to-end tests that script model behavior.
    this.BrainClass = BrainClass || Brain;
    // Optional Phase-3 seam: bounded evidence/decision carry-over between
    // iterations. The loop's control flow is unchanged without it.
    this.contextManager = contextManager || null;
    this.history = [];
  }

  async run(task, opts = {}) {
    const maxIterations = opts.maxIterations || MAX_ITERATIONS;
    // SEMANTICS: the budget is an ITERATION-START check, not a hard wall-clock
    // guarantee. An iteration already in flight (AI call + tool execution) is
    // allowed to finish; worst-case overrun is one full iteration. At the
    // deadline an AbortSignal IS fired into in-flight AI calls and shell
    // commands — providers and tools that honor it stop early; anything that
    // ignores the signal still runs to completion.
    const timeBudgetMs = opts.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS;
    const deadline = timeBudgetMs ? Date.now() + timeBudgetMs : null;
    const onProgress = opts.onProgress || (() => {});

    const controller = new AbortController();
    let budgetTimer = null;
    if (deadline) {
      budgetTimer = setTimeout(() => {
        try {
          controller.abort(new Error("time budget exceeded"));
        } catch {}
      }, Math.max(0, deadline - Date.now()));
    }
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort(opts.signal.reason);
      else opts.signal.addEventListener("abort", () => controller.abort(opts.signal.reason), { once: true });
    }
    const signal = controller.signal;

    this.history = [];
    if (this.contextManager) this.contextManager.setTask(task);
    let iteration = 0;
    let currentTask = task;
    let lastResult = null;
    let lastFailureReason = null;
    let stalledIterations = 0;
    let stopReason = null;

    // Recovery ledger: tracks what each iteration actually did so we can
    // detect repeated identical tool calls and score progress structurally
    // instead of comparing failure strings alone.
    const seenCallFingerprints = new Map();
    const touchedPaths = new Set();

    // Observability: wall-clock and per-iteration timing
    const runStarted = Date.now();
    const iterDurations = [];
    let totalToolCalls = 0;
    let totalToolTimeMs = 0;
    let verificationFailures = 0;

    try {
    while (iteration < maxIterations) {
      if (signal.aborted) {
        stopReason = opts.signal?.aborted ? "cancelled" : "time_budget_exceeded";
        onProgress({ phase: stopReason, iteration });
        break;
      }
      if (deadline && Date.now() >= deadline) {
        stopReason = "time_budget_exceeded";
        onProgress({ phase: "budget_exceeded", iteration });
        break;
      }

      iteration++;
      const iterStarted = Date.now();
      onProgress({
        phase: "planning",
        iteration,
        task: currentTask,
        ...(deadline ? { budgetRemainingMs: Math.max(0, deadline - Date.now()) } : {}),
      });

      const brain = new this.BrainClass({
        callAI: this.callAI,
        project: this.project,
        memoryText: this.memoryText,
        trustLevel: this.trustLevel,
        brainstormConfig: this.brainstormConfig,
        imageDataUrl: this.imageDataUrl,
        contextBlock: this.contextManager ? this.contextManager.build() : "",
      });

      // Brain.plan never throws (it falls back to the skill router).
      const plan = await brain.plan(currentTask, { signal });
      onProgress({ phase: "planned", iteration, skill: plan.skill, confidence: plan.confidence });

      this.history.push({ iteration, phase: "plan", data: plan });

      onProgress({ phase: "executing", iteration, skill: plan.skill });
      const result = await brain.execute(plan, currentTask, { signal });
      lastResult = result;

      // Feed the ContextManager so later iterations see compacted evidence
      // instead of relying on unbounded failure-note accumulation.
      if (this.contextManager) {
        this.contextManager.addToolRuns(result.toolRuns || []);
        for (const finding of result.findings || []) {
          if (typeof finding === "string" && /^(CRITICAL|WARNING)/i.test(finding)) {
            this.contextManager.addDecision(finding);
          }
        }
        if (result.subagentRuns) {
          for (const sr of result.subagentRuns) this.contextManager.addSubagentResult(sr);
        }
      }

      this.history.push({
        iteration,
        phase: "execute",
        data: {
          skill: result.skill,
          hasAnswer: !!result.answer,
          toolRuns: (result.toolRuns || []).map((r) => ({ tool: r.tool, ok: r.ok })),
        },
      });

      // VERIFY — completion is decided from tool execution metadata and
      // filesystem state, never from answer length.
      const observation = await this.observe(result);
      this.history.push({ iteration, phase: "verify", data: observation });

      onProgress({
        phase: "observed",
        iteration,
        done: observation.done,
        verified: observation.verified,
        quality: observation.quality,
      });

      if (observation.done) {
        // Record success iteration timing before returning
        const iterDuration = Date.now() - iterStarted;
        iterDurations.push(iterDuration);
        totalToolCalls += (result.toolRuns || []).length;
        totalToolTimeMs += (result.toolRuns || []).reduce((s, r) => s + (r.durationMs || 0), 0);
        this.history[this.history.length - 1].durationMs = iterDuration;
        onProgress({ phase: "done", iteration, skill: result.skill, verified: observation.verified, durationMs: iterDuration });
        // Preserve the observation's verified semantics — done does NOT
        // imply verified (e.g. informational answers are done but unverified).
        return this.buildResult(result, iteration, false, null, observation.verified, {
          iterDurations, totalToolCalls, totalToolTimeMs, verificationFailures,
          totalDurationMs: Date.now() - runStarted,
        });
      }

      // Observability + dynamic stop bookkeeping
      const iterDuration = Date.now() - iterStarted;
      iterDurations.push(iterDuration);
      totalToolCalls += (result.toolRuns || []).length;
      totalToolTimeMs += (result.toolRuns || []).reduce((s, r) => s + (r.durationMs || 0), 0);
      verificationFailures++;
      this.history[this.history.length - 1].durationMs = iterDuration;
      this.history[this.history.length - 2].durationMs = iterDuration; // execute shares it

      // Dynamic stop: structural progress scoring + repeated identical calls.
      const runs = result.toolRuns || [];

      let repeatedCalls = 0;
      for (const r of runs) {
        const fp = `${r.tool}|${stableKey(r.args)}`;
        const n = (seenCallFingerprints.get(fp) || 0) + 1;
        seenCallFingerprints.set(fp, n);
        if (n >= 2) repeatedCalls++;
      }
      let newPaths = 0;
      for (const r of runs) {
        if (this.mutatedRun(r)) {
          const p = String(r.args?.path || "").trim();
          if (p && !touchedPaths.has(p)) {
            touchedPaths.add(p);
            newPaths++;
          }
        }
      }
      const validationCount = runs.filter((r) => this.validatingRun(r)).length;

      // Progress = new files changed, or fresh evidence produced. Repeating
      // the same call with the same args counts NEGATIVE.
      const progressScore =
        newPaths * 2 +
        validationCount -
        repeatedCalls * 2 +
        ((result.findings || []).length ? 1 : 0);

      const noNewEvidence =
        !runs.length && !(result.findings || []).length;
      const sameFailureAsBefore =
        observation.reason && observation.reason === lastFailureReason;
      if (
        progressScore <= 0 ||
        sameFailureAsBefore ||
        noNewEvidence
      ) {
        stalledIterations++;
      } else {
        stalledIterations = 0;
      }
      lastFailureReason = observation.reason;

      if (stalledIterations >= MAX_STALLED_ITERATIONS) {
        stopReason = "no_useful_progress";
        onProgress({ phase: "stalled", iteration, reason: observation.reason });
        break;
      }

      const repeatWarning = repeatedCalls
        ? ` You have now made ${repeatedCalls} tool call(s) with IDENTICAL arguments as before — repeating them will not change anything; change your approach.`
        : "";
      currentTask = `${task}\n\n[Attempt ${iteration} failed verification: ${observation.reason}. Fix the actual problem — use tools, then VERIFY your work (read back files or run a check/test) before answering.]${repeatWarning}`;
      onProgress({ phase: "replanning", iteration, reason: observation.reason });
    }
    } catch (err) {
      if (signal.aborted && !opts.signal?.aborted) {
        stopReason = "time_budget_exceeded";
      } else if (opts.signal?.aborted) {
        stopReason = "cancelled";
      } else {
        clearTimeout(budgetTimer);
        throw err;
      }
    } finally {
      clearTimeout(budgetTimer);
    }

    if (!stopReason) stopReason = "max_iterations";
    onProgress({ phase: stopReason, iteration });
    return this.buildResult(lastResult, iteration, true, stopReason, null, {
      iterDurations, totalToolCalls, totalToolTimeMs, verificationFailures,
      totalDurationMs: Date.now() - runStarted,
    });
  }

  buildResult(result, iterations, incomplete, stopReason = null, verified = null, _metrics = null) {
    const m = _metrics || { iterDurations: [], totalToolCalls: 0, totalToolTimeMs: 0, verificationFailures: 0, totalDurationMs: 0 };
    const avgIterationMs = m.iterDurations.length ? Math.round(m.totalDurationMs / m.iterDurations.length) : 0;
    return {
      answer:
        (incomplete && stopReason === "no_useful_progress") || !result?.answer
          ? `${result?.answer || "I was unable to complete this task."}\n\n(Status: stopped after ${iterations} attempt(s) — ${stopReason || "completed"}. The work above is NOT fully verified.)`
          : result.answer,
      findings: result?.findings || [],
      steps: result?.steps || [],
      skill: result?.skill || "general",
      // Full envelopes from the final iteration — consumers like project
      // memory need args (changed paths), not just the {tool, ok} summary
      // stored in history.
      toolRuns: result?.toolRuns || [],
      iterations,
      history: this.history,
      // Explicit verified value wins; only fall back to !incomplete when the
      // caller didn't provide one (incomplete results are never verified).
      verified: verified === null ? !incomplete : verified,
      incomplete,
      stopReason,
      diagnosis: result?.diagnosis || null,
      uiAnalysis: result?.uiAnalysis || null,
      brainstorm: result?.brainstorm || null,
      webResults: result?.webResults || null,
      metrics: {
        totalDurationMs: m.totalDurationMs,
        avgIterationMs,
        iterDurations: m.iterDurations,
        toolCalls: m.totalToolCalls,
        toolTimeMs: m.totalToolTimeMs,
        replans: Math.max(0, iterations - 1),
        verificationFailures: m.verificationFailures,
      },
    };
  }

  /**
   * VERIFY phase. Decision order:
   *   1. Tool execution metadata (source of truth)
   *   2. Skill verification strategy (what evidence proves THIS task done)
   *   3. Fake-completion intent (only when there is zero tool evidence)
   *   4. Filesystem verification of claimed artifacts
   */
  async observe(result) {
    const ans = String(result.answer || "");
    const lower = ans.toLowerCase();
    const strategy = this.resolveStrategy(result);
    const toolRuns = Array.isArray(result.toolRuns) ? result.toolRuns : [];
    const okRuns = toolRuns.filter((r) => r.ok);
    const failedRuns = toolRuns.filter((r) => !r.ok);

    // --- 1. Tool metadata is authoritative ---------------------------------
    if (toolRuns.length > 0) {
      if (!okRuns.length) {
        const detail = failedRuns
          .map((f) => `${f.tool}${f.error ? `: ${f.error}` : ""}`)
          .join("; ");
        return {
          done: false,
          verified: false,
          quality: 10,
          reason: `All ${failedRuns.length} tool call(s) failed (${detail})`,
        };
      }
      if (failedRuns.length) {
        const detail = failedRuns
          .map((f) => `${f.tool}${f.error ? `: ${f.error}` : ""}`)
          .join("; ");
        return {
          done: false,
          verified: false,
          quality: 40,
          reason: `${okRuns.length}/${toolRuns.length} tools succeeded but some failed (${detail}) — recover and re-verify`,
        };
      }
      // All tools succeeded — but execution is not outcome. Verify what the
      // run actually produced before granting "verified".

      // Outcome check A: a failing final command is a failing end state.
      const lastCmdRun = [...toolRuns]
        .reverse()
        .find(
          (r) =>
            r.ok &&
            r.tool === "execute_command" &&
            Number.isFinite(r.exitCode),
        );
      if (lastCmdRun && lastCmdRun.exitCode !== 0) {
        return {
          done: false,
          verified: false,
          quality: 45,
          reason: `Last command exited with code ${lastCmdRun.exitCode}${lastCmdRun.args?.command ? ` (${String(lastCmdRun.args.command).slice(0, 80)})` : ""} — fix before finishing`,
        };
      }

      // Outcome check B: an edit we read back and found missing is hard
      // evidence the change did not land.
      const badEdit = toolRuns.find(
        (r) =>
          r.ok &&
          r.tool === "modify_file" &&
          ((r.outcome === "unverified" || r.verified === false)),
      );
      if (badEdit) {
        return {
          done: false,
          verified: false,
          quality: 35,
          reason: `Edit to ${badEdit.args?.path || "file"} did not land (${badEdit.outcomeReason || "read-back verification failed"}) — redo it and confirm`,
        };
      }

      // Outcome check C: claims about files that don't exist.
      const claims = await this.verifyClaims(ans);
      if (claims.missing.length) {
        return {
          done: false,
          verified: false,
          quality: 50,
          reason: `Answer claims these files exist but they were not found: ${claims.missing.join(", ")}`,
        };
      }
      // If the answer's claimed artifacts all exist on disk, that itself is
      // validation for a create/write mutation — don't demand extra work.
      if (claims.claimed.length && !claims.missing.length) {
        return { done: true, verified: true, quality: 85 };
      }

      // Outcome check D: mutations must be followed by inspection/test/diff
      // — unless the skill's strategy says otherwise.
      const lastMutationIdx = this.lastIndexOf(toolRuns, (r) => this.mutatedRun(r));
      if (lastMutationIdx >= 0) {
        const after = toolRuns.slice(lastMutationIdx + 1);
        const validatedAfter = after.some((r) => this.validatingRun(r));
        if (!validatedAfter && strategy.requireValidationAfterMutation !== false) {
          return {
            done: false,
            verified: false,
            quality: 55,
            reason:
              "Changes were executed but never verified afterward — read back the modified file(s), or run tests/build/diff to confirm the outcome",
          };
        }
        if (!validatedAfter && strategy.requireValidationAfterMutation === false) {
          return { done: true, verified: false, quality: 65, note: "Mutation completed without validation evidence per skill strategy" };
        }

        // Relevance check: path-bearing mutations must be confirmed by a
        // whole-project command (test/lint/diff) or an inspection of the
        // mutated paths themselves. "Modified A, then read B" proves nothing.
        const mutatedPaths = new Set(
          toolRuns
            .filter((r) => this.mutatedRun(r) && r.args?.path)
            .map((r) => String(r.args.path).replace(/\\/g, "/").toLowerCase()),
        );
        if (mutatedPaths.size) {
          const cmdValidation = after.some(
            (r) => this.validatingRun(r) && r.tool === "execute_command",
          );
          const inspections = after.filter(
            (r) =>
              this.validatingRun(r) &&
              ["read_file", "search_files", "analyze_image"].includes(r.tool),
          );
          if (
            !cmdValidation &&
            inspections.length &&
            !inspections.some((r) =>
              mutatedPaths.has(String(r.args?.path || "").replace(/\\/g, "/").toLowerCase()),
            )
          ) {
            return {
              done: false,
              verified: false,
              quality: 50,
              reason: `Verified unrelated file(s) instead of the change — inspect ${[...mutatedPaths].join(", ")} (read back or run tests)`,
            };
          }
        }
        return { done: true, verified: true, quality: 90 };
      }

      // Outcome check E: change-claims with zero mutating tools are
      // suspicious ("I fixed the login bug" + only npm test ran).
      if (
        /\b(fixed|patched|refactored|rewrote|implemented)\b/i.test(ans) &&
        okRuns.some((r) => r.tool === "execute_command")
      ) {
        return {
          done: true,
          verified: false,
          quality: 60,
          note: "Answer claims code changes but no mutating tool ran — treat as unverified",
        };
      }

      // Tail: read-only sessions (search, scan, web) produce answers worth
      // having but nothing state-changing to verify.
      return {
        done: true,
        verified: false,
        quality: 75,
        note: "Informational result — no state-changing work to verify",
      };
    }

    // --- 2. No tools ran. Intent phrases are only meaningful here ----------
    // (with real tool evidence they would be false positives, e.g. quoting
    // what someone else said). Quoted segments are ignored.
    const unquoted = lower.replace(/["'“”«»][^"'“”«»]*["'“”«»]/g, " ");
    const intentPhrases = [
      "ginagawa ko na",
      "ginagawa na",
      "gagawin ko na",
      "i will create",
      "i'll create",
      "i will write",
      "i'll write",
    ];
    if (
      intentPhrases.some((p) => unquoted.includes(p)) &&
      !lower.includes("need more info")
    ) {
      return {
        done: false,
        verified: false,
        quality: 20,
        reason: "Answer promises future work instead of performing it — use tools to actually do it",
      };
    }

    // --- 3. Verify claimed artifacts even without tool runs ----------------
    if (this.project) {
      const claims = await this.verifyClaims(ans);
      if (claims.claimed.length && claims.missing.length) {
        return {
          done: false,
          verified: false,
          quality: 30,
          reason: `Answer claims file(s) ${claims.missing.join(", ")} but they do not exist in the project`,
        };
      }
      // Claims made AND all verified on disk → genuinely complete.
      if (claims.claimed.length && !claims.missing.length) {
        return { done: true, verified: true, quality: 85 };
      }
    }

    // --- 4. Plain informational answers (chat / Q&A) -----------------------
    const explicitNeedInfo =
      lower.includes("need more info") || lower.includes("need data or tools");
    if (explicitNeedInfo) {
      return {
        done: false,
        verified: false,
        quality: 20,
        reason: "Insufficient information to complete the task",
      };
    }
    if (ans.trim().length >= 20) {
      return { done: true, verified: false, quality: 70 };
    }

    return { done: false, verified: false, quality: 0, reason: "Result was empty or too short" };
  }

  /**
   * Extract filesystem claims ("created src/foo.js", "wrote X", Tagalog
   * equivalents) from the answer and check them against the project root.
   * Returns { claimed: [...], missing: [...] }.
   */
  async verifyClaims(answer) {
    const claimed = new Set();
    const claimRe = /(?:created|wrote|saved|updated|modified|generated|gumawa(?:\s+ng)?|ginawa(?:\s+ng)?)\s+(?:the\s+|a\s+|new\s+|ang\s+)?(?:file\s+)?([A-Za-z0-9_\-./\\]+\.[A-Za-z0-9]{1,10})/gi;
    let m;
    while ((m = claimRe.exec(String(answer || ""))) !== null) {
      const rel = m[1].replace(/^[./\\]+/, "");
      // Skip things that clearly aren't project paths
      if (/^(https?:|node_modules|http)/i.test(rel)) continue;
      claimed.add(rel);
    }
    if (!claimed.size || !this.project?.path) {
      return { claimed: [...claimed], missing: [] };
    }
    const missing = [];
    for (const rel of claimed) {
      const abs = path.resolve(this.project.path, rel);
      const inside = path.relative(this.project.path, abs);
      if (inside.startsWith("..") || path.isAbsolute(inside)) continue;
      try {
        const st = await fs.stat(abs);
        if (!st.isFile()) missing.push(rel);
      } catch {
        missing.push(rel);
      }
    }
    return { claimed: [...claimed], missing };
  }

  /**
   * The skill's verification contract, or a safe default for results that
   * don't carry one.
   */
  resolveStrategy(result) {
    return (
      result?._strategy || {
        requireValidationAfterMutation: true,
        validators: ["test", "diff", "readback"],
      }
    );
  }

  /** Did this run change project state? Structured field wins; heuristic fallback for legacy runs. */
  mutatedRun(run) {
    if (!run?.ok) return false;
    if (typeof run.changed === "boolean") return run.changed;
    // Structured validation intent beats the legacy regex — an explicitly
    // validating run (npm test, node x.test.js...) is NOT a mutation.
    if (run.validation === true) return false;
    return this.isMutation(run);
  }

  /** Does this run produce outcome evidence? Structured field wins; heuristic fallback. */
  validatingRun(run) {
    if (typeof run?.validation === "boolean") return run.validation && run.ok !== false;
    return this.isValidation(run);
  }

  /**
   * Did this run change project state? Legacy heuristic — used only when a
   * run has no structured `changed` field.
   */
  isMutation(run) {
    if (!run?.ok) return false;
    switch (run.tool) {
      case "modify_file":
        return true;
      case "git":
        return String(run.args?.operation || "").toLowerCase() === "commit";
      case "execute_command": {
        const cmd = String(run.args?.command || "");
        if (!cmd) return false;
        return !VALIDATION_CMD_RE.test(cmd);
      }
      default:
        return false;
    }
  }

  /**
   * Does this run produce evidence about the outcome? Legacy heuristic —
   * used only when a run has no structured `validation` field.
   */
  isValidation(run) {
    if (!run?.ok) return false;
    switch (run.tool) {
      case "read_file":
      case "search_files":
      case "scan_project":
      case "analyze_image":
        return true;
      case "git":
        return /^(diff|status|show)$/i.test(String(run.args?.operation || ""));
      case "execute_command":
        return VALIDATION_CMD_RE.test(String(run.args?.command || ""));
      default:
        return false;
    }
  }

  lastIndexOf(arr, predicate) {
    for (let i = arr.length - 1; i >= 0; i--) {
      if (predicate(arr[i], i)) return i;
    }
    return -1;
  }
}

// Deterministic key for a tool call's arguments — used to detect the model
// repeating identical calls across iterations.
function stableKey(args) {
  if (!args || typeof args !== "object") return "";
  const keys = Object.keys(args).sort();
  return keys.map((k) => `${k}=${String(args[k]).slice(0, 120)}`).join("&");
}
