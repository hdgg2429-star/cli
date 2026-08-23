// Project Memory (Phase 2) — Hermes remembers useful information per project
// without dumping entire history into every prompt.
//
// Storage lives INSIDE the user's project:
//
//   <project>/.hermes/memory/
//     ├── project.json        durable facts about architecture/conventions
//     ├── tasks.json          what was tried, what worked, what failed
//     ├── preferences.json    user conventions and preferences
//     └── conversation/
//         └── <sessionId>.json  recent turns for continuity
//
// Everything is capped and retrieval is relevance-ranked: the retriever
// selects what fits the CURRENT task instead of replaying everything.

import fs from "fs/promises";
import path from "path";

const MAX_TASKS = 100;
const MAX_FACTS = 200;
const MAX_MESSAGES_PER_SESSION = 200;
const MAX_MESSAGE_CHARS = 2000;
const MAX_OUTCOME_CHARS = 400;

function nowIso() {
  return new Date().toISOString();
}

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, "utf-8"));
  } catch {
    return fallback;
  }
}

async function writeJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 2));
}

export class ProjectMemory {
  constructor(projectPath, { sessionId = "default" } = {}) {
    if (!projectPath) throw new TypeError("ProjectMemory requires a project path");
    this.projectPath = projectPath;
    this.sessionId = String(sessionId || "default").replace(/[^\w.-]+/g, "_");
    this.root = path.join(projectPath, ".hermes", "memory");
    this.conversationDir = path.join(this.root, "conversation");
    this.projectFile = path.join(this.root, "project.json");
    this.tasksFile = path.join(this.root, "tasks.json");
    this.preferencesFile = path.join(this.root, "preferences.json");
  }

  // --- Task memory ---------------------------------------------------------

  async readTasks() {
    const data = await readJson(this.tasksFile, { tasks: [] });
    return Array.isArray(data.tasks) ? data.tasks : [];
  }

  /**
   * Record one attempt at a task. Rows are keyed by normalized task text so
   * retries UPDATE the same row instead of piling up duplicates.
   */
  async recordTaskOutcome({
    task,
    status,
    verified = false,
    outcome = "",
    attempts = 1,
    filesChanged = [],
  }) {
    const text = String(task || "").trim();
    if (!text) return null;
    const tasks = await this.readTasks();
    const key = text.toLowerCase().slice(0, 120);
    let row = tasks.find((t) => t.key === key);
    if (!row) {
      row = {
        id: `t${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`,
        key,
        task: text.slice(0, 300),
        firstAttemptAt: nowIso(),
      };
      tasks.push(row);
    }
    row.status = status === "completed" ? "completed" : "failed";
    row.verified = verified === true;
    row.attempts = Math.max(1, Math.round(Number(attempts)) || 1);
    row.outcome = String(outcome || "").slice(0, MAX_OUTCOME_CHARS);
    row.filesChanged = (filesChanged || []).slice(0, 10).map((f) => String(f));
    row.updatedAt = nowIso();

    if (tasks.length > MAX_TASKS) {
      tasks.splice(0, tasks.length - MAX_TASKS);
    }
    await writeJson(this.tasksFile, { tasks });
    return row;
  }

  /** Relevant prior attempts for a query — answers "what did we already try?". */
  async findRelevantTasks(query, { limit = 5 } = {}) {
    const tokens = new Set(tokenize(query).filter((t) => !STOPWORDS.has(t)));
    const tasks = await this.readTasks();
    if (!tokens.size) return [];
    const scored = tasks
      .map((t) => {
        const haystack = `${t.task} ${t.outcome} ${(t.filesChanged || []).join(" ")}`.toLowerCase();
        let score = 0;
        for (const tok of tokens) if (haystack.includes(tok)) score++;
        return { t, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || (a.t.updatedAt < b.t.updatedAt ? 1 : -1))
      .slice(0, Math.max(1, Math.min(limit, 20)));
    return scored.map((x) => x.t);
  }

  // --- Project memory ------------------------------------------------------

  async getProjectFacts({ query = "", limit = 12 } = {}) {
    const data = await readJson(this.projectFile, { facts: [] });
    let facts = Array.isArray(data.facts) ? data.facts : [];
    const tokens = new Set(tokenize(query).filter((t) => !STOPWORDS.has(t)));
    if (tokens.size && facts.length > limit) {
      facts = facts
        .map((f) => {
          const hay = String(f.text || "").toLowerCase();
          let score = 0;
          for (const tok of tokens) if (hay.includes(tok)) score++;
          return { f, score };
        })
        .sort((a, b) => b.score - a.score)
        .filter((x) => x.score > 0)
        .map((x) => x.f);
    }
    return facts.slice(-limit);
  }

  async addProjectFact(text) {
    const clean = String(text || "").trim().slice(0, 300);
    if (!clean) return false;
    const data = await readJson(this.projectFile, { facts: [] });
    const facts = Array.isArray(data.facts) ? data.facts : [];
    if (facts.some((f) => String(f.text).toLowerCase() === clean.toLowerCase())) {
      return false;
    }
    facts.push({ text: clean, addedAt: nowIso() });
    if (facts.length > MAX_FACTS) facts.splice(0, facts.length - MAX_FACTS);
    await writeJson(this.projectFile, { facts, updatedAt: nowIso() });
    return true;
  }

  // --- User preferences ----------------------------------------------------

  async getPreferences() {
    const data = await readJson(this.preferencesFile, { preferences: {} });
    return data.preferences && typeof data.preferences === "object"
      ? data.preferences
      : {};
  }

  async setPreference(key, value) {
    const k = String(key || "").trim();
    if (!k) return false;
    const data = await readJson(this.preferencesFile, { preferences: {} });
    data.preferences = data.preferences || {};
    data.preferences[k] = String(value ?? "").slice(0, 200);
    data.updatedAt = nowIso();
    await writeJson(this.preferencesFile, data);
    return true;
  }

  // --- Conversation memory ---------------------------------------------------

  async appendConversation(role, content) {
    const clean = String(content || "").trim();
    if (!clean) return;
    const file = path.join(this.conversationDir, `${this.sessionId}.json`);
    const data = await readJson(file, { messages: [] });
    const messages = Array.isArray(data.messages) ? data.messages : [];
    messages.push({
      role: role === "user" ? "user" : "assistant",
      content: clean.slice(0, MAX_MESSAGE_CHARS),
      ts: nowIso(),
    });
    if (messages.length > MAX_MESSAGES_PER_SESSION) {
      messages.splice(0, messages.length - MAX_MESSAGES_PER_SESSION);
    }
    await writeJson(file, { sessionId: this.sessionId, messages });
  }

  async getConversation(sessionId = this.sessionId, { limit = 10 } = {}) {
    const file = path.join(
      this.conversationDir,
      `${String(sessionId || "default").replace(/[^\w.-]+/g, "_")}.json`,
    );
    const data = await readJson(file, { messages: [] });
    const messages = Array.isArray(data.messages) ? data.messages : [];
    return messages.slice(-limit);
  }
}

// Words too generic to prove relevance on their own.
const STOPWORDS = new Set([
  "the", "and", "for", "with", "this", "that", "from", "have", "will",
  "your", "when", "then", "than", "them", "they", "been", "were", "into",
  "about", "just", "like", "over", "also", "what", "did", "already", "try",
  "tried", "does", "done", "make", "made", "fix", "fixed", "please", "can",
  "you", "how", "why", "not", "but", "all", "any", "are", "was", "hermes",
]);

/**
 * Memory Retriever — assembles a budgeted memory block for a task.
 * Priority: user preferences → relevant task attempts → matching project
 * facts → recent session conversation. Returns null when nothing applies.
 */
export async function retrieveMemory({
  projectPath,
  task,
  sessionId = "default",
  budgetChars = 3500,
} = {}) {
  if (!projectPath) return null;
  const mem = new ProjectMemory(projectPath, { sessionId });

  const sections = [];

  // 1. Preferences are tiny and always worth including when present.
  const prefs = await mem.getPreferences();
  const prefLines = Object.entries(prefs).map(([k, v]) => `- ${k}: ${v}`);
  if (prefLines.length) {
    sections.push(`User preferences:\n${prefLines.slice(0, 8).join("\n")}`);
  }

  // 2. Task memory — prior attempts related to THIS task.
  const relevantTasks = await mem.findRelevantTasks(task, { limit: 4 });
  if (relevantTasks.length) {
    const lines = relevantTasks.map((t) => {
      const verdict = t.verified ? "verified" : "unverified";
      const outcome = t.outcome ? ` Outcome: ${t.outcome}` : "";
      return `- [${t.status}/${verdict}, ${t.attempts} attempt(s)] ${t.task}.${outcome}`;
    });
    sections.push(`Already tried on this project:\n${lines.join("\n")}`);
  }

  // 3. Project facts that match the task's vocabulary.
  const facts = await mem.getProjectFacts({ query: task, limit: 6 });
  if (facts.length) {
    sections.push(
      `Project notes:\n${facts.map((f) => `- ${f.text}`).join("\n")}`,
    );
  }

  // 4. Recent conversation from this session (most recent last).
  const convo = await mem.getConversation(sessionId, { limit: 4 });
  if (convo.length) {
    const lines = convo.map(
      (m) => `${m.role === "user" ? "User" : "Hermes"}: ${m.content.slice(0, 300)}`,
    );
    sections.push(`Recent in this session:\n${lines.join("\n")}`);
  }

  let text = "";
  // Sections are ordered by priority; later ones yield to the budget first
  // by being dropped whole rather than half-copied.
  while (sections.length) {
    const candidate = sections.join("\n\n");
    if (candidate.length <= budgetChars || sections.length === 1) {
      text = candidate.slice(0, budgetChars);
      break;
    }
    sections.pop();
  }
  return text.trim() || null;
}

/**
 * Persist the outcome of a processTask run into project memory.
 * Never throws — memory failures must not break real work.
 */
export async function recordTaskResult({
  projectPath,
  task,
  result,
  sessionId = "default",
}) {
  try {
    if (!projectPath || !result) return;
    const mem = new ProjectMemory(projectPath, { sessionId });
    await mem.appendConversation("user", task);
    await mem.appendConversation("assistant", result.answer || "");

    const isLoopRun = Number.isFinite(Number(result.iterations));
    const skillName = result.skill || "";
    const isCasual =
      !isLoopRun &&
      (skillName === "general" || !skillName) &&
      String(result.answer || "").length < 400;
    if (isCasual && !(result.incomplete || result.stopReason)) return;

    const filesChanged = (result.toolRuns || [])
      .filter((r) => r.changed === true && r.args?.path)
      .map((r) => String(r.args.path));

    await mem.recordTaskOutcome({
      task,
      status: result.incomplete ? "failed" : "completed",
      verified: result.verified === true,
      outcome:
        result.stopReason ||
        String(result.answer || "")
          .split("\n")
          .find(Boolean) ||
          "",
      attempts: Number(result.iterations) || 1,
      filesChanged,
    });
  } catch {
    // Storage problems must never fail the underlying task.
  }
}
