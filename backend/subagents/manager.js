// SubagentManager — the ONLY way work enters the subagent subsystem.
// Enforces the Phase-1 safety envelope:
//
//   maxDepth = 1        subagents can never spawn subagents
//   maxConcurrent = 2   extra delegations queue FIFO, abort-aware
//   cancellation        parent signal propagates into the run
//   ledger              every delegation is recorded for aggregation
//
// Every call returns a structured SubagentResult — never throws.

import { createSubagentContext } from "./context.js";
import { createSubagentResult, nextSubagentTaskId } from "./result.js";
import { RESULT_LIMITS } from "./constants.js";

export class SubagentManager {
  constructor({ registry, runner, maxConcurrent = 2, maxDepth = 1 } = {}) {
    if (!registry) throw new Error("SubagentManager requires a registry");
    if (!runner) throw new Error("SubagentManager requires a runner");
    this.registry = registry;
    this.runner = runner;
    this.maxConcurrent = Math.max(1, Math.round(maxConcurrent) || 2);
    this.maxDepth = Math.max(0, Math.round(maxDepth));
    this.activeCount = 0;
    this.#queue = [];
    this.#ledger = [];
  }

  #queue;
  #ledger;

  /**
   * @param {object} opts
   * @param {string} opts.agent            Registered agent name
   * @param {string} opts.task             Self-contained instructions
   * @param {object|null} [opts.project]   { name, path }
   * @param {Function} [opts.callAI]       Provider call from the parent scope
   * @param {number} [opts.parentTrustLevel] Parent trust (1-3); caps child perms
   * @param {number} [opts.depth]          Caller's delegation depth (main = 0)
   * @param {AbortSignal} [opts.signal]    Parent cancellation
   * @param {number} [opts.timeBudgetMs]
   * @param {number} [opts.iterationLimit]
   * @returns {Promise<object>} SubagentResult
   */
  async delegate(opts = {}) {
    const started = Date.now();
    const {
      agent,
      task,
      project = null,
      callAI = null,
      parentTrustLevel = 2,
      depth = 0,
      signal = null,
      timeBudgetMs,
      iterationLimit,
    } = opts;

    const taskId = nextSubagentTaskId();
    const definition = this.registry.get(agent);

    // Contract-first rejections: invalid requests come back as results so
    // the main agent can read WHY instead of catching exceptions.
    if (!definition) {
      return this.#reject(taskId, String(agent || ""), task,
        `Unknown subagent "${agent}". Available: ${this.registry.names().join(", ")}.`);
    }
    if (depth >= this.maxDepth) {
      return this.#reject(taskId, definition.name, task,
        `Delegation depth limit reached (maxDepth=${this.maxDepth}) — do the work directly.`);
    }
    if (!task || !String(task).trim()) {
      return this.#reject(taskId, definition.name, task,
        "Delegation requires a non-empty, self-contained task description.");
    }
    if (typeof callAI !== "function") {
      return this.#reject(taskId, definition.name, task,
        "Delegation requires a model provider (callAI) in the current context.");
    }
    if (signal?.aborted) {
      return createSubagentResult({
        ok: false,
        agent: definition.name,
        taskId,
        task,
        incomplete: true,
        stopReason: "cancelled",
        error: "Cancelled before start",
      });
    }

    let context;
    try {
      context = createSubagentContext({
        taskId,
        definition,
        task,
        project,
        callAI,
        parentTrustLevel,
        depth,
        signal,
        timeBudgetMs,
        iterationLimit,
      });
    } catch (err) {
      return this.#reject(taskId, definition.name, task, String(err?.message || err));
    }

    try {
      await this.#acquire(signal);
    } catch {
      return createSubagentResult({
        ok: false,
        agent: definition.name,
        taskId,
        task,
        incomplete: true,
        stopReason: "cancelled",
        error: "Cancelled while waiting for a concurrency slot",
      });
    }
    try {
      const result = await this.runner.run(definition, context);
      this.#record(result, Date.now() - started);
      return result;
    } finally {
      this.#release();
    }
  }

  /** Delegation ledger (most recent last, capped). */
  getLedger() {
    return [...this.#ledger];
  }

  /** Aggregate stats across all delegations handled by this manager. */
  stats() {
    const byAgent = {};
    const totals = { total: 0, ok: 0, verified: 0, incomplete: 0 };
    for (const entry of this.#ledger) {
      totals.total++;
      if (entry.ok) totals.ok++;
      if (entry.verified) totals.verified++;
      if (entry.incomplete) totals.incomplete++;
      byAgent[entry.agent] = byAgent[entry.agent] || { total: 0, verified: 0 };
      byAgent[entry.agent].total++;
      if (entry.verified) byAgent[entry.agent].verified++;
    }
    return { ...totals, byAgent };
  }

  #record(result, wallMs) {
    this.#ledger.push({
      taskId: result.taskId,
      agent: result.agent,
      task: result.task.slice(0, 200),
      ok: result.ok === true,
      verified: result.verified === true,
      incomplete: result.incomplete === true,
      stopReason: result.stopReason,
      changed: result.changed === true,
      toolCalls: result.evidence?.toolCalls ?? 0,
      durationMs: wallMs,
      timestamp: Date.now(),
    });
    if (this.#ledger.length > RESULT_LIMITS.ledgerEntries) {
      this.#ledger.splice(0, this.#ledger.length - RESULT_LIMITS.ledgerEntries);
    }
  }

  #reject(taskId, agentName, task, message) {
    return createSubagentResult({
      ok: false,
      agent: agentName || "unknown",
      taskId,
      task,
      incomplete: true,
      stopReason: "blocked",
      error: message,
    });
  }

  /** FIFO slot acquisition; waiting is aborted with the parent signal. */
  async #acquire(signal) {
    if (this.activeCount < this.maxConcurrent) {
      this.activeCount++;
      return;
    }
    await new Promise((resolve, reject) => {
      const entry = { resolve, reject };
      if (signal) {
        entry.onAbort = () => {
          const i = this.#queue.indexOf(entry);
          if (i >= 0) this.#queue.splice(i, 1);
          reject(new Error("cancelled while waiting for a concurrency slot"));
        };
        if (signal.aborted) return entry.onAbort();
        signal.addEventListener("abort", entry.onAbort, { once: true });
      }
      this.#queue.push(entry);
    });
    this.activeCount++;
  }

  #release() {
    const next = this.#queue.shift();
    if (next) next.resolve();
    else this.activeCount--;
  }
}
