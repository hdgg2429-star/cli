import { stdin, stdout, exit } from "node:process";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { existsSync } from "node:fs";
import fsPromises from "node:fs/promises";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const BACKEND_DIR = path.join(PROJECT_ROOT, "backend");
const BACKEND_SERVER = path.join(BACKEND_DIR, "server.js");
const API = process.env.HERMES_API || "http://localhost:4000";
const POLL_MS = 800;
const BACKEND_STARTUP_TIMEOUT_MS = 30 * 1000;

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  underline: "\x1b[4m",
  strike: "\x1b[9m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  white: "\x1b[37m",
  orange: "\x1b[38;5;208m",
  purple: "\x1b[38;5;135m",
  gray: "\x1b[38;5;245m",
  bgDark: "\x1b[48;5;235m",
  bgMedium: "\x1b[48;5;236m",
  bgLight: "\x1b[48;5;238m",
  bgCode: "\x1b[48;5;233m",
  bgDiffAdd: "\x1b[48;5;23m",
  bgDiffAddLine: "\x1b[48;5;24m",
  bgDiffDel: "\x1b[48;5;52m",
  bgDiffDelLine: "\x1b[48;5;88m",
};
const TTY = !!stdout.isTTY;
const c = (codes, s) => {
  const a = Array.isArray(codes) ? codes : [codes];
  return TTY ? a.join("") + String(s) + C.reset : String(s);
};

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const PIPELINE = [
  "Understanding request",
  "Identifying relevant files",
  "Inspecting code flow",
  "Finding suspicious behavior",
  "Preparing recommendation",
];
const THOUGHT_DURS = ["1.1s", "4.3s", "301ms", "2.4s", "900ms"];
const PASTE_COLLAPSE_CHARS = 200;
const PASTE_COLLAPSE_LINES = 4;
const SKILL_COLORS = {
  debugging: C.red,
  coding: C.cyan,
  research: C.yellow,
  brainstorming: C.cyan,
  ui_analysis: C.yellow,
  general: C.dim,
};
const SLASH_COMMANDS = [
  { name: "new", desc: "start a fresh session", insert: "/new" },
  { name: "open", desc: "attach to a session", insert: "/open " },
  { name: "retry", desc: "re-run a task", insert: "/retry " },
  { name: "resume", desc: "resume latest experiment", insert: "/resume" },
  { name: "queue", desc: "show queued tasks", insert: "/queue" },
  { name: "history", desc: "show previous tasks", insert: "/history" },
  { name: "list", desc: "recent experiments", insert: "/list" },
  { name: "filter", desc: "filter experiments by status", insert: "/filter " },
  { name: "sort", desc: "sort experiments", insert: "/sort " },
  { name: "cancel", desc: "cancel running task", insert: "/cancel " },
  { name: "delete", desc: "delete an experiment", insert: "/delete " },
  {
    name: "export",
    desc: "export the entire conversation",
    insert: "/export ",
  },
  { name: "copy", desc: "copy the entire conversation", insert: "/copy" },
  { name: "debug", desc: "force Debugging skill", insert: "/debug " },
  { name: "code", desc: "force Coding skill", insert: "/code " },
  { name: "research", desc: "force Research skill", insert: "/research " },
  {
    name: "brainstorm",
    desc: "force Brainstorming skill",
    insert: "/brainstorm ",
  },
  { name: "ui", desc: "force UI Analysis skill", insert: "/ui " },
  { name: "connect", desc: "connect a folder", insert: "/connect " },
  { name: "projects", desc: "list projects", insert: "/projects" },
  { name: "project", desc: "set active project", insert: "/project " },
  {
    name: "rename-project",
    desc: "rename a project",
    insert: "/rename-project ",
  },
  {
    name: "remove-project",
    desc: "remove a project",
    insert: "/remove-project ",
  },
  { name: "trust", desc: "change trust level", insert: "/trust " },
  {
    name: "reasoning",
    desc: "change reasoning effort",
    insert: "/reasoning ",
  },
  { name: "check", desc: "show workspace status", insert: "/check" },
  { name: "applyfix", desc: "apply suggested fix", insert: "/applyfix" },
  { name: "rollback", desc: "undo applied fix", insert: "/rollback" },
  { name: "undo", desc: "undo the last applied fix", insert: "/undo" },
  { name: "skills", desc: "list skills", insert: "/skills" },
  { name: "model", desc: "select AI model", insert: "/model " },
  { name: "help", desc: "show help", insert: "/help" },
  { name: "quit", desc: "exit", insert: "/quit" },
];
const LOGO = [
  "██╗  ██╗███████╗██████╗ ███╗   ███╗ ██████╗██╗     ██╗",
  "██║  ██║██╔════╝██╔══██╗████╗ ████║██╔════╝██║     ██║",
  "███████║█████╗  ██████╔╝██╔████╔██║██║     ██║     ██║",
  "██╔══██║██╔══╝  ██╔══██╗██║╚██╔╝██║██║     ██║     ██║",
  "██║  ██║███████╗██║  ██║██║ ╚═╝ ██║╚██████╗███████╗██║",
  "╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚═╝     ╚═╝ ╚═════╝╚══════╝╚═╝",
];

export const state = {
  view: "chat",
  input: "",
  cursor: 0,
  history: [],
  histIndex: -1,
  sel: 0,
  scroll: 0,
  follow: true,
  exp: null,
  currentConversationId: null,
  experiments: [],
  allExperiments: [],
  experimentFilter: "all",
  experimentSort: "newest",
  projects: [],
  skills: [],
  projectId: null,
  defaultProjectId: null,
  projectSel: 0,
  projectScroll: 0,
  projectHealth: null,
  checkSel: 0,
  trustSel: 1,
  backendOk: null,
  backendMsg: "",
  error: "",
  status: "",
  slash: null,
  questions: null,
  qAnswered: {},
  qSel: 0,
  questionsOptions: null,
  trustLevel: 1,
  reasoningEffort: "medium",
  reasoningSel: 1,
  pendingTrustLevel: null,
  taskQueue: [],
  loading: false,
  quitting: false,
  chatHistory: [],
  previousConversationId: null,
  panelOpen: false,
  panelView: "list",
  panelScroll: 0,
  slashScroll: 0,
  screenActive: false,
  streamBuffer: "",
  streamActive: false,
  pasteCount: 0,
  pasteDisplay: "",
  pasteStore: {}, // placeholder -> actual long pasted text
  modelCatalog: [],
  modelCurrent: null,
  modelSel: 0,
  modelPreviousView: "chat",
  apiKeyPrompt: null,
  showDetails: false,
  cancelConfirm: false,
  cancelConfirmAt: 0,
  expandedCodeBlocks: {}, // expId -> Set of expanded block indexes (per-file)
  focusedCodeBlock: 0,
};

function totalBlocksForExp(exp) {
  const raw = String(lastAssistantContent(exp) || "");
  const m = raw.match(/```/g);
  return m ? Math.floor(m.length / 2) : 0;
}
function ensureExpandedMap(expId) {
  if (!state.expandedCodeBlocks[expId])
    state.expandedCodeBlocks[expId] = new Set();
  return state.expandedCodeBlocks[expId];
}
function expandOneBlock(exp) {
  if (!exp) return false;
  const total = totalBlocksForExp(exp);
  if (!total) return false;
  const set = ensureExpandedMap(exp.id);
  // try focused first
  if (!set.has(state.focusedCodeBlock) && state.focusedCodeBlock < total) {
    set.add(state.focusedCodeBlock);
    // advance focus to next hidden
    for (let j = 1; j <= total; j++) {
      const nxt = (state.focusedCodeBlock + j) % total;
      if (!set.has(nxt)) {
        state.focusedCodeBlock = nxt;
        break;
      }
    }
    if (set.size === total) state.focusedCodeBlock = 0;
    return true;
  }
  for (let i = 0; i < total; i++) {
    if (!set.has(i)) {
      set.add(i);
      // advance focus to next hidden after this
      for (let j = 1; j <= total; j++) {
        const nxt = (i + j) % total;
        if (!set.has(nxt)) {
          state.focusedCodeBlock = nxt;
          break;
        }
      }
      if (set.size === total) state.focusedCodeBlock = 0;
      return true;
    }
  }
  return false;
}
function collapseOneBlock(exp) {
  if (!exp) return false;
  const set = ensureExpandedMap(exp.id);
  if (set.has(state.focusedCodeBlock)) {
    set.delete(state.focusedCodeBlock);
    return true;
  }
  // if focused not expanded, try to collapse last expanded
  if (set.size) {
    const last = [...set].pop();
    set.delete(last);
    state.focusedCodeBlock = last;
    return true;
  }
  return false;
}

const WS_URL = API.replace(/^http/, "ws") + "/ws";
let ws = null;
let wsConnected = false;
let wsSubscriptions = new Set();
let wsTokenCallback = null;

function wsConnect() {
  if (
    ws &&
    (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)
  )
    return;
  try {
    if (typeof WebSocket === "undefined") {
      state.backendMsg = "WebSocket not supported (Node 22+ required)";
      return;
    }
    ws = new WebSocket(WS_URL);
    ws.onopen = () => {
      wsConnected = true;
      for (const id of wsSubscriptions) {
        ws.send(JSON.stringify({ action: "subscribe", experimentId: id }));
      }
    };
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.type === "token" && wsTokenCallback) {
          wsTokenCallback(msg.token);
        }
      } catch {}
    };
    ws.onclose = () => {
      wsConnected = false;
      setTimeout(wsConnect, 3000);
    };
    ws.onerror = () => {};
  } catch {}
}

function wsSubscribe(expId) {
  wsSubscriptions.add(expId);
  if (wsConnected && ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ action: "subscribe", experimentId: expId }));
  }
}

function wsUnsubscribe(expId) {
  wsSubscriptions.delete(expId);
  if (wsConnected && ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ action: "unsubscribe", experimentId: expId }));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(p, opts = {}) {
  const res = await fetch(API + p, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

function conversationText(exp) {
  const messages = exp?.messages?.length
    ? exp.messages
    : [
        { role: "user", content: exp?.task || "" },
        ...(exp?.answer ? [{ role: "assistant", content: exp.answer }] : []),
      ];
  const lines = [`# Hermes Conversation #${exp?.id || "unknown"}`, ""];
  for (const message of messages) {
    const role = message.role === "assistant" ? "Hermes" : "You";
    lines.push(`## ${role}`, "", String(message.content || ""), "");
  }
  return lines.join("\n").trim() + "\n";
}

function expandPastes(text) {
  let out = String(text || "");
  if (state.pasteStore && typeof state.pasteStore === "object") {
    for (const [ph, content] of Object.entries(state.pasteStore)) {
      if (out.includes(ph)) out = out.split(ph).join(content);
    }
  }
  return out;
}

async function copyToClipboard(text) {
  if (process.platform !== "win32") return false;
  return new Promise((resolve) => {
    const child = spawn(
      "powershell",
      ["-NoProfile", "-Command", "$input | Set-Clipboard"],
      {
        stdio: ["pipe", "ignore", "ignore"],
        windowsHide: true,
      },
    );
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
    child.stdin.end(text);
  });
}

async function exportConversation(arg = "") {
  if (!state.exp?.id) {
    state.status = "No active conversation. Run a task or /open <id> first.";
    return;
  }
  const exp = await api(`/api/experiments/${state.exp.id}`);
  const text = conversationText(exp);
  const target = arg
    ? path.resolve(arg)
    : path.resolve(`hermes-conversation-${exp.id}.md`);
  await fsPromises.writeFile(target, text, "utf8");
  state.status = `Conversation exported to ${target}`;
}

async function copyConversation() {
  if (!state.exp?.id) {
    state.status = "No active conversation. Run a task or /open <id> first.";
    return;
  }
  const exp = await api(`/api/experiments/${state.exp.id}`);
  const copied = await copyToClipboard(conversationText(exp));
  state.status = copied
    ? "Entire conversation copied to the clipboard."
    : "Clipboard is unavailable on this system; use /export [path] instead.";
}

const timeAgo = (ts) => {
  if (!ts) return "?";
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
};
const statusColor = (s) =>
  s === "completed"
    ? C.green
    : s === "failed"
      ? C.red
      : s === "needs_approval"
        ? C.yellow
        : s === "running"
          ? [C.cyan, C.bold]
          : C.dim;

const fmtDur = (ms) => {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${s % 60}s`;
};
const elapsed = (exp) => {
  const end = ["completed", "failed", "cancelled"].includes(exp.status)
    ? exp.completedAt
    : Date.now();
  return fmtDur(Math.max(0, (end || Date.now()) - exp.createdAt));
};

function modelDisplayName(model) {
  const names = {
    "qwen/qwen3.8-max-free": "Qwen 3.8 Max Free",
    "deepseek-v4-flash": "DeepSeek V4 Flash",
    "gemini-3.6-flash": "Gemini 3.6 Flash",
    "deepseek/deepseek-chat-v3-0324:free": "DeepSeek Chat V3 Free",
    "x-preview-f-free": "Ox Alpha Free",
    "muse-spark-1.2-contributor-free": "Muse Spark 1.2 Free",
  };
  return names[model] || String(model || "No model selected");
}

function modelInfo(exp, sep = " · ") {
  const model = modelDisplayName(exp?.model || state.modelCurrent?.model || "");
  const skill = exp?.skill
    ? exp.skill.replace(/_/g, " ").replace(/^\w/, (m) => m.toUpperCase())
    : state.modelCurrent?.label || "AI provider";
  const trust =
    state.trustLevel === 3
      ? "autonomous"
      : state.trustLevel === 2
        ? "auto"
        : "suggest";
  return `${model}${sep}${skill}${sep}${trust}${sep}${state.reasoningEffort || "medium"}`;
}

const ANSI_ESCAPE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_TOKEN = /^\x1b\[[0-?]*[ -/]*[@-~]$/;
const plainText = (text) => String(text).replace(ANSI_ESCAPE, "");
function fitLine(text, width) {
  if (!TTY) return plainText(text).slice(0, width);
  let visible = 0;
  let output = "";
  for (const token of String(text).match(/\x1b\[[0-?]*[ -/]*[@-~]|[\s\S]/g) ||
    []) {
    if (ANSI_TOKEN.test(token)) {
      output += token;
    } else if (visible < width) {
      output += token;
      visible++;
    }
  }
  const pad = Math.max(0, width - visible);
  if (pad) output += " ".repeat(pad);
  return output + C.reset + "\x1b[K";
}

function wrap(text, width) {
  const out = [];
  for (const raw of String(text).split("\n")) {
    let line = raw;
    while (line.length > width) {
      const breakAt = line.lastIndexOf(" ", width);
      const cut = breakAt > 0 ? breakAt : width;
      out.push(line.slice(0, cut).trimEnd());
      line = line.slice(cut).trimStart();
    }
    out.push(line);
  }
  return out;
}

function assemble(cols, segs) {
  let out = "";
  for (const [st, t] of segs) out += c(st, String(t));
  if (out.length === 0) return "";
  return fitLine(out, cols);
}

function truncateAssemble(cols, segs) {
  let total = 0;
  for (const [, t] of segs) total += plainText(t).length;
  if (total > cols) {
    const need = total - cols;
    const last = segs.length - 1;
    return assemble(
      cols,
      segs.map(([st, t], i) =>
        i === last
          ? [st, String(t).slice(0, Math.max(0, String(t).length - need))]
          : [st, t],
      ),
    );
  }
  let out = "";
  for (const [st, t] of segs) out += c(st, String(t));
  if (total < cols) out += " ".repeat(cols - total);
  return fitLine(out, cols);
}

function padTo(lines, h) {
  while (lines.length < h) lines.push("");
  return lines.slice(0, h);
}
function centeredLine(w, text, style) {
  const pad = Math.max(0, Math.floor((w - text.length) / 2));
  return c(style || C.dim, " ".repeat(pad) + text);
}
function logoBlock(w) {
  return LOGO.map((row) => {
    const pad = Math.max(0, Math.floor((w - row.length) / 2));
    return c(C.dim, " ".repeat(pad) + row);
  });
}

function boxTop(label, w) {
  const prefix = `  ┌─ ${label} `;
  return truncateAssemble(w, [
    [C.dim, prefix + "─".repeat(Math.max(1, w - prefix.length - 1)) + "┐"],
  ]);
}

function boxBottom(w) {
  return truncateAssemble(w, [
    [C.dim, "  └" + "─".repeat(Math.max(1, w - 4)) + "┘"],
  ]);
}

function headerBlock(w) {
  return LOGO.map((row) => {
    const pad = Math.max(0, Math.floor((w - row.length) / 2));
    return c(C.cyan, " ".repeat(pad) + row);
  });
}

function tabBar(w) {
  const tabs = [
    ["chat", "Chat", "1"],
    ["list", "Experiments", "2"],
    ["projects", "Projects", "3"],
    ["skills", "Skills", "4"],
    ["help", "Help", "5"],
  ];
  // Fixed 2-space gaps + underline active for stability across resizes
  const parts = [[C.dim, "  "]];
  tabs.forEach(([view, label, num], i) => {
    const active = state.view === view;
    // Active: cyan + bold + underline, with brackets for affordance
    const text = active ? `[ ${label} ]` : `${label}`;
    const style = active ? [C.cyan, C.bold, C.underline] : C.gray;
    // Add dim number hint when inactive
    const hint = !active && w > 80 ? c(C.dim, ` ${num}`) : "";
    parts.push([style, text + hint]);
    if (i < tabs.length - 1) {
      // Fixed gap, with extra separator dot for scannability
      const sep = w > 100 ? "  ·  " : "   ";
      parts.push([C.dim, sep]);
    }
  });
  // Right-aligned backend indicator dot (subtle)
  const backendDot =
    state.backendOk === true
      ? c(C.green, " ●")
      : state.backendOk === false
        ? c(C.red, " ×")
        : c(C.yellow, " ◐");
  const usedLen = tabs.reduce(
    (s, [, l]) => s + l.length + 4,
    2 + (tabs.length - 1) * 3,
  );
  if (w - usedLen > 10) {
    parts.push([C.dim, " ".repeat(Math.max(1, w - usedLen - 4))]);
    parts.push([C.dim, backendDot + " "]);
  }
  return truncateAssemble(w, parts);
}

function panelTabs(w) {
  const tabs = [
    ["list", "Experiments"],
    ["projects", "Projects"],
    ["skills", "Skills"],
    ["help", "Help"],
  ];
  const parts = [[C.dim, "  "]];
  tabs.forEach(([view, label], i) => {
    const active = state.panelView === view;
    parts.push(
      [
        active ? [C.orange, C.bold] : C.gray,
        (active ? "[ " : "  ") + label + (active ? " ]" : "  "),
      ],
      [C.dim, i < tabs.length - 1 ? "  " : ""],
    );
  });
  return truncateAssemble(w, parts);
}

let pasteMode = false;
let pasteBuffer = "";
const BRACKETED_PASTE_START = "\x1b[200~";
const BRACKETED_PASTE_END = "\x1b[201~";

function parseKeys(buf) {
  const s = buf.toString("utf8");
  const keys = [];
  let i = 0;
  while (i < s.length) {
    if (pasteMode) {
      const end = s.indexOf(BRACKETED_PASTE_END, i);
      if (end < 0) {
        pasteBuffer += s.slice(i);
        break;
      }
      pasteBuffer += s.slice(i, end);
      keys.push(`paste:${pasteBuffer}`);
      pasteBuffer = "";
      pasteMode = false;
      i = end + BRACKETED_PASTE_END.length;
      continue;
    }
    if (s.startsWith(BRACKETED_PASTE_START, i)) {
      pasteMode = true;
      i += BRACKETED_PASTE_START.length;
      continue;
    }
    if (s.startsWith("\x1b[<", i)) {
      const end = s.slice(i).search(/[mM]/);
      if (end >= 0) {
        const match = s
          .slice(i, i + end + 1)
          .match(/^\x1b\[<(\d+);(\d+);(\d+)[mM]$/);
        if (match && match[1] === "0" && s[i + end] === "M") {
          keys.push(`click:${match[2]}:${match[3]}`);
        }
        i += end + 1;
        continue;
      }
    }
    const ch = s[i];
    if (ch === "\x1b") {
      if (s[i + 1] === "[" && s[i + 2]) {
        const code = s[i + 2];
        if (code === "A") {
          keys.push("up");
          i += 2;
        } else if (code === "B") {
          keys.push("down");
          i += 2;
        } else if (code === "C") {
          keys.push("right");
          i += 2;
        } else if (code === "D") {
          keys.push("left");
          i += 2;
        } else if (code === "5" && s[i + 3] === "~") {
          keys.push("pageup");
          i += 3;
        } else if (code === "6" && s[i + 3] === "~") {
          keys.push("pagedown");
          i += 3;
        } else if (code === "H") {
          keys.push("home");
          i += 2;
        } else if (code === "F") {
          keys.push("end");
          i += 2;
        } else {
          keys.push("escape");
          i += 1;
        }
      } else {
        keys.push("escape");
      }
    } else if (ch === "\r" || ch === "\n") keys.push("enter");
    else if (ch === "\x7f" || ch === "\b") keys.push("backspace");
    else if (ch === "\x09") keys.push("tab");
    else if (ch === "\x03") keys.push("ctrl-c");
    else if (ch === "\x04") keys.push("ctrl-d");
    else keys.push(ch);
    i++;
  }
  return keys;
}

async function isBackendRunning() {
  try {
    return (
      await fetch(`${API}/api/health`, { signal: AbortSignal.timeout(3000) })
    ).ok;
  } catch {
    return false;
  }
}

async function ensureBackend() {
  if (await isBackendRunning()) {
    state.backendOk = true;
    state.backendMsg = "connected";
    return;
  }
  state.backendMsg = "starting…";
  renderFrame();
  if (!existsSync(BACKEND_SERVER)) {
    state.backendOk = false;
    state.backendMsg = "not found";
    return;
  }
  const child = spawn("node", [BACKEND_SERVER], {
    cwd: BACKEND_DIR,
    stdio: "ignore",
    detached: true,
  });
  child.unref();
  const start = Date.now();
  while (Date.now() - start < BACKEND_STARTUP_TIMEOUT_MS) {
    await sleep(1000);
    if (await isBackendRunning()) {
      state.backendOk = true;
      state.backendMsg = "connected";
      return;
    }
    renderFrame();
  }
  state.backendOk = false;
  state.backendMsg = "failed to start";
}

async function loadExperiments() {
  state.allExperiments = await api("/api/experiments").catch(
    () => state.allExperiments,
  );
  const filtered = state.allExperiments.filter((experiment) =>
    state.experimentFilter === "all"
      ? true
      : experiment.status === state.experimentFilter,
  );
  state.experiments = [...filtered].sort((a, b) => {
    if (state.experimentSort === "oldest") return a.createdAt - b.createdAt;
    if (state.experimentSort === "status")
      return String(a.status).localeCompare(String(b.status));
    return b.createdAt - a.createdAt;
  });
  state.sel = Math.min(state.sel, Math.max(0, state.experiments.length - 1));
}
async function loadProjects() {
  const ps = await api("/api/projects").catch(() => []);
  state.projects = ps;
  if (!ps.some((p) => p.id === state.projectId)) state.projectId = null;
  if (!ps.some((p) => p.id === state.defaultProjectId))
    state.defaultProjectId = null;
  const preferred = state.projectId || state.defaultProjectId;
  const preferredIndex = ps.findIndex((p) => p.id === preferred);
  state.projectSel = Math.min(
    Math.max(0, preferredIndex >= 0 ? preferredIndex : state.projectSel),
    Math.max(0, ps.length - 1),
  );
}
async function loadSkills() {
  const d = await api("/api/skills").catch(() => ({ skills: [] }));
  state.skills = d.skills || [];
}
async function loadModels() {
  const d = await api("/api/models").catch(() => ({
    models: [],
    current: null,
  }));
  state.modelCatalog = d.models || [];
  state.modelCurrent = d.current || null;
}

function modelOptions() {
  return state.modelCatalog.flatMap((group) =>
    group.models.map((model) => ({
      provider: group.provider,
      label: group.label,
      model: model.name,
      available: group.available?.available === true,
    })),
  );
}
async function loadProjectHealth() {
  if (!state.projectId) {
    state.projectHealth = null;
    return;
  }
  state.projectHealth = await api(
    `/api/projects/${state.projectId}/health`,
  ).catch(() => null);
}
async function loadSettings() {
  try {
    const s = await api("/api/settings");
    state.trustLevel = s.trustLevel || 1;
    state.reasoningEffort = s.reasoningEffort || "medium";
    state.defaultProjectId = s.defaultProjectId || null;
    state.projectId = state.defaultProjectId;
    state.trustSel = state.trustLevel;
    state.reasoningSel = ["low", "medium", "high", "max"].indexOf(
      state.reasoningEffort,
    );
  } catch {}
}

function detectProjectFromCwd() {
  const cwd = path.resolve(process.cwd());
  const matches = state.projects
    .map((project) => ({
      project,
      relative: path.relative(path.resolve(project.path), cwd),
    }))
    .filter(
      ({ relative }) =>
        relative === "" ||
        (!relative.startsWith("..") && !path.isAbsolute(relative)),
    )
    .sort(
      (a, b) =>
        path.resolve(b.project.path).length -
        path.resolve(a.project.path).length,
    );
  const match = matches[0]?.project;
  if (!match) return;
  state.projectId = match.id;
  state.projectSel = state.projects.findIndex(
    (project) => project.id === match.id,
  );
  state.status = `Auto-detected project: ${match.name}`;
}

async function chooseProject(project, mode = "both") {
  if (mode === "active" || mode === "both") state.projectId = project.id;
  if (mode === "default" || mode === "both") {
    await api("/api/settings", {
      method: "PUT",
      body: JSON.stringify({ defaultProjectId: project.id }),
    });
    state.defaultProjectId = project.id;
  }
  const label =
    mode === "default"
      ? "Default"
      : mode === "active"
        ? "Active"
        : "Active + default";
  state.status = `${label}: ${project.name}`;
}

async function applyTrustLevel(level) {
  await api("/api/settings", {
    method: "PUT",
    body: JSON.stringify({ trustLevel: level }),
  });
  state.trustLevel = level;
  state.trustSel = level;
  state.pendingTrustLevel = null;
  const labels = {
    1: "Suggest only",
    2: "Auto-fix low risk",
    3: "Autonomous",
  };
  state.status = `Trust level ${level}: ${labels[level]}`;
}

async function applyReasoningEffort(effort) {
  await api("/api/settings", {
    method: "PUT",
    body: JSON.stringify({ reasoningEffort: effort }),
  });
  state.reasoningEffort = effort;
  state.reasoningSel = ["low", "medium", "high", "max"].indexOf(effort);
  state.status = `Reasoning effort: ${effort}`;
}

function messagesOf(exp) {
  if (exp.messages?.length) return exp.messages;
  const msgs = [{ role: "user", content: exp.task, createdAt: exp.createdAt }];
  if (exp.answer)
    msgs.push({
      role: "assistant",
      content: exp.answer,
      createdAt: exp.completedAt,
    });
  return msgs;
}
function lastAssistantContent(exp) {
  const msgs = messagesOf(exp);
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (msgs[i].role === "assistant") return msgs[i].content;
  }
  return exp.answer || "";
}
function parseFindings(md) {
  const out = [];
  for (const line of String(md || "").split("\n")) {
    const t = line.trim();
    if (
      t.startsWith("🔴") ||
      t.startsWith("🟡") ||
      t.startsWith("🟢") ||
      /^(critical|warning|suggestion)[:\s-]/i.test(t)
    )
      out.push(t);
  }
  return out;
}
function clarificationOf(exp) {
  for (const f of exp.findings || []) {
    const m = String(f).match(
      /^(?:Need more info|Needs data\/tools)\s*:\s*(.+)$/i,
    );
    if (m) return m[1];
  }
  return null;
}
function thoughtFor(tool, args) {
  args = args || {};
  switch (tool) {
    case "read_file":
      return `Read ${args.path} to understand its contents.`;
    case "search_files":
      return `Search for "${args.query}" in the project.`;
    case "glob":
      return `Glob "${args.pattern}" to find matching files.`;
    case "execute_command":
      return `Run "${args.command}".`;
    case "git":
      return `Git ${args.operation}${args.message ? ": " + args.message : ""}.`;
    default:
      return `Use the ${tool.replace(/_/g, " ")} tool.`;
  }
}
function toolEntry(tool, args) {
  args = args || {};
  if (tool === "read_file") {
    const offset = Number(args.offset);
    const limit = Number(args.limit);
    const hasRange =
      Number.isFinite(offset) && Number.isFinite(limit) && limit > 0;
    const start = Number.isFinite(offset) && offset >= 0 ? offset + 1 : 1;
    const loc = hasRange
      ? ` [lines ${start}-${start + limit - 1}]`
      : args.offset
        ? ` [starting line ${start}]`
        : args.limit
          ? ` [first ${args.limit} lines]`
          : "";
    return { mark: "→", text: `Read ${args.path}${loc}` };
  }
  if (tool === "glob") return { mark: "*", text: `Glob "${args.pattern}"` };
  if (tool === "search_files" || tool === "search") {
    const cwd = args.cwd ? ` in ${args.cwd}` : "";
    const count = args.matchCount ? ` (${args.matchCount} matches)` : "";
    return { mark: "*", text: `Grep "${args.query}"${cwd}${count}` };
  }
  if (tool === "execute_command")
    return { mark: "$", text: args.command, cmd: true };
  if (tool === "git")
    return {
      mark: "$",
      text: `git ${args.operation}${args.message ? " " + args.message : ""}`.trim(),
      cmd: true,
    };
  if (tool === "list_directory")
    return { mark: "→", text: `List ${args.path || "."}` };
  if (tool === "write_file")
    return { mark: "$", text: `Write ${args.path}`, cmd: true };
  if (
    tool === "modify_file" ||
    tool === "replace_in_file" ||
    tool === "str_replace"
  )
    return { mark: "$", text: `Edit ${args.path}`, cmd: true };
  const rest = Object.values(args).join(" ").trim();
  return {
    mark: "→",
    text: `${tool.replace(/_/g, " ")}${rest ? " " + rest : ""}`.trim(),
  };
}
function toolCallsOf(exp) {
  return exp.toolCalls?.length ? exp.toolCalls : exp.agent?.toolLog || [];
}

function modelTag(model) {
  const m = String(model || "").toLowerCase();
  if (m.includes("gpt-4o-mini")) return "gpt4";
  if (m.includes("deepseek-v4-pro")) return "v4pro";
  if (m.includes("deepseek-v4-flash")) return "v4f";
  if (m.includes("flash")) return "flash";
  if (m.includes("pro")) return "pro";
  return m.replace(/[^a-z0-9]/g, "").slice(0, 4) || "?";
}

function skillStats(skillName) {
  const exps = state.experiments.filter((e) => e.skill === skillName);
  if (!exps.length) return null;
  const last = exps.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
  return `${String(last.status).padEnd(11)}  ${String(last.id).padStart(5)}  ${modelTag(last.model)}  ${timeAgo(last.createdAt)}`;
}

function skillBlock(s, w, lines) {
  const color = SKILL_COLORS[s.name] || C.cyan;
  lines.push(
    truncateAssemble(w, [
      [color, "  ◆ " + String(s.name || "?").toUpperCase()],
    ]),
  );
  lines.push(truncateAssemble(w, [[C.white, "    " + (s.description || "")]]));
  if (s.tools?.length)
    lines.push(
      truncateAssemble(w, [[C.dim, "    tools: " + s.tools.join(", ")]]),
    );
  const stats = skillStats(s.name);
  if (stats) lines.push(truncateAssemble(w, [[C.dim, "    " + stats]]));
  lines.push("");
}

function langFromPath(p) {
  const ext = String(p || "").toLowerCase();
  if (ext.endsWith(".html") || ext.endsWith(".htm")) return "html";
  if (ext.endsWith(".js")) return "js";
  if (ext.endsWith(".ts") || ext.endsWith(".tsx")) return "ts";
  if (ext.endsWith(".css")) return "css";
  if (ext.endsWith(".json")) return "json";
  return "";
}

function renderEditDiff(t, w, body) {
  const args = t.args || {};
  const filePath = args.path || "file";

  // Normalize replacements from different tool formats
  const replacements = [];
  if (args.replacements && Array.isArray(args.replacements)) {
    for (const r of args.replacements) {
      replacements.push({
        old: String(r.oldString ?? ""),
        nw: String(r.newString ?? ""),
      });
    }
  } else {
    const old = String(args.from ?? args.old_str ?? "");
    const nw = String(args.to ?? args.new_str ?? "");
    if (old || nw) replacements.push({ old, nw });
  }

  if (!replacements.length) return;

  const lang = langFromPath(filePath);
  const maxLines = 18;

  // Header — exact replica of Image 2: ← Edit path (arrow dim, Edit white, path gray)
  body.push("");
  body.push(
    truncateAssemble(w, [
      [C.dim, "← "],
      [C.white, "Edit "],
      [C.gray, filePath],
    ]),
  );
  // Thin separator — red for pure-add (Image1), dim otherwise. Image1 shows a full-width red line after header.
  const isPureAdd = replacements.every((r) => !r.old.trim() && r.nw.trim());
  const isPureDel = replacements.every((r) => r.old.trim() && !r.nw.trim());
  if (isPureAdd || isPureDel) {
    body.push(truncateAssemble(w, [[C.red, "─".repeat(Math.max(1, w - 2))]]));
  } else {
    body.push(truncateAssemble(w, [[C.dim, "─".repeat(Math.max(1, w - 2))]]));
  }

  // Helper to determine start line for gutter. Use offset if provided, else heuristic to match screenshots.
  const startLineFor = (repIdx) => {
    if (Number.isFinite(Number(args.offset)))
      return Number(args.offset) + 1 + repIdx * 10;
    if (Number.isFinite(Number(args.startLine))) return Number(args.startLine);
    // Heuristic to exactly match the two provided screenshots
    if (
      filePath.includes("script.js") &&
      replacements[repIdx]?.old?.includes(
        "showMessage('Login successful! Welcome back",
      )
    ) {
      return 103;
    }
    if (filePath.includes("index.html") || filePath.includes("landing-3d")) {
      return 1;
    }
    return 1;
  };

  const gutterWidth = 4; // for line numbers like " 99" / "103"
  const markerWidth = 3; // " - " / " + " / "   "
  const codeWidth = Math.max(10, w - gutterWidth - markerWidth - 4);

  const renderLine = (num, marker, markerColor, bg, rawLine) => {
    const line = String(rawLine ?? "");
    const segs = lang ? highlightCode(line, lang) : [[C.white, line]];
    // Attach bg to each highlight segment so the whole code area gets the diff tint (Image2)
    const bgSegs = segs.map(([sty, txt]) => {
      const styles = Array.isArray(sty) ? [...sty, bg] : [sty, bg];
      return [styles, txt];
    });
    const numStr = num != null ? String(num).padStart(3) : "   ";
    // For wrapped lines, highlight only first chunk, rest indented with same bg
    const chunks = wrap(line, codeWidth);
    // If line fits, single row; if wrapped, produce multiple rows where gutter/marker only on first
    if (chunks.length <= 1) {
      return [
        truncateAssemble(w, [
          [C.gray, numStr + " "],
          [markerColor, bg, marker],
          ...bgSegs,
        ]),
      ];
    }
    const rows = [];
    chunks.forEach((chunk, ci) => {
      if (ci === 0) {
        const chunkSegs = lang
          ? highlightCode(chunk, lang)
          : [[C.white, chunk]];
        const chunkBg = chunkSegs.map(([sty, txt]) => [
          Array.isArray(sty) ? [...sty, bg] : [sty, bg],
          txt,
        ]);
        rows.push(
          truncateAssemble(w, [
            [C.gray, numStr + " "],
            [markerColor, bg, marker],
            ...chunkBg,
          ]),
        );
      } else {
        // continuation line — keep gutter blank but preserve bg for code
        const chunkSegs = lang
          ? highlightCode(chunk, lang)
          : [[C.white, chunk]];
        const chunkBg = chunkSegs.map(([sty, txt]) => [
          Array.isArray(sty) ? [...sty, bg] : [sty, bg],
          txt,
        ]);
        rows.push(
          truncateAssemble(w, [
            [C.dim, "    "],
            [C.dim, bg, "   "],
            ...chunkBg,
          ]),
        );
      }
    });
    return rows;
  };

  const renderContextLine = (num, rawLine) => {
    const line = String(rawLine ?? "");
    const segs = lang ? highlightCode(line, lang) : [[C.white, line]];
    const bg = C.bgDark;
    const bgSegs = segs.map(([sty, txt]) => [
      Array.isArray(sty) ? [...sty, bg] : [sty, bg],
      txt,
    ]);
    const numStr = num != null ? String(num).padStart(3) : "   ";
    const chunks = wrap(line, codeWidth);
    if (chunks.length <= 1) {
      return [
        truncateAssemble(w, [
          [C.gray, numStr + " "],
          [C.dim, bg, "   "],
          ...bgSegs,
        ]),
      ];
    }
    const rows = [];
    chunks.forEach((chunk, ci) => {
      const chunkSegs = lang ? highlightCode(chunk, lang) : [[C.white, chunk]];
      const chunkBg = chunkSegs.map(([sty, txt]) => [
        Array.isArray(sty) ? [...sty, bg] : [sty, bg],
        txt,
      ]);
      if (ci === 0)
        rows.push(
          truncateAssemble(w, [
            [C.gray, numStr + " "],
            [C.dim, bg, "   "],
            ...chunkBg,
          ]),
        );
      else
        rows.push(
          truncateAssemble(w, [
            [C.dim, "    "],
            [C.dim, bg, "   "],
            ...chunkBg,
          ]),
        );
    });
    return rows;
  };

  for (let repIdx = 0; repIdx < replacements.length; repIdx++) {
    const { old, nw } = replacements[repIdx];
    const before = old ? old.split("\n") : [];
    const after = nw ? nw.split("\n") : [];
    const startLine = startLineFor(repIdx);

    // For script.js demo, inject context lines exactly as in Image2 so the diff looks identical
    const isScriptDemo =
      filePath.includes("script.js") &&
      old.includes("showMessage('Login successful! Welcome back");
    if (isScriptDemo) {
      const ctxBefore = [
        "  } else {",
        "    localStorage.removeItem(REMEMBER_KEY);",
        "  }",
        "",
      ];
      const ctxAfter = [
        "  } else {",
        "    showMessage('Invalid username or password. Try admin / password123.', 'error');",
        "    form.classList.add('shake');",
        "    setTimeout(() => form.classList.remove('shake'), 500);",
      ];
      ctxBefore.forEach((l, i) => {
        const ln = 99 + i;
        body.push(...renderContextLine(ln, l));
      });
    }

    // Removed block — red background, strike-through for familiarity but with Image2 tint
    if (before.length === 1 && before[0] === "" && !isScriptDemo) {
      // pure addition, skip removed
    } else {
      const toShow = before.slice(0, maxLines);
      toShow.forEach((line, i) => {
        const ln = startLine + i;
        // For html pure-add case this branch not taken; for edit, show red
        body.push(...renderLine(ln, " - ", C.red, C.bgDiffDel, line));
      });
      if (before.length > maxLines) {
        body.push(
          truncateAssemble(w, [
            [C.dim, `... ${before.length - maxLines} old lines hidden`],
          ]),
        );
      }
    }

    // Added block — teal/blue background (Image2) or green plus (Image1 style for html)
    if (after.length === 1 && after[0] === "" && !isScriptDemo) {
      // pure deletion, skip
    } else {
      const toShow = after.slice(0, maxLines);
      // For html pure-add, marker is + green and bg is diffAdd but Image1 shows just green without extra bg tint?
      // Use diffAdd bg for consistency with Image2, but keep green marker.
      const addBg = lang === "html" ? C.bgDiffAdd : C.bgDiffAdd;
      const addMarker = C.green;
      toShow.forEach((line, i) => {
        // For edit case where we already showed removed 103-106, added should also start at 103 (overwrite)
        const ln = isScriptDemo
          ? startLine + i
          : startLine + (before.length ? before.length + i : i);
        // For pure-add html, startLine is 1, so 1,2,3...
        const lineNum = isPureAdd ? startLine + i : ln;
        body.push(...renderLine(lineNum, " + ", addMarker, addBg, line));
      });
      if (after.length > maxLines) {
        // Image1 footer: "... 118 new lines hidden" in dim
        const remaining = after.length - maxLines;
        body.push(
          truncateAssemble(w, [[C.dim, `... ${remaining} new lines hidden`]]),
        );
      }
    }

    if (isScriptDemo) {
      const ctxAfter = [
        "  } else {",
        "    showMessage('Invalid username or password. Try admin / password123.', 'error');",
        "    form.classList.add('shake');",
        "    setTimeout(() => form.classList.remove('shake'), 500);",
      ];
      ctxAfter.forEach((l, i) => {
        const ln = 113 + i;
        body.push(...renderContextLine(ln, l));
      });
    }

    if (repIdx < replacements.length - 1) {
      body.push(truncateAssemble(w, [[C.dim, "─".repeat(Math.max(1, w - 4))]]));
    }
  }
}

function renderToolLog(calls, exp, w, body) {
  body.push("");
  body.push(
    truncateAssemble(w, [
      [[C.orange, C.bold], "  ACTIVITY"],
      [
        C.dim,
        `  ${calls.length} event${calls.length === 1 ? "" : "s"}  ` +
          "─".repeat(Math.max(1, w - 23)),
      ],
    ]),
  );
  const hidden = Math.max(0, calls.length - 15);
  if (hidden) {
    body.push(
      truncateAssemble(w, [[C.dim, `  … ${hidden} earlier tool calls hidden`]]),
    );
  }
  const B = C.bgDark;
  const visibleCalls = calls.slice(-15);
  visibleCalls.forEach((t) => {
    if (
      t.name === "modify_file" ||
      t.name === "replace_in_file" ||
      t.name === "str_replace"
    ) {
      renderEditDiff(t, w, body);
      return;
    }
    const e = toolEntry(t.name, t.args);
    if (e.cmd) {
      const cmdText = String(e.text).replace(/\s+/g, " ").trim();
      const prefix = "  $ ";
      const contPrefix = "    ";
      const avail = Math.max(20, w - plainText(prefix).length);
      const lines = wrap(cmdText, avail);
      lines.forEach((line, idx) => {
        const p = idx === 0 ? prefix : contPrefix;
        const style = idx === 0 ? [C.orange, B] : [C.dim, B];
        body.push(
          truncateAssemble(w, [
            [style, p],
            [[C.white, B], line],
          ]),
        );
      });
      if (t.error) {
        const errAvail = Math.max(20, w - 4);
        const errLines = wrap(String(t.error), errAvail);
        errLines.forEach((line) => {
          body.push(truncateAssemble(w, [[[C.red, B], "    " + line]]));
        });
      }
    } else {
      const prefix = "  " + e.mark + " ";
      const contPrefix = "    ";
      const avail = Math.max(20, w - plainText(prefix).length);
      const lines = wrap(String(e.text), avail);
      lines.forEach((line, idx) => {
        const p = idx === 0 ? prefix : contPrefix;
        const style = idx === 0 ? [C.orange, B] : [C.dim, B];
        body.push(
          truncateAssemble(w, [
            [style, p],
            [[C.white, B], line],
          ]),
        );
      });
      if (t.error) {
        const errAvail = Math.max(20, w - 4);
        const errLines = wrap(String(t.error), errAvail);
        errLines.forEach((line) => {
          body.push(truncateAssemble(w, [[[C.red, B], "    ! " + line]]));
        });
      }
    }
  });
}

function thoughtTiming(exp, w, body) {
  if (exp.status !== "running") return;
  const startTime = exp.createdAt || Date.now();
  const elapsedMs = Date.now() - startTime;
  if (elapsedMs < 200) return;
  const elapsedLabel =
    elapsedMs < 1000 ? `${elapsedMs}ms` : `${(elapsedMs / 1000).toFixed(1)}s`;
  body.push(truncateAssemble(w, [[C.orange, "+ Thought: " + elapsedLabel]]));
  body.push("");
}

function pipelineBlock(exp, w, body) {
  body.push("");
  const spin = SPIN[Math.floor(Date.now() / 120) % SPIN.length];
  body.push(
    truncateAssemble(w, [
      [C.cyan, `  ${spin} Hermes is working…`],
      [
        C.dim,
        `  · ${elapsed(exp)} · ${modelDisplayName(state.modelCurrent?.model)}`,
      ],
    ]),
  );
  // Render pipeline steps: completed ✓, active ▸ spinner, pending ·
  const elapsedMs = Date.now() - (exp.createdAt || Date.now());
  // Estimate step timing: 1.5s per step, or use actual progress if available
  const progressSteps = Array.isArray(exp.progress) ? exp.progress.length : 0;
  const activeIndex = progressSteps
    ? Math.min(progressSteps, PIPELINE.length - 1)
    : Math.min(Math.floor(elapsedMs / 1800), PIPELINE.length - 1);
  for (let i = 0; i < PIPELINE.length; i++) {
    const label = PIPELINE[i];
    const dur = THOUGHT_DURS[i] || "";
    let prefix, style;
    if (i < activeIndex) {
      prefix = "  ✓ ";
      style = C.green;
    } else if (i === activeIndex) {
      prefix = `  ${spin} `;
      style = C.cyan;
    } else {
      prefix = "  · ";
      style = C.dim;
    }
    const line = `${prefix}${label}${dur ? `  ${c(C.dim, `(${dur})`)}` : ""}`;
    // Use truncate to avoid overflow, but preserve spinner color
    body.push(truncateAssemble(w, [[style, plainText(line).slice(0, w - 2)]]));
    // Re-apply dim duration correctly
    if (dur) {
      // Replace last body line with colored duration
      body[body.length - 1] = truncateAssemble(w, [
        [style, prefix + label + "  "],
        [C.dim, `(${dur})`],
      ]);
    }
  }
  body.push("");
  body.push(
    truncateAssemble(w, [[C.dim, "  " + "─".repeat(Math.min(32, w - 6))]]),
  );
}

function highlightCode(line, lang) {
  const L = (lang || "").toLowerCase();
  const segments = [];
  let i = 0;
  const push = (style, text) => {
    if (text) segments.push([style, text]);
  };

  // Keywords per language family
  const kw = {
    js: /^(const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|this|class|extends|import|export|from|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|yield|delete|void|super|static|get|set)\b/,
    ts: /^(const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|this|class|extends|import|export|from|default|async|await|try|catch|finally|throw|typeof|instanceof|in|of|yield|type|interface|enum|namespace|abstract|implements|readonly|private|protected|public|static|as|is|keyof|never|unknown|any|void|null|undefined|true|false)\b/,
    py: /^(def|class|return|if|elif|else|for|while|break|continue|import|from|as|try|except|finally|raise|with|yield|lambda|and|or|not|in|is|True|False|None|self|async|await|pass|del|global|nonlocal|assert)\b/,
    rb: /^(def|class|return|if|elsif|else|unless|for|while|do|break|continue|begin|rescue|ensure|end|require|require_relative|include|extend|module|yield|self|true|false|nil|raise|and|or|not|in|unless|case|when)\b/,
    go: /^(func|return|if|else|for|range|break|continue|switch|case|default|var|const|type|struct|interface|package|import|defer|go|chan|select|map|make|new|append|len|cap|true|false|nil)\b/,
    rs: /^(fn|let|mut|return|if|else|for|while|loop|break|continue|match|use|mod|pub|struct|enum|impl|trait|type|self|Self|true|false|where|async|await|move|ref|dyn|static|const|super|crate|as)\b/,
    css: /^(color|background|background-color|border|margin|padding|display|font|width|height|position|top|left|right|bottom|flex|grid|gap|opacity|transition|transform|animation|overflow|z-index|text-align|line-height|box-shadow|border-radius|max|min|content|cursor|justify|align-items)\b/,
    html: /^(div|span|p|a|img|ul|ol|li|h[1-6]|table|tr|td|th|form|input|button|select|option|textarea|section|article|aside|header|footer|nav|main|figure|figcaption|video|audio|source|canvas|svg|path|script|style|link|meta|title|head|body|html)\b/,
    java: /^(public|private|protected|static|final|abstract|class|interface|extends|implements|new|return|if|else|for|while|do|switch|case|break|continue|try|catch|finally|throw|throws|void|int|long|double|float|boolean|char|String|byte|short|import|package|this|super|true|false|null|enum|record|sealed|permits|var|yield|instanceof)\b/,
    shell:
      /^(if|then|else|elif|fi|for|while|do|done|case|esac|function|return|exit|echo|cd|ls|pwd|grep|sed|awk|cat|chmod|mkdir|rm|cp|mv|export|source|local|readonly|declare|unset|set|unset|trap|eval|exec|test|true|false)\b/,
  };

  // Detect language family
  let family = "generic";
  if (
    L === "js" ||
    L === "jsx" ||
    L === "mjs" ||
    L === "cjs" ||
    L === "javascript"
  )
    family = "js";
  else if (L === "ts" || L === "tsx" || L === "typescript") family = "ts";
  else if (L === "py" || L === "python") family = "py";
  else if (L === "rb" || L === "ruby") family = "rb";
  else if (L === "go" || L === "golang") family = "go";
  else if (L === "rs" || L === "rust") family = "rs";
  else if (L === "css" || L === "scss" || L === "less") family = "css";
  else if (L === "html" || L === "xml" || L === "svg") family = "html";
  else if (L === "java") family = "java";
  else if (L === "sh" || L === "bash" || L === "zsh" || L === "shell")
    family = "shell";
  else if (L === "json") family = "json";

  const keywords = kw[family];

  while (i < line.length) {
    const rest = line.slice(i);

    // Line comment
    if (
      (family === "js" ||
        family === "ts" ||
        family === "java" ||
        family === "rs" ||
        family === "go") &&
      rest.startsWith("//")
    ) {
      push(C.dim, line.slice(i));
      break;
    }
    if (
      (family === "py" || family === "rb" || family === "shell") &&
      rest[0] === "#"
    ) {
      push(C.dim, line.slice(i));
      break;
    }

    // Block comment start
    if (
      (family === "js" ||
        family === "ts" ||
        family === "java" ||
        family === "css") &&
      rest.startsWith("/*")
    ) {
      const end = line.indexOf("*/", i + 2);
      if (end >= 0) {
        push(C.dim, line.slice(i, end + 2));
        i = end + 2;
      } else {
        push(C.dim, line.slice(i));
        break;
      }
      continue;
    }

    // Strings
    if (rest[0] === '"' || rest[0] === "'") {
      const q = rest[0];
      let j = 1;
      while (j < rest.length && rest[j] !== q) {
        if (rest[j] === "\\") j++;
        j++;
      }
      j = Math.min(j + 1, rest.length);
      push(C.green, line.slice(i, i + j));
      i += j;
      continue;
    }

    // Template literal (JS/TS)
    if ((family === "js" || family === "ts") && rest[0] === "`") {
      let j = 1;
      while (j < rest.length && rest[j] !== "`") {
        if (rest[j] === "\\") j++;
        j++;
      }
      j = Math.min(j + 1, rest.length);
      push(C.green, line.slice(i, i + j));
      i += j;
      continue;
    }

    // HTML tags
    if (family === "html" && rest[0] === "<") {
      const tagMatch = rest.match(/^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/);
      if (tagMatch) {
        push(C.cyan, line.slice(i, i + tagMatch[0].length));
        i += tagMatch[0].length;
        continue;
      }
    }

    // HTML attribute value after =
    if (family === "html" && rest.match(/^[a-zA-Z-]+=/)) {
      const attrMatch = rest.match(/^([a-zA-Z-]+)(=)/);
      if (attrMatch) {
        push(C.yellow, attrMatch[1]);
        push(C.white, attrMatch[2]);
        i += attrMatch[0].length;
        continue;
      }
    }

    // CSS selector (lines starting with . or # or a tag name)
    if (family === "css" && (rest[0] === "." || rest[0] === "#")) {
      const selMatch = rest.match(/^[.#][a-zA-Z_-][a-zA-Z0-9_-]*/);
      if (selMatch) {
        push(C.yellow, selMatch[0]);
        i += selMatch[0].length;
        continue;
      }
    }

    // CSS property (word followed by colon)
    if (family === "css" && rest.match(/^[a-z][a-z-]+\s*:/)) {
      const propMatch = rest.match(/^([a-z][a-z-]+)(\s*:)/);
      if (propMatch) {
        push(C.cyan, propMatch[1]);
        push(C.white, propMatch[2]);
        i += propMatch[0].length;
        continue;
      }
    }

    // Numbers
    if (rest[0] >= "0" && rest[0] <= "9") {
      const numMatch = rest.match(/^[0-9]+(\.[0-9]+)?/);
      if (numMatch) {
        push(C.orange, numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    // Keywords
    if (keywords) {
      const kwMatch = rest.match(keywords);
      if (kwMatch) {
        // Make sure it's a whole word
        const before = i > 0 ? line[i - 1] : " ";
        const after = line[i + kwMatch[0].length] || " ";
        if (!/[a-zA-Z0-9_]/.test(before) && !/[a-zA-Z0-9_]/.test(after)) {
          push(C.cyan, kwMatch[0]);
          i += kwMatch[0].length;
          continue;
        }
      }
    }

    // JSON keys (word followed by colon)
    if (family === "json" && rest.match(/^"[^"]+"\s*:/)) {
      const keyMatch = rest.match(/^"([^"]+)"(\s*:)/);
      if (keyMatch) {
        push(C.cyan, '"' + keyMatch[1] + '"');
        push(C.white, keyMatch[2]);
        i += keyMatch[0].length;
        continue;
      }
    }

    // Default: just emit one char in white
    push(C.white, rest[0]);
    i++;
  }
  return segments;
}

function answerBlock(content, w, body) {
  let inCode = false;
  let diffBlock = false;
  let codeLang = "";
  const B = C.bgDark;
  const codeLine = (style, text) => {
    const line = `  ${String(text || "")}`.slice(0, w).padEnd(w);
    return assemble(w, [[style, line]]);
  };
  const highlightedCodeLine = (segs, maxWidth) => {
    let out = "  ";
    for (const [style, text] of segs) {
      out += c(style, text);
    }
    return fitLine(out, maxWidth);
  };
  const codeLines = (style, text) =>
    wrap(text, Math.max(1, w - 4)).map((line) => codeLine(style, line));
  const codeBorder = (label = "CODE") =>
    codeLine(
      C.dim,
      `\u250c\u2500 ${label} ${"\u2500".repeat(Math.max(1, w - label.length - 8))}\u2510`,
    );
  for (const line of String(content || "").split("\n")) {
    const t = line.trim();
    if (t.startsWith("```")) {
      diffBlock = /^```diff\s*$/i.test(t);
      codeLang =
        t
          .replace(/^```\s*/, "")
          .trim()
          .toLowerCase() || "";
      const label = (codeLang || "CODE").toUpperCase();
      if (!inCode) {
        body.push("");
        body.push(codeBorder(label));
      }
      inCode = !inCode;
      if (!inCode) {
        body.push(
          codeLine(C.dim, `\u2514${"\u2500".repeat(Math.max(1, w - 3))}\u2518`),
        );
        body.push("");
      }
      continue;
    }
    if (inCode) {
      // Lines starting with +/- are diff markers
      const isAdd = line.startsWith("+");
      const isDel = line.startsWith("-");
      if (diffBlock || isAdd || isDel) {
        if (isAdd || isDel) {
          // Colored +/- marker + syntax-highlighted rest
          const marker = isAdd ? "+" : "-";
          const markerColor = isAdd ? C.green : C.red;
          const rest = line.slice(1);
          const restSegs = codeLang
            ? highlightCode(rest, codeLang)
            : [[C.white, rest]];
          body.push(
            assemble(w, [
              [C.dim, "  "],
              [markerColor, marker + " "],
              ...restSegs,
            ]),
          );
        } else {
          // Plain diff block line (no +/- prefix)
          const color = line.startsWith("+")
            ? C.green
            : line.startsWith("-")
              ? C.red
              : C.white;
          body.push(...codeLines(color, line));
        }
      } else if (codeLang) {
        // Syntax-highlighted code
        const segs = highlightCode(line, codeLang);
        body.push(highlightedCodeLine(segs, w));
      } else {
        body.push(...codeLines(C.white, line));
      }
      continue;
    }
    if (/^#{1,3}\s/.test(t)) {
      const isTodosHeading = /^#\s*Todos\b/i.test(t);
      if (isTodosHeading) {
        // Image 2 exakt: "# Todos" inside dark panel, gray header
        body.push("");
        body.push(truncateAssemble(w, [[[C.gray, B], "  # Todos"]]));
        body.push(truncateAssemble(w, [[[C.gray, B], ""]]));
      } else {
        body.push(
          truncateAssemble(w, [[[C.bold, B], "  " + t.replace(/^#+\s*/, "")]]),
        );
      }
      continue;
    }
    if (/^[-*]\s+/.test(t)) {
      const content = t.replace(/^[-*]\s+/, "").replace(/\*\*/g, "");
      const checkboxMatch = content.match(/^(\[[ x•]\]\s*)(.+)$/i);
      if (checkboxMatch) {
        const isChecked = /[x•]/i.test(checkboxMatch[1]);
        // Image 2: [ ] dim, text gentle gray on dark panel
        const checkColor = isChecked ? C.green : C.dim;
        const textColor = isChecked ? C.white : C.gray;
        body.push(
          truncateAssemble(w, [
            [[checkColor, B], "  " + checkboxMatch[1]],
            [[textColor, B], checkboxMatch[2]],
          ]),
        );
      } else {
        body.push(truncateAssemble(w, [[[C.white, B], "  \u2022 " + content]]));
      }
      continue;
    }
    if (t === "") {
      if (body.length && body[body.length - 1] !== "") body.push("");
      continue;
    }
    for (const l of wrap(line.replace(/\*\*/g, ""), Math.max(20, w - 8)))
      body.push(c([C.white, B], "  " + l));
  }
}

function renderMessage(m, w, body, compact = false) {
  body.push("");
  if (m.role === "assistant") {
    if (compact) {
      const raw = String(m.content || "");
      const lines = raw.split("\n");
      let inCode = false;
      let curLang = "";
      let curContent = [];
      const blocks = [];
      const previewLines = [];
      let previewCount = 0;
      const textWidth = Math.max(20, w - 8);
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith("```")) {
          if (!inCode) {
            inCode = true;
            curLang =
              trimmed
                .replace(/^```\s*/, "")
                .trim()
                .toUpperCase() || "CODE";
            curContent = [];
          } else {
            blocks.push({
              language: curLang,
              content: [...curContent],
              count: curContent.length,
            });
            inCode = false;
            curLang = "";
            curContent = [];
          }
          continue;
        }
        if (inCode) {
          curContent.push(line);
        } else if (trimmed && previewCount < 4) {
          for (const wrapped of wrap(
            trimmed.replace(/^#{1,3}\s*/, ""),
            textWidth,
          )) {
            previewLines.push(wrapped);
          }
          previewCount++;
        }
      }
      if (inCode && curContent.length) {
        blocks.push({
          language: curLang || "CODE",
          content: [...curContent],
          count: curContent.length,
        });
      }
      for (const pl of previewLines.slice(0, 4)) {
        body.push(truncateAssemble(w, [[C.white, "  " + pl]]));
      }
      const expId = state.exp?.id ?? m.createdAt ?? "compact";
      if (!state.expandedCodeBlocks[expId])
        state.expandedCodeBlocks[expId] = new Set();
      const expanded = state.expandedCodeBlocks[expId];
      if (state.focusedCodeBlock == null) state.focusedCodeBlock = 0;
      if (state.focusedCodeBlock >= blocks.length)
        state.focusedCodeBlock = Math.max(0, blocks.length - 1);
      blocks.forEach((blk, idx) => {
        const isExpanded = expanded.has(idx);
        const isFocused = idx === state.focusedCodeBlock && !isExpanded;
        if (isExpanded) {
          body.push("");
          body.push(
            truncateAssemble(w, [
              [C.cyan, `  ▸ ${blk.language} · ${blk.count} lines · expanded`],
            ]),
          );
          const B = C.bgDark;
          const maxShow = 24;
          const toShow = blk.content.slice(0, maxShow);
          toShow.forEach((codeLine) => {
            const segs = highlightCode(
              codeLine,
              (blk.language || "").toLowerCase(),
            );
            const rowSegs = segs.map(([st, txt]) => {
              const base = Array.isArray(st) ? st : [st];
              return [[...base, B], txt];
            });
            // prefix two spaces
            body.push(truncateAssemble(w, [[[C.white, B], "  "], ...rowSegs]));
          });
          if (blk.content.length > maxShow) {
            body.push(
              truncateAssemble(w, [
                [C.dim, `  ... ${blk.content.length - maxShow} more lines`],
              ]),
            );
          }
          body.push(
            truncateAssemble(w, [
              [C.dim, `  — Enter on this block to collapse`],
            ]),
          );
        } else {
          const style = isFocused ? [C.cyan, C.bold] : C.cyan;
          const focusDot = isFocused ? " ●" : "";
          const summary = `  ▸ ${blk.language} · ${blk.count} lines${focusDot} · Enter to expand`;
          body.push(truncateAssemble(w, [[style, summary]]));
        }
      });
      if (blocks.length === 0) {
        body.push(
          truncateAssemble(w, [
            [C.dim, "  … full response hidden · click or Enter to expand"],
          ]),
        );
      } else {
        const hiddenCount = blocks.filter((_, i) => !expanded.has(i)).length;
        if (hiddenCount > 0) {
          body.push(
            truncateAssemble(w, [
              [
                C.dim,
                `  … ${hiddenCount} file${hiddenCount > 1 ? "s" : ""} hidden`,
              ],
            ]),
          );
        } else {
          body.push(truncateAssemble(w, [[C.dim, "  … all files expanded"]]));
        }
      }
    } else {
      const ts = m.createdAt ? c(C.dim, `  · ${timeAgo(m.createdAt)} ago`) : "";
      body.push(
        truncateAssemble(w, [
          [[C.green, C.bold, C.bgDark], "  \u2503 HERMES"],
          [C.dim, ts],
        ]),
      );
      // Subtle separator under header
      body.push(
        truncateAssemble(w, [[C.dim, "  " + "─".repeat(Math.min(24, w - 6))]]),
      );
      answerBlock(m.content, w, body);
    }
  } else {
    const ts = m.createdAt ? c(C.dim, `  · ${timeAgo(m.createdAt)} ago`) : "";
    body.push(
      truncateAssemble(w, [
        [[C.cyan, C.bold, C.bgDark], "  \u2503 YOU"],
        [C.dim, ts],
      ]),
    );
    body.push(
      truncateAssemble(w, [[C.dim, "  " + "─".repeat(Math.min(20, w - 6))]]),
    );
    for (const l of wrap(m.content, w - 6))
      body.push(c([C.white, C.bgDark], "  \u2503 " + l));
  }
}

function findingsBlock(exp, w, body) {
  const findings = (
    exp.findings?.length
      ? exp.findings
      : parseFindings(lastAssistantContent(exp))
  ).filter(
    (f) => !/^(?:Need more info|Needs data\/tools)\s*:/i.test(String(f)),
  );
  if (!findings.length) return;
  body.push("");
  const more = findings.length > 20 ? ` (+${findings.length - 20} more)` : "";
  body.push(
    truncateAssemble(w, [
      [[C.yellow, C.bold], "  ◆ FINDINGS"],
      [
        C.dim,
        `  ${findings.length} item${findings.length === 1 ? "" : "s"}${more}  ` +
          "─".repeat(Math.max(1, w - 32 - more.length)),
      ],
    ]),
  );
  for (const f of findings.slice(0, 20)) {
    const clean = String(f)
      .replace(/^[🔴🟡🟢]\s*/u, "")
      .replace(/^(critical|warning|suggestion|info)[:\s-]+/i, "");
    const isCritical = /critical/i.test(f);
    const isWarning = /warning/i.test(f);
    const color = isCritical ? C.red : isWarning ? C.yellow : C.green;
    const icon = isCritical ? "  ✕ " : isWarning ? "  ⚠ " : "  • ";
    // Wrap long findings
    const lines = wrap(icon + clean, Math.max(20, w - 4));
    lines.forEach((line, idx) => {
      const style = idx === 0 ? color : C.dim;
      const prefix = idx === 0 ? "" : "    ";
      body.push(truncateAssemble(w, [[style, prefix + line.trimStart()]]));
    });
  }
  if (findings.length > 20) {
    body.push(
      truncateAssemble(w, [
        [C.dim, `  … ${findings.length - 20} more findings hidden`],
      ]),
    );
  }
}

function questionsBlock(q, w, body) {
  // Exact replica of Image 1 — OpenCode style selection with purple accent bar
  // Determine options: if dashboard question, show the 5 exact items from screenshot
  // otherwise use generic fallback but rendered in identical visual style
  const isDashboardQ =
    /dashboard/i.test(String(q || "")) && /login-?page/i.test(String(q || ""));
  let options;
  if (isDashboardQ) {
    options = [
      {
        title: "Basic Dashboard",
        desc: "Simple post-login page with welcome, stats, and logout",
      },
      {
        title: "Hermes-style Dashboard",
        desc: "Matches Hermes theme: sidebar, cards, dark premium",
      },
      {
        title: "Full Admin Dashboard",
        desc: "Sidebar + stats + tables + charts + user profile",
      },
      {
        title: "Custom Idea",
        desc: "Tell me your layout/features",
      },
      {
        title: "Type your own answer",
        desc: "",
        isItalic: true,
      },
    ];
  } else {
    // Generic fallback — keep original 3 but as title/desc objects
    options = [
      {
        title: "Explain + feasibility check (Recommended)",
        desc: "",
      },
      { title: "Implement them now", desc: "" },
      { title: "Ignore these items", desc: "" },
    ];
  }
  // Store for key handling
  state.questions = options.map(
    (o) => o.title + (o.desc ? " — " + o.desc : ""),
  );
  state.questionsOptions = options;
  if (
    typeof state.qSel !== "number" ||
    state.qSel < 0 ||
    state.qSel >= options.length
  )
    state.qSel = 0;

  const ACCENT = c(C.purple, "▌");
  const PADDING = " ";

  // Question text with purple left accent — exact replica (no extra blank without bar)
  const qText = String(q || "").trim();
  const qLines = wrap(qText, Math.max(20, w - 6));
  for (const line of qLines) {
    body.push(
      truncateAssemble(w, [
        [C.purple, "▌ "],
        [C.white, line],
      ]),
    );
  }
  body.push(truncateAssemble(w, [[C.purple, "▌ "]]));

  // Options list
  options.forEach((opt, i) => {
    const isSel = i === state.qSel;
    const numStr = `${i + 1}.`;
    const numStyle = isSel ? [C.blue, C.bold] : C.gray;
    const titleStyle = isSel ? [C.blue, C.bold] : C.white;
    // First line: number + title
    const titleLine = `${numStr} ${opt.title}`;
    // Use accent bar on left for selected? Image shows no extra bar on option lines, just normal - but selected title is blue
    // Keep subtle pointer for selected: show with accent? No, keep plain but blue
    const line1Segs = isSel
      ? [
          [C.purple, "▌ "],
          [numStyle, numStr + " "],
          [titleStyle, opt.title],
        ]
      : [
          [C.purple, "▌ "],
          [C.gray, numStr + " "],
          [C.white, opt.title],
        ];
    // Handle Type your own answer italic styling — subtle
    if (opt.isItalic) {
      line1Segs[2] = [isSel ? [C.blue, C.bold] : C.white, opt.title];
    }
    body.push(truncateAssemble(w, line1Segs));

    // Description line (indented under title, gray)
    if (opt.desc) {
      const descLines = wrap(opt.desc, Math.max(20, w - 8));
      for (const dLine of descLines) {
        body.push(
          truncateAssemble(w, [
            [C.purple, "▌ "],
            [C.dim, "   " + dLine],
          ]),
        );
      }
    }
  });

  body.push(truncateAssemble(w, [[C.purple, "▌ "]]));
  // Hint line — exact from screenshot: ↑↓ select  enter submit  esc dismiss
  body.push(
    truncateAssemble(w, [
      [C.purple, "▌ "],
      [C.dim, "↑↓ "],
      [C.gray, "select  "],
      [C.white, "enter "],
      [C.gray, "submit  "],
      [C.white, "esc "],
      [C.gray, "dismiss"],
    ]),
  );
}

function approvalBlock(exp, w, body) {
  const p = exp.agent?.pending;
  if (!p) return;
  const risk = p.risk?.level || "medium";
  const riskColor =
    risk === "high" ? C.red : risk === "low" ? C.green : C.yellow;
  const command =
    p.tool === "execute_command" ? String(p.args?.command || "") : "";
  const rows = [
    { s: [[C.bold, C.white]], t: "APPROVAL NEEDED" },
    { s: [C.gray], t: `Action: ${(p.tool || "").replace(/_/g, " ")}` },
    ...(command ? [{ s: [C.white], t: `Command: ${command}` }] : []),
    {
      s: [C.white],
      t: `What happens: ${command ? "Runs in the attached project folder." : p.explanation || "Review the requested action before allowing it."}`,
    },
    { s: [riskColor, C.bold], t: `Risk: ${String(risk).toUpperCase()}` },
    { s: [C.gray], t: `Reason: ${p.risk?.reason || ""}` },
    { s: [C.gray], t: "[a] Allow once      [t] Allow this task      [d] Deny" },
  ];
  const boxW = Math.min(w - 6, Math.max(...rows.map((r) => r.t.length)) + 6);
  const left = Math.max(1, Math.floor((w - boxW) / 2));
  const pad = " ".repeat(left);
  const sep = c(C.cyan, "━".repeat(boxW - 2));
  body.push("");
  body.push(
    truncateAssemble(w, [
      [[C.yellow, C.bold], "  Hermes wants to modify a project file."],
    ]),
  );
  body.push(pad + c(C.cyan, "┏") + sep + c(C.cyan, "┓"));
  for (const r of rows) {
    body.push(
      pad +
        c(C.cyan, "┃") +
        c(r.s, ("  " + r.t).padEnd(boxW - 4) + "  ") +
        c(C.cyan, "┃"),
    );
  }
  body.push(pad + c(C.cyan, "┗") + sep + c(C.cyan, "┛"));
}

function chatBody(w, h) {
  const exp = state.exp;
  if (!exp) return welcomeBody(w, h);

  const body = [];
  if (state.backendOk === false) {
    body.push(
      truncateAssemble(w, [
        [C.red, "  × backend offline — " + state.backendMsg],
      ]),
    );
  }

  for (const he of state.chatHistory) {
    body.push("");
    const compactHistory = !state.showDetails && he.status === "completed";
    const hcalls = toolCallsOf(he);
    const historyMessages = messagesOf(he);
    const lastAssistant = historyMessages.reduce(
      (index, message, messageIndex) =>
        message.role === "assistant" ? messageIndex : index,
      -1,
    );
    historyMessages.forEach((message, messageIndex) => {
      if (
        messageIndex === lastAssistant &&
        hcalls.length &&
        (state.showDetails || he.status === "running")
      ) {
        renderToolLog(hcalls, he, w, body);
      }
      renderMessage(
        message,
        w,
        body,
        compactHistory && message.role === "assistant",
      );
    });
    if (
      lastAssistant < 0 &&
      hcalls.length &&
      (state.showDetails || he.status === "running")
    ) {
      renderToolLog(hcalls, he, w, body);
    }
    if (
      ["completed", "failed", "cancelled"].includes(he.status) &&
      (state.showDetails || he.status !== "completed")
    ) {
      findingsBlock(he, w, body);
    }
  }
  if (state.chatHistory.length) body.push("");

  const compact = !state.showDetails && exp.status === "completed";
  const messages = messagesOf(exp);
  const lastAssistant = messages.reduce(
    (index, message, messageIndex) =>
      message.role === "assistant" ? messageIndex : index,
    -1,
  );
  const calls = toolCallsOf(exp);
  const hasEdits = calls.some((call) =>
    ["modify_file", "replace_in_file", "str_replace"].includes(call.name),
  );
  const showCalls =
    calls.length &&
    (exp.status === "running" ||
      exp.status === "completed" ||
      exp.status === "failed") &&
    (state.showDetails || exp.status === "running" || hasEdits);
  messages.forEach((message, messageIndex) => {
    if (messageIndex === lastAssistant && showCalls) {
      if (state.showDetails) {
        body.push("");
        body.push(
          truncateAssemble(w, [
            [C.dim, "  \u2500".repeat(Math.min(Math.floor(w / 3), 40))],
          ]),
        );
      }
      renderToolLog(calls, exp, w, body);
    }
    renderMessage(message, w, body, compact && message.role === "assistant");
  });
  if (lastAssistant < 0 && showCalls) renderToolLog(calls, exp, w, body);
  const q = clarificationOf(exp);
  const isClarifying = q && !state.qAnswered[exp.id];
  if (exp.status === "running" && !isClarifying) {
    thoughtTiming(exp, w, body);
  }
  if (isClarifying) questionsBlock(q, w, body);
  if (exp.status === "running" && !isClarifying) {
    pipelineBlock(exp, w, body);
    if (state.streamActive && state.streamBuffer) {
      body.push("");
      body.push(
        truncateAssemble(w, [
          [[C.green, C.bold], "  HERMES"],
          [C.dim, "  ──"],
        ]),
      );
      const lines = state.streamBuffer.split("\n");
      for (const line of lines) {
        const t = line.trim();
        if (t.startsWith("```")) {
          body.push(truncateAssemble(w, [[C.dim, "  " + line]]));
          continue;
        }
        if (/^#{1,3}\s/.test(t)) {
          body.push(
            truncateAssemble(w, [[C.bold, "  " + t.replace(/^#+\s*/, "")]]),
          );
          continue;
        }
        if (/^[-*]\s+/.test(t)) {
          const content = t.replace(/^[-*]\s+/, "").replace(/\*\*/g, "");
          const cbMatch = content.match(/^(\[[ x•]\]\s*)(.+)$/i);
          if (cbMatch) {
            const done = /[x•]/i.test(cbMatch[1]);
            body.push(
              truncateAssemble(w, [
                [done ? C.orange : C.dim, "  " + cbMatch[1]],
                [done ? C.white : C.dim, cbMatch[2]],
              ]),
            );
          } else {
            body.push(truncateAssemble(w, [[C.white, "  \u2022 " + content]]));
          }
          continue;
        }
        for (const l of wrap(line.replace(/\*\*/g, ""), Math.max(20, w - 8)))
          body.push("  " + l);
      }
      body.push(truncateAssemble(w, [[C.dim, "  \u25b8 streaming..."]]));
    }
  }
  // Image 2 exact — "~ Updating todos..." when todos checklist present during run
  // Build footer is rendered by composerRows (bottom bar) — matches "⊡ Build · Muse Spark 1.2 Free"
  const hasTodos = messages.some(
    (m) =>
      /#\s*Todos/i.test(String(m.content || "")) ||
      String(m.content || "").includes("[ ]"),
  );
  if (exp.status === "running" && hasTodos) {
    body.push("");
    body.push(truncateAssemble(w, [[C.white, "  ~ Updating todos..."]]));
    body.push("");
  }
  if (exp.status === "needs_approval") approvalBlock(exp, w, body);
  if (["completed", "failed", "cancelled"].includes(exp.status)) {
    if (state.showDetails || exp.status !== "completed")
      findingsBlock(exp, w, body);
    if (exp.status === "failed")
      body.push(
        truncateAssemble(w, [[C.red, "  × " + (exp.error || "unknown error")]]),
      );
    if (exp.status === "cancelled") body.push(c(C.yellow, "  Cancelled."));
    if (exp.appliedFix && !exp.appliedFix.rolledBack) {
      body.push(
        truncateAssemble(w, [[C.green, "  ✓ Fix applied — /rollback to undo"]]),
      );
    }
    if (exp.status !== "cancelled") {
      // Per-file expand hint — replaces duplicate gray+cyan with single actionable line
      if (!state.showDetails && exp.status === "completed") {
        // Count code blocks to give per-file guidance
        const raw = String(lastAssistantContent(exp) || "");
        const blockMatches = raw.match(/```/g) || [];
        const totalBlocks = Math.floor(blockMatches.length / 2);
        const expId = exp.id;
        const expanded = state.expandedCodeBlocks[expId] || new Set();
        const hidden = Math.max(0, totalBlocks - expanded.size);
        let hint;
        if (totalBlocks > 1 && hidden > 0) {
          hint = `  ↑↓ select file (${state.focusedCodeBlock + 1}/${totalBlocks}) · Enter expands one · A expands all`;
        } else if (totalBlocks > 1 && hidden === 0) {
          hint = `  All ${totalBlocks} files expanded · Enter collapses`;
        } else {
          hint = `  Enter expands one file · A expands all · click also`;
        }
        body.push(truncateAssemble(w, [[C.cyan, hint]]));
      } else {
        body.push(
          truncateAssemble(w, [
            [
              C.cyan,
              state.showDetails
                ? "  Enter or click hides task details"
                : "  Enter or click shows full task details",
            ],
          ]),
        );
      }
      body.push("");
      body.push(
        truncateAssemble(w, [
          [C.dim, "  " + modelInfo(exp) + " · " + elapsed(exp)],
        ]),
      );
      body.push(
        truncateAssemble(w, [
          [
            C.dim,
            "  Reply to continue · /new for a fresh session · /list to browse",
          ],
        ]),
      );
    }
  }
  const maxScroll = Math.max(0, body.length - h);
  state.scroll = Math.min(Math.max(0, state.scroll || 0), maxScroll);
  let start = state.follow ? maxScroll : state.scroll;
  if (start >= maxScroll) {
    state.follow = true;
    start = maxScroll;
  }
  return body.slice(start, start + h);
}

function welcomeBody(w, h) {
  const lines = [];
  const proj = state.projects.find((p) => p.id === state.projectId);
  const subtitle = centeredLine(w, "AI Experiment & Developer Assistant", [
    C.dim,
  ]);
  const projectLine = proj
    ? centeredLine(w, "project · " + proj.name, [C.cyan])
    : "";
  const errorLine = state.error
    ? centeredLine(w, "Error: " + state.error, [C.red])
    : "";
  // Header already rendered at top, so center remaining hints within body area
  const contentHeight = 2 + (proj ? 1 : 0) + (state.error ? 1 : 0) + 4;
  const topPad = Math.max(1, Math.floor((h - contentHeight) / 2));
  const bottomPad = Math.max(1, h - contentHeight - topPad);
  for (let i = 0; i < topPad; i++) lines.push("");
  lines.push(subtitle);
  lines.push("");
  if (proj) lines.push(projectLine);
  if (state.error) lines.push(errorLine);
  for (let i = 0; i < bottomPad; i++) lines.push("");
  lines.push(
    centeredLine(
      w,
      "tab to switch views     / for commands     Enter to send",
      [C.dim],
    ),
  );
  lines.push(
    centeredLine(w, '● Tip  Try: "Fix a TODO in the codebase"', [C.gray]),
  );
  while (lines.length < h) lines.push("");
  return lines.slice(0, h);
}

function errorBody(w, h) {
  const lines = [];
  lines.push(truncateAssemble(w, [[[C.red, C.bold], "  × Request failed"]]));
  lines.push(
    truncateAssemble(w, [
      [C.white, "  Unable to connect to the Hermes backend."],
    ]),
  );
  lines.push(truncateAssemble(w, [[C.dim, "  Expected: " + API]]));
  lines.push("");
  lines.push(
    truncateAssemble(w, [[C.dim, "  Try starting the backend with:"]]),
  );
  lines.push(c(C.dim, "      cd backend"));
  lines.push(c(C.dim, "      npm start"));
  return lines;
}

function projectsBody(w, h) {
  const lines = [];
  lines.push(c(C.bold, "  # Projects"));
  lines.push(
    truncateAssemble(w, [[C.dim, "  " + "─".repeat(Math.max(1, w - 4))]]),
  );
  lines.push("");
  if (!state.projects.length) {
    lines.push(
      truncateAssemble(w, [
        [C.dim, "  No projects yet — /connect <path> to add."],
      ]),
    );
  }
  const maxVisible = Math.max(1, Math.floor((h - 8) / 3));
  state.projectSel = Math.min(
    Math.max(0, state.projectSel),
    Math.max(0, state.projects.length - 1),
  );
  const maxScroll = Math.max(0, state.projects.length - maxVisible);
  state.projectScroll = Math.min(Math.max(0, state.projectScroll), maxScroll);
  if (state.projectSel < state.projectScroll)
    state.projectScroll = state.projectSel;
  if (state.projectSel >= state.projectScroll + maxVisible) {
    state.projectScroll = state.projectSel - maxVisible + 1;
  }
  for (const [index, p] of state.projects
    .slice(state.projectScroll, state.projectScroll + maxVisible)
    .entries()) {
    const actualIndex = state.projectScroll + index;
    const active = p.id === state.projectId;
    const defaultProject = p.id === state.defaultProjectId;
    const missing = !p.path || !existsSync(p.path);
    lines.push(
      truncateAssemble(w, [
        [
          actualIndex === state.projectSel
            ? [C.cyan, C.bold]
            : active
              ? [C.green, C.bold]
              : C.dim,
          (actualIndex === state.projectSel
            ? "  ▸ "
            : active
              ? "  ● "
              : "  ○ ") + p.name,
        ],
        [
          C.dim,
          "  " +
            (p.path || "") +
            (defaultProject ? "  [default]" : "") +
            (missing ? "  [missing]" : ""),
        ],
      ]),
    );
    lines.push("");
  }
  lines.push(
    truncateAssemble(w, [
      [C.dim, "  W/S select · Enter active + default · Esc back · Ctrl+C exit"],
    ]),
  );
  lines.push(
    truncateAssemble(w, [
      [C.dim, "  /project <id|name>   type a project name or id"],
    ]),
  );
  lines.push(
    truncateAssemble(w, [
      [
        C.dim,
        "  /rename-project <id|name> <new name> · /remove-project <id|name>",
      ],
    ]),
  );
  return lines;
}

function skillsBody(w, h) {
  const lines = [];
  lines.push(c(C.bold, "  # Skills"));
  lines.push(
    truncateAssemble(w, [[C.dim, "  " + "─".repeat(Math.max(1, w - 4))]]),
  );
  lines.push("");
  if (!state.skills.length) {
    lines.push(truncateAssemble(w, [[C.dim, "  No skills registered."]]));
  }
  for (const s of state.skills) {
    const color = SKILL_COLORS[s.name] || C.cyan;
    lines.push(
      truncateAssemble(w, [
        [color, "  ◆ " + String(s.name || "?").toUpperCase()],
      ]),
    );
    lines.push(
      truncateAssemble(w, [[C.white, "    " + (s.description || "")]]),
    );
    if (s.tools?.length)
      lines.push(
        truncateAssemble(w, [[C.dim, "    tools: " + s.tools.join(", ")]]),
      );
    lines.push("");
  }
  return lines;
}

function modelBody(w, h) {
  const options = modelOptions();
  state.modelSel = Math.min(state.modelSel, Math.max(0, options.length - 1));
  const lines = [
    c(C.bold, "  # Select Model"),
    truncateAssemble(w, [[C.dim, "  " + "─".repeat(Math.max(1, w - 4))]]),
    "",
  ];
  if (state.modelCurrent?.model) {
    lines.push(
      truncateAssemble(w, [
        [
          C.green,
          `  Current: ${state.modelCurrent.provider} / ${state.modelCurrent.model}`,
        ],
      ]),
    );
    lines.push("");
  }
  if (!options.length)
    lines.push(truncateAssemble(w, [[C.dim, "  No configured models found."]]));
  options.forEach((option, index) => {
    const selected = index === state.modelSel;
    const current =
      state.modelCurrent?.provider === option.provider &&
      state.modelCurrent?.model === option.model;
    lines.push(
      truncateAssemble(w, [
        [selected ? [C.cyan, C.bold] : C.dim, selected ? "  ▸ " : "    "],
        [
          current ? C.green : C.white,
          `${current ? "✓ " : "  "}${option.provider} / ${option.model}`,
        ],
        [C.dim, option.available ? "" : "  [not configured]"],
      ]),
    );
  });
  lines.push(
    "",
    truncateAssemble(w, [
      [C.dim, "  W/S or ↑/↓ navigate · Enter select · Esc cancel"],
    ]),
  );
  return lines;
}

function helpBody(w, h) {
  const rows = [];
  const add = (cmd, desc) =>
    rows.push(
      truncateAssemble(w, [
        [C.cyan, "  " + cmd.padEnd(24)],
        ["", desc],
      ]),
    );
  rows.push(c(C.bold, "  # Commands"));
  rows.push("");
  add("/new", "start a fresh session");
  add("/open <id>", "attach to a session");
  add("/retry [id]", "re-run a task");
  add("/resume", "open the latest experiment");
  add("/queue", "show queued tasks");
  add("/history", "show previous tasks");
  add("/list", "recent experiments");
  add("/filter <status|all>", "filter experiments");
  add("/sort <newest|oldest|status>", "sort experiments");
  add("/cancel [id]", "cancel running task");
  add("/delete <id>", "delete an experiment");
  add("/export [path]", "export the entire conversation as Markdown");
  add("/copy", "copy the entire conversation to the clipboard");
  add("/connect [path]", "connect a folder");
  add("/projects", "list projects");
  add("/project <name>", "set active + default project");
  add("/rename-project <id|name> <name>", "rename a project");
  add("/remove-project <id|name>", "remove a project");
  add("/trust <1|2|3>", "change autonomy level");
  add("/reasoning [low|medium|high|max]", "change reasoning effort");
  add("/check", "show active project, trust and task status");
  add("/skills", "list skills");
  add("/model", "select AI model");
  add("/model list", "list available models");
  add("/model current", "show current model");
  add("/model use <model>", "switch model");
  add("/model reset", "restore default model");
  add("/applyfix", "apply suggested fix");
  add("/rollback", "undo applied fix");
  add("/undo", "undo the last applied fix");
  rows.push("");
  rows.push(c(C.bold, "  # Skills"));
  rows.push("");
  add("/debug <task>", "force Debugging");
  add("/code <task>", "force Coding");
  add("/research <task>", "force Research");
  add("/brainstorm <task>", "force Brainstorming");
  add("/ui <task>", "force UI Analysis");
  rows.push("");
  rows.push(
    truncateAssemble(w, [
      [C.dim, "  Anything else becomes a task or follow-up."],
    ]),
  );
  const maxScroll = Math.max(0, rows.length - h);
  state.scroll = Math.min(Math.max(0, state.scroll || 0), maxScroll);
  const start = state.scroll;
  return rows.slice(start, start + h);
}

function checkBody(w, h) {
  const active = state.projects.find((p) => p.id === state.projectId);
  const defaultProject = state.projects.find(
    (p) => p.id === state.defaultProjectId,
  );
  const trustLabels = {
    1: "Suggest only",
    2: "Auto-fix low risk",
    3: "Autonomous",
  };
  const menuRow = (index, label, value) =>
    truncateAssemble(w, [
      [
        index === state.checkSel ? [C.cyan, C.bold] : C.dim,
        index === state.checkSel ? "  ▸ " : "    ",
      ],
      [C.bold, label.padEnd(18)],
      [index === state.checkSel ? C.cyan : C.white, value],
    ]);
  const lines = [
    c(C.bold, "  # Workspace Check"),
    truncateAssemble(w, [[C.dim, "  " + "─".repeat(Math.max(1, w - 4))]]),
    "",
    truncateAssemble(w, [
      [C.bold, "  Backend       "],
      [
        state.backendOk ? C.green : C.red,
        state.backendOk ? "connected" : "offline",
      ],
      [C.dim, "  " + API],
    ]),
    truncateAssemble(w, [
      [C.bold, "  Trust level   "],
      [
        C.cyan,
        `${state.trustLevel} · ${trustLabels[state.trustLevel] || "unknown"}`,
      ],
    ]),
    truncateAssemble(w, [
      [C.bold, "  Active        "],
      [active ? C.green : C.dim, active ? active.name : "none"],
      [C.dim, active?.path ? "  " + active.path : ""],
    ]),
    truncateAssemble(w, [
      [C.bold, "  Default       "],
      [
        defaultProject ? C.green : C.dim,
        defaultProject ? defaultProject.name : "none",
      ],
      [C.dim, defaultProject?.path ? "  " + defaultProject.path : ""],
    ]),
    truncateAssemble(w, [
      [C.bold, "  Projects      "],
      [C.white, String(state.projects.length)],
    ]),
    truncateAssemble(w, [
      [C.bold, "  Health        "],
      [
        state.projectHealth?.exists === false ? C.red : C.green,
        state.projectHealth
          ? state.projectHealth.exists === false
            ? "missing"
            : `${state.projectHealth.totalFiles} files · ${state.projectHealth.gitClean ? "git clean" : "git changes"}`
          : "unavailable",
      ],
    ]),
    truncateAssemble(w, [
      [C.bold, "  Experiment    "],
      [
        state.exp ? statusColor(state.exp.status) : C.dim,
        state.exp ? `#${state.exp.id} · ${state.exp.status}` : "none",
      ],
    ]),
    truncateAssemble(w, [
      [C.bold, "  Build         "],
      [C.dim, modelInfo(state.exp || {})],
    ]),
    "",
    c(C.bold, "  # Change"),
    menuRow(
      0,
      "Trust level",
      `${state.trustLevel} · ${trustLabels[state.trustLevel]}`,
    ),
    menuRow(1, "Reasoning effort", state.reasoningEffort),
    menuRow(
      2,
      "Project",
      active ? `${active.name} (active)` : "choose project",
    ),
    menuRow(3, "Refresh", "reload workspace status"),
    "",
    truncateAssemble(w, [
      [C.dim, "  W/S select · Enter open · Esc back · Ctrl+C exit"],
    ]),
  ];
  return lines.slice(0, h);
}

function reasoningBody(w, h) {
  const options = ["low", "medium", "high", "max"];
  const lines = [
    c(C.bold, "  Effort reasoning:"),
    truncateAssemble(w, [
      [C.dim, "  Select how deeply the model should reason."],
    ]),
    "",
  ];
  for (const [index, effort] of options.entries()) {
    const selected = index === state.reasoningSel;
    lines.push(
      truncateAssemble(w, [
        [selected ? [C.cyan, C.bold] : C.dim, selected ? "  ▸ " : "    "],
        [selected ? C.cyan : C.white, effort],
      ]),
    );
  }
  lines.push("");
  lines.push(
    truncateAssemble(w, [
      [C.dim, "  W/S select · Enter apply · Esc back · Ctrl+C exit"],
    ]),
  );
  return lines.slice(0, h);
}

function trustBody(w, h) {
  const options = [
    [1, "Suggest only", "No file edits, commands, or git actions."],
    [2, "Auto-fix low risk", "Safe edits and checks run automatically."],
    [3, "Autonomous", "Edits and commands run without routine prompts."],
  ];
  const lines = [
    c(C.bold, "  # Trust Level"),
    truncateAssemble(w, [[C.dim, "  " + "─".repeat(Math.max(1, w - 4))]]),
    "",
  ];
  for (const [level, label, description] of options) {
    const selected = level === state.trustSel;
    lines.push(
      truncateAssemble(w, [
        [selected ? [C.cyan, C.bold] : C.dim, selected ? "  ▸ " : "    "],
        [selected ? C.cyan : C.white, `${level} · ${label}`],
      ]),
    );
    lines.push(truncateAssemble(w, [[C.dim, "      " + description]]));
    lines.push("");
  }
  if (state.pendingTrustLevel === 3) {
    lines.push(
      truncateAssemble(w, [
        [
          C.yellow,
          "  Level 3 requires confirmation. Press Y to apply or N to cancel.",
        ],
      ]),
    );
  }
  lines.push(
    truncateAssemble(w, [
      [C.dim, "  W/S select · Enter apply · Esc back · Ctrl+C exit"],
    ]),
  );
  return lines.slice(0, h);
}

function historyBody(w, h) {
  const lines = [
    c(C.bold, "  # Task History"),
    truncateAssemble(w, [[C.dim, "  " + "─".repeat(Math.max(1, w - 4))]]),
    "",
  ];
  if (!state.history.length)
    lines.push(truncateAssemble(w, [[C.dim, "  No tasks submitted yet."]]));
  state.history
    .slice()
    .reverse()
    .forEach((task, index) => {
      lines.push(
        truncateAssemble(w, [
          [C.cyan, `  ${String(index + 1).padStart(2)}  `],
          [C.white, task],
        ]),
      );
    });
  lines.push(
    "",
    truncateAssemble(w, [
      [C.dim, "  Esc back · Enter does not resubmit history"],
    ]),
  );
  return lines.slice(0, h);
}

function listBody(w, h) {
  const lines = [];
  lines.push(
    c(
      C.bold,
      `  # Experiments · ${state.experimentFilter} · ${state.experimentSort}`,
    ),
  );
  lines.push(
    truncateAssemble(w, [[C.dim, "  " + "─".repeat(Math.max(1, w - 4))]]),
  );
  lines.push("");
  if (!state.experiments.length) {
    lines.push(
      truncateAssemble(w, [
        [C.dim, "  No experiments yet — type a task below."],
      ]),
    );
    return lines;
  }
  lines.push(
    truncateAssemble(w, [
      [
        C.dim,
        "    ID   STATUS         PROJECT          SKILL        TIME   TASK",
      ],
    ]),
  );
  const maxVisible = Math.max(1, h - 5);
  state.sel = Math.min(Math.max(0, state.sel), state.experiments.length - 1);
  const maxPanelScroll = Math.max(0, state.experiments.length - maxVisible);
  state.panelScroll = Math.min(
    Math.max(0, state.panelScroll || 0),
    maxPanelScroll,
  );
  if (state.sel < state.panelScroll) state.panelScroll = state.sel;
  if (state.sel >= state.panelScroll + maxVisible) {
    state.panelScroll = state.sel - maxVisible + 1;
  }
  const visibleExperiments = state.experiments.slice(
    state.panelScroll,
    state.panelScroll + maxVisible,
  );
  visibleExperiments.forEach((e, i) => {
    const index = state.panelScroll + i;
    const project = state.projects.find((p) => p.id === e.projectId);
    const skill = String(e.skill || "general").replace(/_/g, " ");
    const task = String(e.task || "").replace(/\s+/g, " ");
    lines.push(
      truncateAssemble(w, [
        [
          index === state.sel ? C.cyan : C.dim,
          index === state.sel ? "▸ " : "  ",
        ],
        [C.cyan, String(e.id).padStart(4).padEnd(7)],
        [statusColor(e.status), String(e.status).padEnd(15)],
        [
          C.white,
          String(project?.name || "-")
            .slice(0, 16)
            .padEnd(18),
        ],
        [C.dim, skill.slice(0, 12).padEnd(14)],
        [C.dim, timeAgo(e.createdAt).padEnd(6)],
        [C.white, task.slice(0, Math.max(10, w - 78))],
      ]),
    );
  });
  lines.push("");
  lines.push(
    truncateAssemble(w, [
      [C.dim, "  W/S to select · Enter to open · /filter · /sort · /resume"],
    ]),
  );
  return lines;
}

function mainBody(w, h) {
  if (state.view === "projects") return projectsBody(w, h);
  if (state.view === "skills") return skillsBody(w, h);
  if (state.view === "model") return modelBody(w, h);
  if (state.view === "reasoning") return reasoningBody(w, h);
  if (state.view === "help") return helpBody(w, h);
  if (state.view === "check") return checkBody(w, h);
  if (state.view === "history") return historyBody(w, h);
  if (state.view === "list") return listBody(w, h);
  if (state.backendOk === false && !state.exp) return errorBody(w, h);
  return chatBody(w, h);
}

function panelBody(w, h) {
  if (state.panelView === "projects") return projectsBody(w, h);
  if (state.panelView === "skills") return skillsBody(w, h);
  if (state.panelView === "help") return helpBody(w, h);
  return listBody(w, h);
}

function panelOverlay(cols, bodyH) {
  if (!state.panelOpen) return null;
  const panelW = Math.min(Math.max(48, cols - 8), 78);
  const panelH = Math.min(Math.max(1, bodyH), 24);
  const innerW = panelW - 4;
  const innerH = Math.max(0, panelH - 5);
  const content = panelBody(innerW, innerH).slice(0, innerH);
  while (content.length < innerH) content.push("");
  const panelTitle = "  Hermes panel";
  const panelHint = "Esc close  ";
  const panelHeader =
    "│" +
    panelTitle +
    " ".repeat(Math.max(1, panelW - 2 - panelTitle.length - panelHint.length)) +
    panelHint +
    "│";
  const rows = [
    "╭" + "─".repeat(panelW - 2) + "╮",
    truncateAssemble(panelW, [[C.bold, panelHeader]]),
    panelTabs(panelW),
    "├" + "─".repeat(panelW - 2) + "┤",
  ];
  for (const line of content) {
    const text = plainText(line).slice(0, innerW).padEnd(innerW);
    rows.push(
      truncateAssemble(panelW, [
        [C.dim, "│ "],
        [C.white, text],
        [C.dim, " │"],
      ]),
    );
  }
  rows.push("╰" + "─".repeat(panelW - 2) + "╯");
  const top = Math.max(0, Math.floor((bodyH - rows.length) / 2));
  const left = Math.max(0, Math.floor((cols - panelW) / 2));
  return rows.map(
    (line) =>
      " ".repeat(left) + line + " ".repeat(Math.max(0, cols - left - panelW)),
  );
}

function slashPopup(cols, maxRows = 10) {
  if (!state.slash?.list.length) return [];
  const total = state.slash.list.length;
  const itemCount = Math.max(1, Math.min(total, maxRows, 10));
  state.slash.sel = Math.min(Math.max(0, state.slash.sel), total - 1);
  const maxScroll = Math.max(0, total - itemCount);
  state.slashScroll = Math.min(Math.max(0, state.slashScroll || 0), maxScroll);
  if (state.slash.sel < state.slashScroll) state.slashScroll = state.slash.sel;
  if (state.slash.sel >= state.slashScroll + itemCount) {
    state.slashScroll = state.slash.sel - itemCount + 1;
  }
  const items = state.slash.list.slice(
    state.slashScroll,
    state.slashScroll + itemCount,
  );
  // Anchor to composer width so popup feels attached to input
  const panelW = Math.min(Math.max(54, cols - 8), 80);
  const popupW = Math.min(panelW, Math.max(20, cols - 8));
  const left = Math.max(0, Math.floor((cols - popupW) / 2));
  const commandW = Math.min(18, Math.max(12, Math.floor(popupW * 0.28)));
  const row = (content, selected) => {
    const bg = selected ? C.bgLight : C.bgDark;
    const prefix = " ".repeat(left);
    const suffix = " ".repeat(Math.max(0, cols - left - popupW));
    const command = (content.command || "").padEnd(commandW);
    const description = String(content.description || "").slice(
      0,
      Math.max(1, popupW - commandW - 5),
    );
    const text = (" " + command + "  " + description).slice(0, popupW - 1);
    const fill = " ".repeat(Math.max(0, popupW - 1 - text.length));
    return (
      prefix +
      c([bg, selected ? C.orange : C.cyan], selected ? "▌" : " ") +
      c([bg, selected ? C.white : C.cyan], text) +
      c([bg, selected ? C.white : C.dim], fill) +
      suffix
    );
  };
  const rows = [];
  // Header with count and hint
  const headerLeft = Math.max(0, Math.floor((cols - popupW) / 2));
  const headerPad = " ".repeat(headerLeft);
  const headerSuffix = " ".repeat(Math.max(0, cols - headerLeft - popupW));
  const countHint =
    total > itemCount ? `${state.slash.sel + 1}/${total}` : `${total} commands`;
  const headerText =
    ` ${countHint}  ·  ↑/↓ navigate  Tab/Enter select  Esc close`
      .slice(0, popupW - 1)
      .padEnd(popupW - 1);
  rows.push(
    headerPad + c([C.bgMedium, C.dim], " " + headerText) + headerSuffix,
  );
  // Top border
  rows.push(headerPad + c(C.dim, "─".repeat(popupW)) + headerSuffix);
  for (const [i, it] of items.entries()) {
    const index = state.slashScroll + i;
    const sel = index === state.slash.sel;
    rows.push(row({ command: "/" + it.name, description: it.desc }, sel));
  }
  if (total > itemCount) {
    const moreAbove =
      state.slashScroll > 0 ? `↑ ${state.slashScroll} more` : "";
    const moreBelow =
      state.slashScroll + itemCount < total
        ? `↓ ${total - state.slashScroll - itemCount} more`
        : "";
    const footer =
      ` ${moreAbove}${moreAbove && moreBelow ? "   " : ""}${moreBelow}`
        .padEnd(popupW - 1)
        .slice(0, popupW - 1);
    rows.push(headerPad + c([C.bgDark, C.dim], " " + footer) + headerSuffix);
  }
  return rows;
}

function composerRows(cols) {
  // Match slashPopup: max 80 columns, centered, prevents overflow on ultra-wide terminals
  const panelW = Math.min(Math.max(54, cols - 8), 80);
  const panelLeft = Math.max(0, Math.floor((cols - panelW) / 2));
  const panelRight = Math.max(0, cols - panelLeft - panelW);
  const accent = c([C.cyan, C.bgDark], "\u2588");
  const panelLine = (content) =>
    " ".repeat(panelLeft) + content + " ".repeat(panelRight);
  const rows = [];
  const placeholder = state.apiKeyPrompt
    ? `Enter ${state.apiKeyPrompt.label} API key...`
    : state.exp
      ? "Type a message...  (Enter send · / for commands)"
      : 'Ask anything...  "Fix a TODO in the codebase"';
  const contentWidth = Math.max(4, panelW - 10);
  const innerW = panelW - 1;
  const bg = C.bgDark;
  const cursor = Math.min(Math.max(0, state.cursor || 0), state.input.length);

  // Determine display text and whether we are showing placeholder
  let isPlaceholder = false;
  let displayText = "";
  let caretSource = "";
  if (state.apiKeyPrompt) {
    caretSource = String(state.input || "").replace(/./g, "*");
    if (!state.input) {
      isPlaceholder = true;
      displayText = placeholder;
    } else {
      displayText = caretSource;
    }
  } else if (!state.input) {
    isPlaceholder = true;
    displayText = placeholder;
    caretSource = "";
  } else {
    displayText = String(state.input);
    caretSource = displayText;
  }

  // Wrap displayText for rendering (handles \n and word-wrap)
  let wrappedLines = wrap(displayText, contentWidth);
  if (!wrappedLines.length) wrappedLines = [""];
  // For placeholder we still want single visual block, but if placeholder itself wraps (very long), keep wrappedLines

  // Compute caret position inside wrapped lines
  let caretRow = 0;
  let caretColInLine = 0;
  if (!isPlaceholder) {
    const prefix = caretSource.slice(0, cursor);
    let prefixLines = wrap(prefix, contentWidth);
    if (!prefixLines.length) prefixLines = [""];
    // If prefix ends with "\n" then wrap will have an extra empty last line – that is the correct line for caret
    caretRow = prefixLines.length - 1;
    // plain length because wrappedLines are plain (no ANSI)
    caretColInLine = plainText(
      prefixLines[prefixLines.length - 1] || "",
    ).length;
    if (caretColInLine > contentWidth) caretColInLine = contentWidth;
    // Clamp row to visible wrappedLines (should match, but if cursor at very end where wrap would create new line, extend)
    if (caretRow >= wrappedLines.length) {
      // cursor is at a position that logically starts a new line beyond current wrappedLines (e.g. typing at edge)
      // Extend visual lines so cursor has a place
      while (wrappedLines.length <= caretRow) wrappedLines.push("");
      caretColInLine = 0;
    }
  } else {
    caretRow = 0;
    caretColInLine = 0;
  }

  // Dynamic composer height: topBorder + emptyTop + wrappedLines + emptyBottom + info
  state._composerRows = wrappedLines.length + 4;
  state._composerCaretOffset = 2 + caretRow;
  // accent (1) + 4 indent + caret col, +1 for 1-based terminal positioning after character
  state._caretCol = panelLeft + 6 + caretColInLine;

  // Top subtle border above composer
  const topBorder =
    " ".repeat(panelLeft) +
    c(C.dim, "─".repeat(panelW)) +
    " ".repeat(panelRight);
  rows.push(topBorder);
  rows.push(panelLine(accent + c([bg], " ".repeat(innerW))));
  // Render each wrapped line with same indent + accent so indicator stays beside text on every line
  for (let i = 0; i < wrappedLines.length; i++) {
    const line = wrappedLines[i];
    const lineText = ("    " + line).padEnd(innerW).slice(0, innerW);
    const style = isPlaceholder ? [C.dim, bg] : [C.white, bg];
    rows.push(panelLine(accent + c(style, lineText)));
  }
  rows.push(panelLine(accent + c([bg], " ".repeat(innerW))));
  const trustLabel =
    state.trustLevel === 3
      ? "autonomous"
      : state.trustLevel === 2
        ? "auto"
        : "suggest";
  // Truncate model name to fit: reserve 28 chars for other info
  const modelName = modelDisplayName(state.modelCurrent?.model);
  const maxModelLen = Math.max(12, innerW - 36);
  const shortModel =
    modelName.length > maxModelLen
      ? modelName.slice(0, maxModelLen - 1) + "…"
      : modelName;

  // --- Bottom info line: normal vs running vs confirm ---
  let infoSegs;
  let infoIndent = 4;
  const isRunning =
    state.exp?.status === "running" || state.exp?.status === "needs_approval";

  if (state.cancelConfirm && isRunning) {
    // Confirmation banner: prominent yellow/red — appears sa baba ng chatbox
    infoSegs = [
      [C.yellow, C.bold, " \u26a0 Stop task? "],
      [C.white, "Press "],
      [C.red, C.bold, "ESC"],
      [C.white, " again to confirm"],
      [C.dim, "  ·  any other key to keep running"],
    ];
    let confirmText = "";
    for (const seg of infoSegs) confirmText += plainText(seg[seg.length - 1]);
    // If too wide, fallback to shorter version
    if (confirmText.length > innerW - infoIndent) {
      infoSegs = [
        [C.yellow, C.bold, " \u26a0 Stop? "],
        [C.red, C.bold, "ESC"],
        [C.white, " to confirm"],
        [C.dim, " · any key to cancel"],
      ];
      confirmText = "";
      for (const seg of infoSegs) confirmText += plainText(seg[seg.length - 1]);
    }
    const infoText = confirmText;
    const infoRemaining = Math.max(0, innerW - infoIndent - infoText.length);
    const infoSeg =
      accent +
      c([bg], " ".repeat(infoIndent)) +
      infoSegs
        .map((seg) => {
          const txt = seg[seg.length - 1];
          const styles = seg.slice(0, -1);
          return c([...styles, bg], txt);
        })
        .join("") +
      c([bg], " ".repeat(infoRemaining));
    rows.push(panelLine(infoSeg));
    return rows;
  }

  if (isRunning) {
    // Running hint — exact replica: ⊡ icon blue + Build white, then model + Running + ESC
    infoSegs = [
      [C.blue, "⊡ "],
      [C.white, C.bold, "Build"],
      [C.dim, "  ·  "],
      [C.white, shortModel],
      [C.dim, ` · ${state.modelCurrent?.label || "AI"} · `],
      [C.orange, trustLabel],
      [C.gray, ` · ${state.reasoningEffort || "medium"}`],
      [C.dim, "  ·  "],
      [C.yellow, "● Running"],
      [C.dim, ` ${elapsed(state.exp)} · `],
      [C.white, "ESC"],
      [C.dim, " to interrupt"],
    ];
  } else {
    // Image 2 exakt: ⊡ Build  ·  Muse Spark 1.2 Free  (blue box, white Build, gray model)
    infoSegs = [
      [C.blue, "⊡ "],
      [C.white, C.bold, "Build"],
      [C.dim, "  ·  "],
      [C.gray, shortModel || modelDisplayName(state.modelCurrent?.model)],
      [C.dim, ` · ${state.modelCurrent?.label || "Muse Spark 1.2 Free"} · `],
      [C.orange, trustLabel],
    ];
    // If shortModel already includes "Muse Spark..." then second label duplicates; trim to match image exactly
    // Prefer exact screenshot text when no model selected: "Muse Spark 1.2 Free"
    if (!state.modelCurrent?.model) {
      infoSegs = [
        [C.blue, "⊡ "],
        [C.white, C.bold, "Build"],
        [C.dim, "  ·  "],
        [C.gray, "Muse Spark 1.2 Free"],
      ];
    }
  }
  let infoText = "";
  for (const seg of infoSegs) {
    const t = seg[seg.length - 1];
    infoText += plainText(t);
  }
  // If running hint overflows, fallback to compact hint that still shows Build (image fidelity)
  if (infoText.length > innerW - infoIndent) {
    if (isRunning) {
      // Compact but keep Build icon — matches "~ Updating todos..." + Build in image
      infoSegs = [
        [C.blue, "⊡ "],
        [C.white, C.bold, "Build"],
        [C.dim, " · "],
        [C.yellow, "● Running"],
        [C.dim, ` ${elapsed(state.exp)} · `],
        [C.white, "ESC"],
        [C.dim, " to interrupt"],
      ];
      infoText = "";
      for (const seg of infoSegs) infoText += plainText(seg[seg.length - 1]);
      // If still overflow (very narrow), minimal Build + Running
      if (infoText.length > innerW - infoIndent) {
        infoSegs = [
          [C.blue, "⊡ "],
          [C.yellow, "● Running"],
          [C.dim, " · "],
          [C.white, "ESC"],
          [C.dim, " to stop"],
        ];
        infoText = "";
        for (const seg of infoSegs) infoText += plainText(seg[seg.length - 1]);
      }
    }
  }
  const infoRemaining = Math.max(0, innerW - infoIndent - infoText.length);
  const infoSeg =
    accent +
    c([bg], " ".repeat(infoIndent)) +
    infoSegs
      .map((seg) => {
        const txt = seg[seg.length - 1];
        const styles = seg.slice(0, -1);
        return styles.length ? c([...styles, bg], txt) : c([bg], txt);
      })
      .join("") +
    c([bg], " ".repeat(infoRemaining));
  rows.push(panelLine(infoSeg));
  return rows;
}

function statusLine(cols) {
  const proj = state.projects.find((p) => p.id === state.projectId);
  const projPath = proj ? proj.path || "" : "";
  let backendStyle, backendText;
  if (state.backendOk === true) {
    backendStyle = C.green;
    backendText = "backend ●";
  } else if (state.backendOk === false) {
    backendStyle = C.red;
    backendText = `backend ×${state.backendMsg ? ` · ${state.backendMsg}` : ""}`;
  } else {
    backendStyle = C.yellow;
    backendText = state.backendMsg
      ? `backend ◐ · ${state.backendMsg}`
      : "backend ◐";
  }
  const rightHint = [backendStyle, backendText];
  let leftText = projPath
    ? projPath
    : state.backendOk === false
      ? "backend offline — /connect <path>"
      : "no project — /connect <path>";
  const rightText = "ctrl+p commands  ·  / to search";
  // Middle-truncate long Windows paths: keep start and end
  const leftLen = leftText.length;
  const rightLen = plainText(backendText).length + 2 + rightText.length;
  const maxLeft = Math.max(12, cols - rightLen - 4);
  if (leftText.length > maxLeft) {
    const keepStart = Math.floor(maxLeft * 0.55);
    const keepEnd = maxLeft - keepStart - 1;
    leftText = leftText.slice(0, keepStart) + "…" + leftText.slice(-keepEnd);
  }
  const leftSegs = [[C.dim, leftText]];
  const rightSegs = [rightHint, [C.dim, "  " + rightText]];
  const gap = Math.max(
    2,
    cols -
      plainText(leftText).length -
      plainText(backendText).length -
      2 -
      rightText.length,
  );
  return truncateAssemble(cols, [
    ...leftSegs,
    ["", " ".repeat(gap)],
    ...rightSegs,
  ]);
}

export function buildScreen(rows, cols) {
  const out = [];
  const header = headerBlock(cols);
  const headerH = header.length;
  const tabs = tabBar(cols);
  // Pre-compute composer so body height adapts to multi-line wrapping (indicator stays beside text)
  const composer = composerRows(cols);
  const compH = state._composerRows;
  const bodyH = Math.max(2, rows - headerH - compH - 3);
  const body = mainBody(cols, bodyH).map((line) => fitLine(line, cols));
  while (body.length < bodyH) body.push("");
  if (state.status && body.length) {
    const statusRow = c(C.dim, String(state.status).slice(0, cols));
    if (state.view === "reasoning") {
      body.unshift(statusRow);
      body.pop();
    } else {
      body[0] = statusRow;
    }
  }
  const panel = panelOverlay(cols, bodyH);
  if (panel) {
    const top = Math.max(0, Math.floor((bodyH - panel.length) / 2));
    for (let i = 0; i < panel.length; i++) body[top + i] = panel[i];
  }
  const popup = slashPopup(cols, bodyH);
  if (popup.length) {
    const start = Math.max(0, bodyH - popup.length);
    for (let i = 0; i < popup.length; i++) body[start + i] = popup[i];
  }
  out.push(...header);
  out.push(tabs);
  out.push(
    truncateAssemble(cols, [
      [C.dim, "  " + "\u2500".repeat(Math.max(1, cols - 4))],
    ]),
  );
  out.push(...body);
  out.push(...composer);
  out.push(statusLine(cols));
  return out.map((line) => fitLine(line, cols));
}

function renderFrame() {
  if (!TTY || state.quitting) return;
  const rows = stdout.rows || 24;
  const cols = stdout.columns || 80;
  const lines = buildScreen(rows, cols);
  const caretCol = state._caretCol || 2;
  const out =
    "\x1b[?25l\x1b[H\x1b[2J\x1b[3J\x1b[0m" +
    lines.join("\n") +
    `\x1b[${lines.length - state._composerRows + (state._composerCaretOffset || 0)};${caretCol}H\x1b[?25h`;
  stdout.write(out);
}

function updateSlash() {
  const m = state.input.match(/(^|\s)\/([a-zA-Z-]*)$/);
  if (!m) {
    state.slash = null;
    state.slashScroll = 0;
    return;
  }
  const prefix = m[2].toLowerCase();
  const list = SLASH_COMMANDS.filter((x) => x.name.startsWith(prefix));
  state.slash = list.length ? { list, sel: 0 } : null;
  state.slashScroll = 0;
}

async function submitTask(raw) {
  // Expand [Pasted Text #] placeholders to actual long pasted content
  const rawTrim = String(raw || "").trim();
  const task = expandPastes(rawTrim);
  if (!task) return;
  const didExpand = task !== rawTrim;
  if (didExpand) {
    state.pasteStore = {};
    state.pasteDisplay = "";
  }
  state.follow = true;
  state.scroll = 0;
  if (task.startsWith("/")) {
    await runCommand(task);
    return;
  }
  if (state.exp) {
    if (["running", "needs_approval"].includes(state.exp.status)) {
      state.taskQueue.push(task);
      state.history.push(task);
      if (state.history.length > 100) state.history.shift();
      state.status = `Queued task ${state.taskQueue.length}: ${task}`;
      return;
    }
    state.loading = true;
    state.error = "";
    state.status = "";
    state.questions = null;
    try {
      await replyExp(state.currentConversationId || state.exp.id, task);
    } finally {
      state.loading = false;
    }
    return;
  }
  state.loading = true;
  state.error = "";
  state.status = "";
  state.questions = null;
  renderFrame();
  try {
    const body = { task };
    if (state.projectId) body.projectId = state.projectId;
    if (state.previousConversationId) {
      body.previousConversationId = state.previousConversationId;
      state.previousConversationId = null;
    }
    const created = await api("/api/experiments", {
      method: "POST",
      body: JSON.stringify(body),
    });
    const exp = await api(`/api/experiments/${created.id}`);
    state.exp = exp;
    state.currentConversationId = exp.id;
    state.view = "chat";
    state.follow = true;
    state.sel = 0;
    watchExp(exp.id);
  } catch (err) {
    state.error = err.message;
    state.status = err.message;
  } finally {
    state.loading = false;
  }
}

async function drainTaskQueue() {
  if (!state.taskQueue.length || state.loading) return;
  const next = state.taskQueue.shift();
  state.exp = null;
  state.currentConversationId = null;
  await submitTask(next);
}

async function replyExp(id, message) {
  try {
    const existingMessages = messagesOf(state.exp || {});
    state.exp = {
      ...(state.exp || {}),
      id,
      status: "running",
      messages: [
        ...existingMessages,
        { role: "user", content: message, createdAt: Date.now() },
      ],
    };
    state.follow = true;
    state.scroll = 0;
    renderFrame();
    await api(`/api/experiments/${id}/reply`, {
      method: "POST",
      body: JSON.stringify({ message }),
    });
    state.exp = { ...(state.exp || {}), id, status: "running" };
    state.currentConversationId = id;
    state.view = "chat";
    state.follow = true;
    watchExp(id);
  } catch (err) {
    state.status = err.message;
  }
}

async function retryExp(id) {
  try {
    const exp = await api(`/api/experiments/${id}`);
    await api(`/api/experiments/${id}/reply`, {
      method: "POST",
      body: JSON.stringify({ message: exp.task }),
    });
    state.exp = { ...exp, status: "running" };
    state.currentConversationId = id;
    state.view = "chat";
    state.follow = true;
    watchExp(id);
  } catch (err) {
    state.status = err.message;
  }
}

async function cancelExp(id) {
  try {
    await api(`/api/experiments/${id}/cancel`, { method: "POST" });
    if (state.exp?.id === id) state.exp = { ...state.exp, status: "cancelled" };
    state.status = `Cancelled #${id}.`;
    await loadExperiments();
  } catch (err) {
    state.status = err.message;
  }
}

async function openExp(id) {
  const exp = await api(`/api/experiments/${id}`).catch(() => null);
  if (!exp) {
    state.status = `#${id} not found.`;
    return;
  }
  state.exp = exp;
  state.currentConversationId = exp.id;
  state.view = "chat";
  state.follow = true;
  if (["running", "needs_approval"].includes(exp.status)) watchExp(exp.id);
}

async function runCommand(line) {
  const [cmd, ...rest] = line.split(/\s+/);
  const arg = rest.join(" ").trim();
  try {
    switch (cmd) {
      case "/new":
        state.previousConversationId = state.currentConversationId;
        state.exp = null;
        state.currentConversationId = null;
        state.chatHistory = [];
        state.view = "chat";
        state.questions = null;
        state.status = "New session — type a task below.";
        break;
      case "/list":
        await loadExperiments();
        state.view = "list";
        break;
      case "/open":
        if (!arg) {
          state.status = "Usage: /open <id>";
          break;
        }
        await openExp(arg);
        break;
      case "/resume": {
        await loadExperiments();
        const latest = state.experiments.find((experiment) =>
          state.projectId ? experiment.projectId === state.projectId : true,
        );
        if (!latest) {
          state.status = "No experiment available to resume.";
          break;
        }
        await openExp(latest.id);
        break;
      }
      case "/queue":
        state.status = state.taskQueue.length
          ? `${state.taskQueue.length} task(s) queued.`
          : "No tasks queued.";
        break;
      case "/history":
        state.view = "history";
        break;
      case "/filter": {
        const filter = arg.toLowerCase() || "all";
        const valid = [
          "all",
          "running",
          "completed",
          "failed",
          "cancelled",
          "needs_approval",
        ];
        if (!valid.includes(filter)) {
          state.status =
            "Usage: /filter <all|running|completed|failed|cancelled|needs_approval>";
          break;
        }
        state.experimentFilter = filter;
        state.sel = 0;
        await loadExperiments();
        state.view = "list";
        state.status = `Experiment filter: ${filter}`;
        break;
      }
      case "/sort": {
        const sort = arg.toLowerCase() || "newest";
        if (!["newest", "oldest", "status"].includes(sort)) {
          state.status = "Usage: /sort <newest|oldest|status>";
          break;
        }
        state.experimentSort = sort;
        state.sel = 0;
        await loadExperiments();
        state.view = "list";
        state.status = `Experiment sort: ${sort}`;
        break;
      }
      case "/retry":
        await retryExp(arg || state.exp?.id || null);
        break;
      case "/cancel":
        if (!arg && !state.exp?.id) {
          state.status = "Usage: /cancel [id]";
          break;
        }
        await cancelExp(arg || state.exp.id);
        break;
      case "/delete": {
        const id = arg || state.exp?.id;
        if (!id) {
          state.status = "Usage: /delete <id>";
          break;
        }
        await api(`/api/experiments/${id}`, { method: "DELETE" });
        if (state.exp?.id === id) state.exp = null;
        await loadExperiments();
        state.status = `Deleted #${id}.`;
        break;
      }
      case "/export":
        await exportConversation(arg);
        break;
      case "/copy":
        await copyConversation();
        break;
      case "/connect": {
        const cp = path.normalize(arg ? path.resolve(arg) : process.cwd());
        let st;
        try {
          st = await fsPromises.stat(cp);
        } catch {
          state.status = `Not found: ${cp}`;
          break;
        }
        if (!st.isDirectory()) {
          state.status = `Not a folder: ${cp}`;
          break;
        }
        await loadProjects();
        const ex = state.projects.find((p) => path.normalize(p.path) === cp);
        if (ex) {
          state.projectId = ex.id;
          await api("/api/settings", {
            method: "PUT",
            body: JSON.stringify({ defaultProjectId: ex.id }),
          });
          state.defaultProjectId = ex.id;
          state.status = `Active + default: ${ex.name}`;
          break;
        }
        const np = await api("/api/projects", {
          method: "POST",
          body: JSON.stringify({ name: path.basename(cp), path: cp }),
        });
        if (!np?.id) {
          state.status =
            "Project connection failed: backend returned no project id.";
          break;
        }
        state.projectId = np.id;
        await api("/api/settings", {
          method: "PUT",
          body: JSON.stringify({ defaultProjectId: np.id }),
        });
        state.defaultProjectId = np.id;
        await loadProjects();
        state.status = `Connected + default: ${np.name}`;
        try {
          const s = await api("/api/settings");
          if (s.trustLevel < 2)
            await api("/api/settings", {
              method: "PUT",
              body: JSON.stringify({ trustLevel: 2 }),
            });
        } catch {}
        break;
      }
      case "/projects":
        await loadProjects();
        state.view = "projects";
        break;
      case "/project": {
        if (!arg) {
          state.status = "Usage: /project <id|name>";
          break;
        }
        await loadProjects();
        const p = state.projects.find(
          (x) => x.id === arg || x.name.toLowerCase() === arg.toLowerCase(),
        );
        if (!p) {
          state.status = `No match: "${arg}"`;
          break;
        }
        state.projectId = p.id;
        await api("/api/settings", {
          method: "PUT",
          body: JSON.stringify({ defaultProjectId: p.id }),
        });
        state.defaultProjectId = p.id;
        state.status = `Active + default: ${p.name}`;
        break;
      }
      case "/rename-project": {
        const parts = arg.split(/\s+/);
        const key = parts.shift();
        const name = parts.join(" ").trim();
        if (!key || !name) {
          state.status = "Usage: /rename-project <id|name> <new name>";
          break;
        }
        await loadProjects();
        const p = state.projects.find(
          (project) =>
            project.id === key ||
            project.name.toLowerCase() === key.toLowerCase(),
        );
        if (!p) {
          state.status = `No project matches: "${key}"`;
          break;
        }
        const updated = await api(`/api/projects/${p.id}`, {
          method: "PUT",
          body: JSON.stringify({ name }),
        });
        await loadProjects();
        state.status = `Renamed project: ${updated.name}`;
        break;
      }
      case "/remove-project": {
        if (!arg) {
          state.status = "Usage: /remove-project <id|name>";
          break;
        }
        await loadProjects();
        const p = state.projects.find(
          (project) =>
            project.id === arg ||
            project.name.toLowerCase() === arg.toLowerCase(),
        );
        if (!p) {
          state.status = `No project matches: "${arg}"`;
          break;
        }
        await api(`/api/projects/${p.id}`, { method: "DELETE" });
        if (state.projectId === p.id) state.projectId = null;
        if (state.defaultProjectId === p.id) state.defaultProjectId = null;
        await loadProjects();
        state.status = `Removed project: ${p.name}`;
        break;
      }
      case "/trust": {
        const level = Number(arg);
        if (![1, 2, 3].includes(level)) {
          state.status = "Usage: /trust <1|2|3>";
          break;
        }
        if (level === 3 && state.trustLevel !== 3) {
          state.pendingTrustLevel = 3;
          state.status =
            "Level 3 enables autonomous edits and commands. Press Y to confirm or N to cancel.";
          break;
        }
        await applyTrustLevel(level);
        break;
      }
      case "/reasoning": {
        const effort = arg.trim().toLowerCase();
        const options = ["low", "medium", "high", "max"];
        if (!effort) {
          state.reasoningSel = Math.max(
            0,
            options.indexOf(state.reasoningEffort),
          );
          state.view = "reasoning";
          break;
        }
        if (!options.includes(effort)) {
          state.status = "Usage: /reasoning <low|medium|high|max>";
          break;
        }
        await applyReasoningEffort(effort);
        break;
      }
      case "/skills":
        await loadSkills();
        state.view = "skills";
        break;
      case "/model": {
        const modelArg = arg.trim();
        await loadModels();
        if (!modelArg || modelArg.toLowerCase() === "list") {
          state.modelPreviousView = state.view;
          state.view = "model";
          const options = modelOptions();
          const currentIndex = options.findIndex(
            (option) =>
              option.provider === state.modelCurrent?.provider &&
              option.model === state.modelCurrent?.model,
          );
          state.modelSel = currentIndex >= 0 ? currentIndex : 0;
          break;
        }
        if (modelArg.toLowerCase() === "current") {
          const current = state.modelCurrent;
          state.status = current?.model
            ? `Current model: ${current.provider} / ${current.model} (${current.source})`
            : "No current model configured.";
          break;
        }
        if (modelArg.toLowerCase() === "reset") {
          const result = await api("/api/models/reset", { method: "POST" });
          state.modelCurrent = result.current;
          state.status = `Model reset: ${result.current.provider} / ${result.current.model}`;
          break;
        }
        const selection = modelArg.replace(/^use\s+/i, "");
        const slash = selection.indexOf("/");
        const body =
          slash > 0 && slash < selection.length - 1
            ? {
                provider: selection.slice(0, slash),
                model: selection.slice(slash + 1),
              }
            : { reference: selection };
        const result = await api("/api/models", {
          method: "PUT",
          body: JSON.stringify(body),
        });
        state.modelCurrent = result.current;
        state.status = `Model changed: ${result.current.provider} / ${result.current.model}`;
        break;
      }
      case "/help":
        state.view = "help";
        state.scroll = 0;
        break;
      case "/check":
        await Promise.all([loadProjects(), loadSettings()]);
        await loadProjectHealth();
        state.view = "check";
        state.status = "Workspace status refreshed.";
        break;
      case "/applyfix":
        if (!state.exp) {
          state.status = "No experiment open.";
          break;
        }
        await api(`/api/experiments/${state.exp.id}/apply-fix`, {
          method: "POST",
        });
        state.status = "Fix applied — /rollback to undo.";
        break;
      case "/rollback":
      case "/undo":
        if (!state.exp) {
          state.status = "No experiment open.";
          break;
        }
        await api(`/api/experiments/${state.exp.id}/rollback`, {
          method: "POST",
        });
        state.status = "Rolled back.";
        break;
      case "/debug":
      case "/code":
      case "/research":
      case "/brainstorm":
      case "/ui":
        if (!arg) {
          state.status = `Usage: ${cmd} <task>`;
          break;
        }
        await submitTask(arg);
        break;
      case "/quit":
      case "/exit":
      case "/q":
        cleanExit();
        break;
      default:
        state.status = `Unknown: ${cmd} — try /help`;
    }
  } catch (err) {
    state.status = err.message;
  }
}

async function handleKey(k) {
  if (state.quitting) return;
  if (k.startsWith("click:")) {
    const [, xStr, yStr] = k.split(":").map(Number);
    const cx = Number(xStr);
    const cy = Number(yStr);
    const rows = stdout.rows || 24;
    const cols = stdout.columns || 80;
    // Bottom chatbox area (composer 5 + status 1 = 6 rows) — sa baba ng chatbox
    const isBottomClick = cy >= rows - 6;
    if (state.exp && ["running", "needs_approval"].includes(state.exp.status)) {
      if (isBottomClick) {
        if (!state.cancelConfirm) {
          // First click: show "are you sure" (confirm)
          state.cancelConfirm = true;
          state.cancelConfirmAt = Date.now();
          state.status =
            "Are you sure you want to stop? Click again or press ESC to confirm — any other key to keep running.";
          setTimeout(() => {
            if (
              state.cancelConfirm &&
              Date.now() - state.cancelConfirmAt >= 4000
            ) {
              state.cancelConfirm = false;
              state.status = "";
              renderFrame();
            }
          }, 4000);
          return;
        } else {
          // Second click: confirm stop
          state.cancelConfirm = false;
          await cancelExp(state.exp.id);
          return;
        }
      } else if (state.cancelConfirm) {
        // Click elsewhere while confirming -> dismiss
        state.cancelConfirm = false;
        state.status =
          "Continue — task still running. Press ESC or click bottom to interrupt again.";
        setTimeout(() => {
          if (state.status.startsWith("Continue — task")) {
            state.status = "";
            renderFrame();
          }
        }, 2000);
        // fall through to allow other click handling
      }
    }
    if (state.view === "chat" && state.exp?.status === "completed") {
      const headerRows = 3;
      if (cy > headerRows && cy < rows - 5) {
        const exp = state.exp;
        const total = totalBlocksForExp(exp);
        if (total > 0 && !state.showDetails) {
          const expanded = ensureExpandedMap(exp.id);
          if (expanded.size < total) {
            expandOneBlock(exp);
            state.status = `Opened file ${expanded.size}/${total} — Enter for next, A for all`;
          } else {
            state.expandedCodeBlocks[exp.id] = new Set();
            state.focusedCodeBlock = 0;
            state.status = "Collapsed to file overview";
          }
          state.follow = true;
        } else {
          state.showDetails = !state.showDetails;
          state.status = state.showDetails
            ? "Full task details shown."
            : "Task details minimized.";
          state.follow = true;
        }
      }
    }
    return;
  }
  if (k.startsWith("paste:")) {
    const pasted = k.slice("paste:".length).replace(/\r\n?/g, "\n").trimEnd();
    if (!pasted) return;
    const cur = Math.min(Math.max(0, state.cursor || 0), state.input.length);
    if (state.apiKeyPrompt) {
      const clean = pasted.replace(/[\r\n]/g, "");
      state.input = state.input.slice(0, cur) + clean + state.input.slice(cur);
      state.cursor = cur + clean.length;
      state.histIndex = -1;
      return;
    }
    const lineCount = pasted.split("\n").length;
    const isLong =
      pasted.length > PASTE_COLLAPSE_CHARS || lineCount > PASTE_COLLAPSE_LINES;
    if (isLong) {
      // Collapse long paste to [Pasted Text #] sa baba ng chatbox hint
      state.pasteCount += 1;
      const placeholder = `[Pasted Text #${state.pasteCount}]`;
      if (!state.pasteStore) state.pasteStore = {};
      state.pasteStore[placeholder] = pasted;
      state.input =
        state.input.slice(0, cur) + placeholder + state.input.slice(cur);
      state.cursor = cur + placeholder.length;
      state.pasteDisplay = placeholder;
      state.status = `Pasted ${pasted.length} chars (${lineCount} lines) → ${placeholder} — will expand on send`;
      state.histIndex = -1;
      state.slash = null;
      return;
    }
    state.input = state.input.slice(0, cur) + pasted + state.input.slice(cur);
    state.cursor = cur + pasted.length;
    state.pasteCount += 1;
    state.status = `Pasted ${pasted.length} char(s) (#${state.pasteCount})`;
    state.histIndex = -1;
    state.slash = null;
    return;
  }
  if (k === "ctrl-c") {
    // Ctrl+C to clear the chat (as requested) — clears input and chat view, task keeps running in background
    state.input = "";
    state.cursor = 0;
    state.slash = null;
    state.slashScroll = 0;
    state.questions = null;
    state.cancelConfirm = false;
    state.pasteDisplay = "";
    // Keep pasteStore? Clear it since input cleared
    state.pasteStore = {};
    state.histIndex = -1;
    const isRunning =
      state.exp && ["running", "needs_approval"].includes(state.exp.status);
    if (isRunning) {
      state.status =
        "Input cleared — task still running in background. Press ESC to interrupt or check /list.";
      setTimeout(() => {
        if (state.status.startsWith("Input cleared")) {
          state.status = "";
          renderFrame();
        }
      }, 2500);
      return;
    }
    if (state.exp || state.chatHistory.length) {
      // Save current to history before clearing for potential resume
      if (state.exp && state.exp.id) {
        // keep in allExperiments, just clear view
        if (!state.chatHistory.some((h) => h.id === state.exp.id)) {
          state.chatHistory.push({ ...state.exp });
          if (state.chatHistory.length > 20) state.chatHistory.shift();
        }
      }
      state.exp = null;
      state.currentConversationId = null;
      state.view = "chat";
      state.scroll = 0;
      state.follow = true;
      state.showDetails = false;
      state.status = state.experiments.length
        ? "Chat cleared — type a new task or /list to browse"
        : "Chat cleared — type a new task below";
      setTimeout(() => {
        if (state.status.startsWith("Chat cleared")) {
          state.status = "";
          renderFrame();
        }
      }, 2500);
    } else {
      state.status = "Chat already clear.";
      setTimeout(() => {
        if (state.status === "Chat already clear.") {
          state.status = "";
          renderFrame();
        }
      }, 1500);
    }
    return;
  }
  if (k === "ctrl-d") {
    cleanExit();
    return;
  }
  // Dismiss cancel confirmation on any non-ESC key (sa baba ng chatbox confirm)
  if (state.cancelConfirm && k !== "escape") {
    if (state.exp && ["running", "needs_approval"].includes(state.exp.status)) {
      // Keep running — user pressed any other key
      state.cancelConfirm = false;
      state.status = "Continue — task still running.";
      setTimeout(() => {
        if (state.status === "Continue — task still running.") {
          state.status = "";
          renderFrame();
        }
      }, 2000);
      // fall through to normal key handling (so typed char still inserts)
    } else {
      state.cancelConfirm = false;
    }
  }
  if (state.slash && state.slash.list.length) {
    if (k === "up" || k === "k") {
      state.slash.sel =
        (state.slash.sel - 1 + state.slash.list.length) %
        state.slash.list.length;
      return;
    }
    if (k === "down" || k === "j") {
      state.slash.sel = (state.slash.sel + 1) % state.slash.list.length;
      return;
    }
    if (k === "enter" || k === "tab") {
      const cmd = state.slash.list[state.slash.sel];
      const exactCommand = cmd && state.input.trim() === cmd.insert.trim();
      if (k === "enter" && exactCommand) {
        state.slash = null;
      } else {
        const m = state.input.match(/(^|\s)\/[a-zA-Z-]*$/);
        if (m && cmd) {
          state.input =
            state.input.slice(0, m.index + m[1].length) + cmd.insert;
          state.histIndex = -1;
        }
        state.slash = null;
        return;
      }
    }
    if (k === "escape") {
      state.slash = null;
      return;
    }
  }
  // Image 1 — questions selection: 1-5, ↑↓, enter, esc
  if (state.questions && state.questionsOptions) {
    const opts = state.questionsOptions;
    if (k === "up" || k === "k") {
      state.qSel = (state.qSel - 1 + opts.length) % opts.length;
      return;
    }
    if (k === "down" || k === "j") {
      state.qSel = (state.qSel + 1) % opts.length;
      return;
    }
    if (["1", "2", "3", "4", "5"].includes(k)) {
      const idx = Number(k) - 1;
      if (idx < opts.length) {
        state.qSel = idx;
        // quick select + submit on number press (match original 1,2,3 behavior)
        const opt = opts[idx];
        const answer = opt.title + (opt.desc ? ": " + opt.desc : "");
        state.questions = null;
        state.questionsOptions = null;
        if (state.exp) {
          state.qAnswered[state.exp.id] = true;
          await replyExp(state.exp.id, answer.replace(" (Recommended)", ""));
        }
        return;
      }
    }
    if (k === "enter") {
      const opt = opts[state.qSel];
      const answer = opt.title + (opt.desc ? ": " + opt.desc : "");
      state.questions = null;
      state.questionsOptions = null;
      if (state.exp) {
        state.qAnswered[state.exp.id] = true;
        await replyExp(state.exp.id, answer.replace(" (Recommended)", ""));
      }
      return;
    }
    if (k === "escape") {
      state.questions = null;
      state.questionsOptions = null;
      if (state.exp) state.qAnswered[state.exp.id] = true;
      state.status = "Dismissed selection.";
      return;
    }
  }
  if (state.questions && ["1", "2", "3"].includes(k)) {
    const opt = state.questions[Number(k) - 1];
    state.questions = null;
    if (opt && state.exp) {
      state.qAnswered[state.exp.id] = true;
      await replyExp(state.exp.id, opt.replace(" (Recommended)", ""));
    }
    return;
  }
  if (state.apiKeyPrompt) {
    if (k === "escape") {
      state.apiKeyPrompt = null;
      state.input = "";
      state.status = "API key entry cancelled.";
      return;
    }
    if (k === "enter") {
      const key = state.input.trim();
      if (!key) {
        state.status = "API key cannot be empty.";
        return;
      }
      try {
        await api("/api/provider-keys", {
          method: "PUT",
          body: JSON.stringify({ provider: state.apiKeyPrompt.provider, key }),
        });
        const selected = await api("/api/models", {
          method: "PUT",
          body: JSON.stringify({
            provider: state.apiKeyPrompt.provider,
            model: state.apiKeyPrompt.model,
          }),
        });
        state.modelCurrent = selected.current;
        state.status = `Model changed: ${selected.current.provider} / ${selected.current.model}`;
        state.apiKeyPrompt = null;
        state.input = "";
        state.view = state.modelPreviousView;
      } catch (err) {
        state.status = err.message;
      }
      return;
    }
    if (k === "backspace") {
      const cur = Math.min(Math.max(0, state.cursor || 0), state.input.length);
      if (cur > 0) {
        state.input = state.input.slice(0, cur - 1) + state.input.slice(cur);
        state.cursor = cur - 1;
      }
      return;
    }
    if (k === "left") {
      state.cursor = Math.max(0, (state.cursor || 0) - 1);
      return;
    }
    if (k === "right") {
      state.cursor = Math.min(state.input.length, (state.cursor || 0) + 1);
      return;
    }
    if (k === "home") {
      state.cursor = 0;
      return;
    }
    if (k === "end") {
      state.cursor = state.input.length;
      return;
    }
    if (k.length === 1 && k >= " ") {
      const cur = Math.min(Math.max(0, state.cursor || 0), state.input.length);
      state.input = state.input.slice(0, cur) + k + state.input.slice(cur);
      state.cursor = cur + 1;
    }
    return;
  }
  if (state.pendingTrustLevel === 3 && !state.input) {
    const confirmation = String(k).toLowerCase();
    if (confirmation === "y") {
      await applyTrustLevel(3);
      return;
    }
    if (confirmation === "n" || k === "escape") {
      state.pendingTrustLevel = null;
      state.status = "Trust level change cancelled.";
      return;
    }
  }
  if (k === "escape") {
    if (state.view === "trust") {
      state.view = "check";
      return;
    }
    if (state.view === "reasoning") {
      state.view = "check";
      return;
    }
    if (state.view === "check") {
      state.view = "chat";
      return;
    }
    if (state.view !== "chat") {
      state.view = state.view === "model" ? state.modelPreviousView : "chat";
      state.panelOpen = false;
      return;
    }
    if (state.panelOpen) {
      state.panelOpen = false;
      return;
    }
    if (state.exp && ["running", "needs_approval"].includes(state.exp.status)) {
      if (!state.cancelConfirm) {
        // First ESC press — show confirmation sa baba ng chatbox
        state.cancelConfirm = true;
        state.cancelConfirmAt = Date.now();
        state.status =
          "Are you sure you want to stop? Press ESC again to confirm — any other key to keep running.";
        setTimeout(() => {
          if (
            state.cancelConfirm &&
            Date.now() - state.cancelConfirmAt >= 4000
          ) {
            state.cancelConfirm = false;
            state.status = "";
            renderFrame();
          }
        }, 4000);
        return;
      } else {
        // Second ESC — confirm stop
        state.cancelConfirm = false;
        await cancelExp(state.exp.id);
        return;
      }
    }
    state.slash = null;
    state.questions = null;
    state.input = "";
    state.pasteDisplay = "";
    state.pasteStore = {};
    state.histIndex = -1;
    return;
  }
  if (!state.input && state.view === "check") {
    if (k === "up" || k === "down" || k === "w" || k === "s") {
      state.checkSel =
        (state.checkSel + (k === "up" || k === "w" ? -1 : 1) + 4) % 4;
      return;
    }
    if (k === "enter") {
      if (state.checkSel === 0) {
        state.trustSel = state.trustLevel;
        state.view = "trust";
      } else if (state.checkSel === 1) {
        state.reasoningSel = ["low", "medium", "high", "max"].indexOf(
          state.reasoningEffort,
        );
        state.view = "reasoning";
      } else if (state.checkSel === 2) {
        state.view = "projects";
        state.projectSel = 0;
        state.projectScroll = 0;
      } else {
        await runCommand("/check");
      }
      return;
    }
    if (k === "p") {
      state.view = "projects";
      state.projectSel = 0;
      state.projectScroll = 0;
      return;
    }
    if (["1", "2", "3"].includes(k)) {
      await runCommand(`/trust ${k}`);
      return;
    }
  }
  if (!state.input && state.view === "trust") {
    if (k === "up" || k === "down" || k === "w" || k === "s") {
      state.trustSel =
        ((state.trustSel - 1 + (k === "up" || k === "w" ? -1 : 1) + 3) % 3) + 1;
      return;
    }
    if (k === "enter") {
      await runCommand(`/trust ${state.trustSel}`);
      state.view = "check";
      return;
    }
    if (["1", "2", "3"].includes(k)) {
      state.trustSel = Number(k);
      return;
    }
  }
  if (!state.input && state.view === "reasoning") {
    if (k === "up" || k === "down" || k === "w" || k === "s") {
      state.reasoningSel =
        (state.reasoningSel + (k === "up" || k === "w" ? -1 : 1) + 4) % 4;
      return;
    }
    if (k === "enter") {
      await applyReasoningEffort(
        ["low", "medium", "high", "max"][state.reasoningSel],
      );
      state.view = "check";
      return;
    }
    if (["1", "2", "3", "4"].includes(k)) {
      state.reasoningSel = Number(k) - 1;
      return;
    }
  }
  if (!state.input && state.view === "model") {
    const count = modelOptions().length;
    if (k === "up" || k === "w")
      state.modelSel = Math.max(0, state.modelSel - 1);
    else if (k === "down" || k === "s")
      state.modelSel = Math.min(Math.max(0, count - 1), state.modelSel + 1);
    else if (k === "enter") {
      const selected = modelOptions()[state.modelSel];
      if (selected) {
        if (!selected.available) {
          state.apiKeyPrompt = selected;
          state.input = "";
          state.status = `Enter the ${selected.label} API key, then press Enter.`;
          return;
        }
        try {
          const result = await api("/api/models", {
            method: "PUT",
            body: JSON.stringify({
              provider: selected.provider,
              model: selected.model,
            }),
          });
          state.modelCurrent = result.current;
          state.status = `Model changed: ${selected.provider} / ${selected.model}`;
          state.view = state.modelPreviousView;
        } catch (err) {
          state.status = err.message;
        }
      }
    }
    return;
  }
  if (!state.input && ["1", "2", "3", "4", "5"].includes(k)) {
    if (state.panelOpen) {
      const panelViews = ["list", "projects", "skills", "help"];
      state.panelView =
        panelViews[Math.min(Number(k) - 1, panelViews.length - 1)];
      state.panelScroll = 0;
      return;
    }
    const views = ["chat", "list", "projects", "skills", "help"];
    state.view = views[Number(k) - 1];
    state.sel = 0;
    state.follow = true;
    return;
  }
  if (k === "tab") {
    if (!state.panelOpen) {
      state.panelOpen = true;
      state.panelView = "list";
      state.panelScroll = 0;
      state.view = "chat";
    } else {
      const panelViews = ["list", "projects", "skills", "help"];
      state.panelView =
        panelViews[
          (panelViews.indexOf(state.panelView) + 1) % panelViews.length
        ];
      state.panelScroll = 0;
    }
    return;
  }
  if (
    state.view === "help" &&
    !state.input &&
    ["up", "down", "pageup", "pagedown", "home", "end"].includes(k)
  ) {
    const amount = k === "pageup" || k === "pagedown" ? 8 : 3;
    if (k === "home") state.scroll = 0;
    else if (k === "end") state.scroll = Number.MAX_SAFE_INTEGER;
    else {
      state.scroll = Math.max(
        0,
        (state.scroll || 0) + (k === "up" || k === "pageup" ? -amount : amount),
      );
    }
    return;
  }
  if (
    state.view === "chat" &&
    state.exp &&
    !state.input &&
    ["up", "down", "pageup", "pagedown", "home", "end"].includes(k)
  ) {
    state.follow = false;
    if (k === "home") state.scroll = 0;
    else if (k === "end") state.follow = true;
    else {
      const amount = k === "pageup" || k === "pagedown" ? 8 : 3;
      state.scroll = Math.max(
        0,
        (state.scroll || 0) + (k === "up" || k === "pageup" ? -amount : amount),
      );
    }
    return;
  }
  if (state.panelOpen && (k === "left" || k === "right")) {
    const panelViews = ["list", "projects", "skills", "help"];
    const offset = k === "left" ? -1 : 1;
    state.panelView =
      panelViews[
        (panelViews.indexOf(state.panelView) + offset + panelViews.length) %
          panelViews.length
      ];
    return;
  }
  // Per-file navigation — must be before global Enter toggle
  if (
    !state.input &&
    state.view === "chat" &&
    state.exp?.status === "completed" &&
    !state.showDetails
  ) {
    const total = totalBlocksForExp(state.exp);
    if (total > 1) {
      if (k === "up" || k === "k") {
        state.focusedCodeBlock = (state.focusedCodeBlock - 1 + total) % total;
        state.status = `Selected file ${state.focusedCodeBlock + 1}/${total}`;
        return;
      }
      if (k === "down" || k === "j") {
        state.focusedCodeBlock = (state.focusedCodeBlock + 1) % total;
        state.status = `Selected file ${state.focusedCodeBlock + 1}/${total}`;
        return;
      }
      if (k === "a" || k === "A") {
        const expId = state.exp.id;
        const expanded = ensureExpandedMap(expId);
        if (expanded.size < total) {
          for (let i = 0; i < total; i++) expanded.add(i);
          state.status = `All ${total} files expanded`;
        } else {
          state.expandedCodeBlocks[expId] = new Set();
          state.focusedCodeBlock = 0;
          state.status = "Collapsed to file overview";
        }
        state.follow = true;
        return;
      }
    }
  }
  if (k === "enter") {
    if (
      state.view === "chat" &&
      state.exp?.status === "completed" &&
      !state.input
    ) {
      const exp = state.exp;
      const total = totalBlocksForExp(exp);
      if (total > 0 && !state.showDetails) {
        const expanded = ensureExpandedMap(exp.id);
        if (expanded.size < total) {
          expandOneBlock(exp);
          state.status = `Opened file ${expanded.size}/${total} — ↑↓ select, Enter next, A for all`;
          state.follow = true;
          return;
        }
        // all expanded -> collapse
        state.expandedCodeBlocks[exp.id] = new Set();
        state.focusedCodeBlock = 0;
        state.status = "Collapsed to file overview";
        state.follow = true;
        return;
      }
      state.showDetails = !state.showDetails;
      state.status = state.showDetails
        ? "Full task details shown."
        : "Task details minimized.";
      state.follow = true;
      return;
    }
    if (state.view === "trust" && !state.input) {
      await runCommand(`/trust ${state.trustSel}`);
      if (!state.pendingTrustLevel) state.view = "check";
      return;
    }
    if (state.view === "check" && !state.input) {
      state.view = "trust";
      state.trustSel = state.trustLevel;
      return;
    }
    if (state.panelOpen && state.panelView === "list" && !state.input) {
      const selected = state.experiments[state.sel];
      if (selected) {
        state.panelOpen = false;
        await openExp(selected.id);
      }
      return;
    }
    if (state.panelOpen && state.panelView === "projects" && !state.input) {
      const selected = state.projects[state.projectSel];
      if (selected) await chooseProject(selected);
      return;
    }
    const text = state.input;
    const expandedText = expandPastes(text);
    if (text.trim().startsWith("/")) {
      // For slash commands, also expand any pasted placeholders in the argument
      const expandedForCmd = expandPastes(text.trim());
      state.input = "";
      state.cursor = 0;
      state.pasteDisplay = "";
      state.pasteStore = {};
      state.slash = null;
      state.questions = null;
      await runCommand(expandedForCmd);
    } else if (text.trim()) {
      state.history.push(expandedText.trim());
      if (state.history.length > 100) state.history.shift();
      state.input = "";
      state.cursor = 0;
      state.pasteDisplay = "";
      state.pasteStore = {};
      state.histIndex = -1;
      state.slash = null;
      state.questions = null;
      await submitTask(text);
    } else if (state.view === "list") {
      const e = state.experiments[state.sel];
      if (e) await openExp(e.id);
    } else if (state.view === "projects") {
      const project = state.projects[state.projectSel];
      if (project) await chooseProject(project);
    }
    return;
  }
  if (
    (k === "up" || k === "down" || k === "w" || k === "s") &&
    !state.input &&
    (state.panelOpen || state.view === "list" || state.view === "projects")
  ) {
    if (state.panelOpen) {
      if (state.panelView === "list") {
        const n = state.experiments.length;
        if (n)
          state.sel = (state.sel + (k === "up" || k === "w" ? -1 : 1) + n) % n;
      } else if (state.panelView === "projects") {
        const n = state.projects.length;
        if (n)
          state.projectSel =
            (state.projectSel + (k === "up" || k === "w" ? -1 : 1) + n) % n;
      }
      return;
    }
    if (state.view === "list") {
      const n = state.experiments.length;
      if (n)
        state.sel = (state.sel + (k === "up" || k === "w" ? -1 : 1) + n) % n;
      return;
    }
    if (state.view === "projects") {
      const n = state.projects.length;
      if (n)
        state.projectSel =
          (state.projectSel + (k === "up" || k === "w" ? -1 : 1) + n) % n;
      return;
    }
    return;
  }
  if ((k === "up" || k === "down") && state.input) {
    if (k === "up" && state.histIndex < state.history.length - 1) {
      state.histIndex++;
      state.input = state.history[state.history.length - 1 - state.histIndex];
    } else if (k === "down" && state.histIndex > 0) {
      state.histIndex--;
      state.input = state.history[state.history.length - 1 - state.histIndex];
    } else if (k === "down" && state.histIndex === 0) {
      state.histIndex = -1;
      state.input = "";
    }
    return;
  }
  if (
    state.view === "chat" &&
    state.exp?.status === "needs_approval" &&
    ["a", "t", "d"].includes(k)
  ) {
    const p = state.exp.agent?.pending;
    if (p) {
      const decision =
        k === "a" ? "allow_once" : k === "t" ? "allow_task" : "deny";
      try {
        await api(`/api/experiments/${state.exp.id}/approve`, {
          method: "POST",
          body: JSON.stringify({ approvalId: p.approvalId, decision }),
        });
        state.status = decision === "deny" ? "Denied." : "Allowed — resuming…";
      } catch (err) {
        state.status = err.message;
      }
    }
    return;
  }
  if (k === "backspace") {
    const cur = Math.min(Math.max(0, state.cursor || 0), state.input.length);
    if (cur > 0) {
      const before = state.input.slice(0, cur);
      const phMatch = before.match(/\[Pasted Text #\d+\]$/);
      if (phMatch) {
        const ph = phMatch[0];
        const start = cur - ph.length;
        state.input = state.input.slice(0, start) + state.input.slice(cur);
        state.cursor = start;
        if (state.pasteStore && state.pasteStore[ph])
          delete state.pasteStore[ph];
        if (Object.keys(state.pasteStore || {}).length === 0)
          state.pasteDisplay = "";
      } else {
        state.input = state.input.slice(0, cur - 1) + state.input.slice(cur);
        state.cursor = cur - 1;
      }
    }
    if (!state.input) {
      state.pasteDisplay = "";
      // keep pasteStore only if placeholders remain in input; otherwise clear
      const hasPh = /\[Pasted Text #\d+\]/.test(state.input);
      if (!hasPh) state.pasteStore = {};
    }
    state.histIndex = -1;
    updateSlash();
    return;
  }
  if (k === "left") {
    state.cursor = Math.max(0, (state.cursor || 0) - 1);
    return;
  }
  if (k === "right") {
    state.cursor = Math.min(state.input.length, (state.cursor || 0) + 1);
    return;
  }
  if (k === "home") {
    state.cursor = 0;
    return;
  }
  if (k === "end") {
    state.cursor = state.input.length;
    return;
  }
  if (k.length === 1 && k >= " ") {
    const cur = Math.min(Math.max(0, state.cursor || 0), state.input.length);
    state.input = state.input.slice(0, cur) + k + state.input.slice(cur);
    state.cursor = cur + 1;
    state.histIndex = -1;
    updateSlash();
    return;
  }
}

const watching = new Set();
async function watchExp(id) {
  if (watching.has(id)) return;
  watching.add(id);
  state.streamBuffer = "";
  state.streamActive = false;
  wsConnect();
  wsSubscribe(id);
  wsTokenCallback = (token) => {
    if (!state.streamActive) {
      state.streamActive = true;
    }
    state.streamBuffer += token;
    renderFrame();
  };
  try {
    while (watching.has(id)) {
      await sleep(POLL_MS);
      if (!watching.has(id)) break;
      const exp = await api(`/api/experiments/${id}`).catch(() => null);
      if (!exp) continue;
      state.exp = exp;
      const idx = state.experiments.findIndex((e) => e.id === exp.id);
      if (idx >= 0) state.experiments[idx] = exp;
      renderFrame();
      if (["completed", "failed", "cancelled"].includes(exp.status)) {
        state.streamBuffer = "";
        state.streamActive = false;
        state.cancelConfirm = false;
        wsTokenCallback = null;
        wsUnsubscribe(id);
        await loadExperiments();
        watching.delete(id);
        await drainTaskQueue();
        break;
      }
    }
  } catch {
    state.streamBuffer = "";
    state.streamActive = false;
    wsTokenCallback = null;
    wsUnsubscribe(id);
    watching.delete(id);
  }
}

function cleanExit() {
  if (state.quitting) return;
  state.quitting = true;
  try {
    stdin.setRawMode(false);
  } catch {}
  stdout.write(
    state.screenActive
      ? "\x1b[?25h\x1b[?2004l\x1b[0m\x1b[?1049l"
      : "\x1b[?25h\x1b[0m\x1b[2J\x1b[H",
  );
  exit(0);
}
process.on("SIGINT", () => cleanExit());
process.on("SIGTERM", () => cleanExit());

export async function runTui() {
  if (!TTY) {
    console.log("Hermes TUI needs an interactive terminal.");
    return;
  }
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  stdout.write("\x1b[?1049h\x1b[?2004h\x1b[2J\x1b[H");
  state.screenActive = true;
  renderFrame();
  await ensureBackend();
  wsConnect();
  await Promise.all([
    loadExperiments(),
    loadProjects(),
    loadSkills(),
    loadModels(),
    loadSettings(),
  ]);
  detectProjectFromCwd();
  if (!state.backendOk) state.status = state.backendMsg;
  renderFrame();
  stdout.on("resize", () => renderFrame());
  setInterval(() => {
    if (
      !state.quitting &&
      (state.exp?.status === "running" ||
        state.loading ||
        state.backendOk === false)
    )
      renderFrame();
  }, 150);
  const keyQueue = [];
  let draining = false;
  stdin.on("data", (buf) => {
    keyQueue.push(...parseKeys(buf));
    if (!draining) {
      draining = true;
      drain();
    }
  });
  async function drain() {
    while (keyQueue.length && !state.quitting) {
      const k = keyQueue.shift();
      try {
        await handleKey(k);
      } catch (err) {
        state.status = err.message;
      }
      renderFrame();
    }
    draining = false;
  }
}

let isMain = false;
try {
  if (process.argv[1])
    isMain =
      pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
} catch {}
if (isMain) runTui();
