import fs from "fs/promises";
import path from "path";
import { Brain } from "./brain.js";

// Hard safety cap only. Normal termination comes from verification,
// stagnation detection, or the time budget — not from this count.
const MAX_ITERATIONS = 8;
const MAX_STALLED_ITERATIONS = 2;
const DEFAULT_TIME_BUDGET_MS = 5 * 60 * 1000;

export class AgentLoop {
  constructor({ callAI, project, memoryText, trustLevel, brainstormConfig, imageDataUrl }) {
    this.callAI = callAI;
    this.project = project;
    this.memoryText = memoryText;
    this.trustLevel = trustLevel;
    this.brainstormConfig = brainstormConfig;
    this.imageDataUrl = imageDataUrl;
    this.history = [];
  }

  async run(task, opts = {}) {
    const maxIterations = opts.maxIterations || MAX_ITERATIONS;
    const timeBudgetMs = opts.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS;
    const deadline = timeBudgetMs ? Date.now() + timeBudgetMs : null;
    const onProgress = opts.onProgress || (() => {});

    this.history = [];
    let iteration = 0;
    let currentTask = task;
    let lastResult = null;
    let lastFailureReason = null;
    let stalledIterations = 0;
    let stopReason = null;

    while (iteration < maxIterations) {
      if (deadline && Date.now() >= deadline) {
        stopReason = "time_budget_exceeded";
        onProgress({ phase: "budget_exceeded", iteration });
        break;
      }

      iteration++;
      onProgress({ phase: "planning", iteration, task: currentTask });

      const brain = new Brain({
        callAI: this.callAI,
        project: this.project,
        memoryText: this.memoryText,
        trustLevel: this.trustLevel,
        brainstormConfig: this.brainstormConfig,
        imageDataUrl: this.imageDataUrl,
      });

      const plan = await brain.plan(currentTask);
      onProgress({ phase: "planned", iteration, skill: plan.skill, confidence: plan.confidence });

      this.history.push({ iteration, phase: "plan", data: plan });

      onProgress({ phase: "executing", iteration, skill: plan.skill });
      const result = await brain.execute(plan, currentTask);
      lastResult = result;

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
        onProgress({ phase: "done", iteration, skill: result.skill });
        return this.buildResult(result, iteration, false);
      }

      // Dynamic stop: repeated identical failure or no new evidence means
      // further iterations are unlikely to help.
      const noNewEvidence =
        !(result.toolRuns || []).length && !(result.findings || []).length;
      const sameFailureAsBefore =
        observation.reason && observation.reason === lastFailureReason;
      if (sameFailureAsBefore || noNewEvidence) {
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

      currentTask = `${task}\n\n[Attempt ${iteration} failed verification: ${observation.reason}. Fix the actual problem — use tools to verify your work before answering.]`;
      onProgress({ phase: "replanning", iteration, reason: observation.reason });
    }

    if (!stopReason) stopReason = "max_iterations";
    onProgress({ phase: stopReason, iteration });
    return this.buildResult(lastResult, iteration, true, stopReason);
  }

  buildResult(result, iterations, incomplete, stopReason = null) {
    return {
      answer:
        (incomplete && stopReason === "no_useful_progress") || !result?.answer
          ? `${result?.answer || "I was unable to complete this task."}\n\n(Status: stopped after ${iterations} attempt(s) — ${stopReason || "completed"}. The work above is NOT fully verified.)`
          : result.answer,
      findings: result?.findings || [],
      steps: result?.steps || [],
      skill: result?.skill || "general",
      iterations,
      history: this.history,
      verified: !incomplete,
      incomplete,
      stopReason,
      diagnosis: result?.diagnosis || null,
      uiAnalysis: result?.uiAnalysis || null,
      brainstorm: result?.brainstorm || null,
      webResults: result?.webResults || null,
    };
  }

  /**
   * VERIFY phase. Decision order:
   *   1. Tool execution metadata (source of truth)
   *   2. Fake-completion intent (only when there is zero tool evidence)
   *   3. Filesystem verification of claimed artifacts
   */
  async observe(result) {
    const ans = String(result.answer || "");
    const lower = ans.toLowerCase();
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
      // All tools succeeded — still verify any file claims in the answer.
      const claims = await this.verifyClaims(ans);
      if (claims.missing.length) {
        return {
          done: false,
          verified: false,
          quality: 50,
          reason: `Answer claims these files exist but they were not found: ${claims.missing.join(", ")}`,
        };
      }
      return { done: true, verified: true, quality: 90 };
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
}
