// ContextManager (Phase 3) — keeps long multi-step work inside the context
// window without losing the plot.
//
// It controls:
//   Conversation + Files + Tool Results + Memory + Subagent Results + Task
//
// Priority order (what survives compaction first → last):
//   1. Current task          never dropped
//   2. Recorded decisions    never dropped
//   3. Current files         truncated per-file, lowest value dropped first
//   4. Recent tool results   newest stay detailed, older collapse to lines
//   5. Subagent results      oldest dropped first
//   6. Relevant memory       progressively tail-truncated
//   7. Older conversation    oldest halves drop first
//
// Compaction is deterministic (no model call): bounded prompts, stable output.

const DEFAULTS = {
  maxChars: 24000,
  maxFileChars: 6000,
  recentToolResults: 4,
  maxTurns: 8,
  maxTurnChars: 800,
};

export class ContextManager {
  constructor(options = {}) {
    this.options = { ...DEFAULTS, ...options };
    this.task = "";
    this.files = [];
    this.toolRuns = [];
    this.subagentResults = [];
    this.memoryText = "";
    this.conversation = [];
    this.decisions = [];
  }

  setTask(task) {
    this.task = String(task || "");
    return this;
  }

  /** files: [{ path, content }] — order by importance; later entries drop first */
  setFiles(files = []) {
    this.files = (files || [])
      .filter((f) => f && f.path)
      .map((f) => ({
        path: String(f.path),
        content: String(f.content ?? "").slice(0, this.options.maxFileChars),
        truncated: String(f.content ?? "").length > this.options.maxFileChars,
      }));
    return this;
  }

  /** run: an executeTool envelope ({ tool, args, ok, changed, exitCode, error }) */
  addToolRun(run) {
    if (run && run.tool) this.toolRuns.push(run);
    return this;
  }

  addToolRuns(runs = []) {
    for (const r of runs || []) this.addToolRun(r);
    return this;
  }

  /** result: a structured SubagentResult */
  addSubagentResult(result) {
    if (!result) return this;
    this.subagentResults.push({
      agent: result.agent,
      ok: result.ok === true,
      verified: result.verified === true,
      incomplete: result.incomplete === true,
      answer: String(result.answer || ""),
      findings: result.findings || [],
    });
    return this;
  }

  setMemory(text) {
    this.memoryText = String(text || "");
    return this;
  }

  /** turns: [{ role, content }] oldest-first */
  setConversation(turns = []) {
    this.conversation = (turns || [])
      .filter((t) => t && t.content)
      .map((t) => ({
        role: t.role === "user" ? "user" : "assistant",
        content: String(t.content),
      }));
    return this;
  }

  /** Important decisions survive all compaction. */
  addDecision(text) {
    const clean = String(text || "").trim();
    if (clean) this.decisions.push(clean.slice(0, 300));
    return this;
  }

  /**
   * Assemble the context block within the character budget. Sections enter
   * by priority; each is compacted — then dropped — only when it does not
   * fit. The current task and decisions are always present.
   */
  build({ maxChars } = {}) {
    const budget = Math.max(500, Number(maxChars) || this.options.maxChars);
    let used = 0;
    const out = [];

    const fits = (body) => body.length + 20 + used <= budget;
    const commit = (header, body) => {
      const block = `[${header}]\n${body}`;
      used += block.length;
      out.push(block);
    };

    // 1 + 2. Task and decisions are unconditional.
    commit("CURRENT TASK", this.task.trim().slice(0, Math.max(200, budget - 100)));
    if (this.decisions.length) {
      const body = this.decisions.map((d) => `- ${d}`).join("\n");
      if (fits(body)) commit("DECISIONS", body);
    }

    // 3. Files — drop lowest-value (last) first, never below zero.
    let bodies = this.files.map(
      (f) => `--- ${f.path}${f.truncated ? " (truncated)" : ""} ---\n${f.content}`,
    );
    while (bodies.length && !fits(bodies.join("\n\n"))) bodies.pop();
    if (bodies.length) commit("FILES", bodies.join("\n\n"));

    // 4. Tool results — keep N newest detailed; compact the rest to lines.
    const keep = this.options.recentToolResults;
    const oldRuns = this.toolRuns.slice(0, Math.max(0, this.toolRuns.length - keep));
    const newRuns = this.toolRuns.slice(Math.max(0, this.toolRuns.length - keep));
    bodies = [];
    if (oldRuns.length) {
      bodies.push(`Earlier calls:\n${oldRuns.map(summarizeRun).join("\n")}`);
    }
    bodies.push(...newRuns.map(formatRun));
    while (bodies.length > 1 && !fits(bodies.join("\n\n"))) bodies.shift();
    if (bodies.length === 1 && !fits(bodies[0])) bodies = [];
    if (bodies.length) commit("RECENT TOOL RESULTS", bodies.join("\n\n"));

    // 5. Subagent results — drop oldest first.
    bodies = this.subagentResults.map(formatSubagent);
    while (bodies.length && !fits(bodies.join("\n\n"))) bodies.shift();
    if (bodies.length) commit("SUBAGENT RESULTS", bodies.join("\n\n"));

    // 6. Memory — shrink toward the budget, give up under ~300 chars.
    if (this.memoryText) {
      let mem = this.memoryText;
      while (!fits(mem) && mem.length > 300) {
        mem = `${mem.slice(0, Math.floor(mem.length * 0.7))}\n[...memory truncated...]`;
      }
      if (fits(mem)) commit("MEMORY", mem);
    }

    // 7. Conversation — halve from the oldest side until it fits.
    let turns = this.conversation.slice(-this.options.maxTurns);
    while (turns.length > 1 && !fits(renderTurns(turns))) {
      turns = turns.slice(Math.ceil(turns.length / 2));
    }
    if (turns.length === 1 && !fits(renderTurns(turns))) turns = [];
    if (turns.length) commit("EARLIER CONVERSATION", renderTurns(turns));

    return out.join("\n\n");
  }
}

function renderTurns(turns) {
  return turns
    .map((t) => `${t.role === "user" ? "User" : "Hermes"}: ${t.content.slice(0, 800)}`)
    .join("\n");
}

function formatSubagent(r) {
  const status = r.incomplete ? "incomplete" : r.ok ? "done" : "failed";
  const findings = r.findings?.length
    ? `\nFindings:\n${r.findings.map((f) => `- ${f}`).join("\n")}`
    : "";
  return `${r.agent} [${status}${r.verified ? ", verified" : ""}]: ${String(r.answer).slice(0, 1200)}${findings}`;
}

function summarizeRun(run) {
  const what =
    run.args?.path || run.args?.command || run.args?.query || "";
  const status = run.ok === false ? "FAILED" : "ok";
  const extra =
    Number.isFinite(Number(run.exitCode)) && run.exitCode !== undefined
      ? ` exit=${run.exitCode}`
      : "";
  const change = run.changed === true ? " CHANGED" : "";
  const err = run.error ? ` err="${String(run.error).slice(0, 80)}"` : "";
  return `- ${run.tool}(${String(what).slice(0, 80)}) -> ${status}${extra}${change}${err}`;
}

function formatRun(run) {
  const parts = [`${run.tool}:`, JSON.stringify(run.args || {})];
  parts.push(`ok=${run.ok !== false}`);
  if (run.changed !== null && run.changed !== undefined) parts.push(`changed=${run.changed}`);
  if (run.exitCode !== undefined) parts.push(`exitCode=${run.exitCode}`);
  if (run.error) parts.push(`error=${String(run.error).slice(0, 160)}`);
  const payload = run.result
    ? `\nresult: ${JSON.stringify(run.result).slice(0, 1500)}`
    : "";
  return parts.join(" ") + payload;
}
