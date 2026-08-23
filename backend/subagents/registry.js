// SubagentRegistry — role definitions, not running agents. Each entry
// declares what the role may do (tools, permission level), what evidence
// proves it done (verification strategy / verify hook), and how to behave
// (system prompt).

export class SubagentRegistry {
  constructor() {
    this.agents = new Map();
  }

  register(definition) {
    const { name } = definition || {};
    if (!name || typeof name !== "string") {
      throw new Error("Subagent definition requires a name");
    }
    if (this.agents.has(name)) {
      throw new Error(`Subagent already registered: ${name}`);
    }
    if (typeof definition.systemPrompt !== "function") {
      throw new Error(`Subagent ${name} requires a systemPrompt(context) function`);
    }
    if (!Array.isArray(definition.allowedTools) || !definition.allowedTools.length) {
      throw new Error(`Subagent ${name} requires a non-empty allowedTools array`);
    }
    if (
      definition.canExecute !== undefined &&
      typeof definition.canExecute !== "function"
    ) {
      throw new Error(`Subagent ${name} canExecute must be a function`);
    }
    if (
      definition.verify !== undefined &&
      typeof definition.verify !== "function"
    ) {
      throw new Error(`Subagent ${name} verify must be a function`);
    }
    this.agents.set(name, {
      category: "general",
      permissionLevel: 0,
      defaultTimeBudgetMs: 120000,
      defaultIterationLimit: 6,
      verificationStrategy: null,
      ...definition,
    });
    return this;
  }

  get(name) {
    return this.agents.get(String(name || "").toLowerCase().trim()) || null;
  }

  has(name) {
    return this.agents.has(String(name || "").toLowerCase().trim());
  }

  names() {
    return [...this.agents.keys()];
  }

  /** Metadata only — prompts and hooks stay internal. */
  list() {
    return [...this.agents.values()].map(({ systemPrompt, canExecute, verify, ...meta }) => meta);
  }
}
