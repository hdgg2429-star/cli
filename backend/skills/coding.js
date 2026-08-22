import { BaseSkill } from "./base.js";
import { toolRegistry, executeTool, verifyFileState } from "../tools/index.js";

export class CodingSkill extends BaseSkill {
  static name = "coding";
  static description = "Write, modify, refactor, and generate code";
  static triggers = [
    /(?:write|create|implement|add|build|generate|make)\s+(?:a\s+)?(?:new\s+)?(?:function|class|component|file|module|service|api|endpoint|route|script|test|utility|helper|hook|middleware)/i,
    /(?:refactor|rewrite|restructure|reorganize|clean ?up|improve)\s+(?:the\s+)?(?:code|function|class|file|module|component)/i,
    /(?:modify|edit|update|change)\s+(?:the\s+)?(?:code|function|class|file)/i,
    /(?:write|create|add)\s+(?:a\s+)?(?:new\s+)?(?:test|spec|unit test|integration test)/i,
    /can you (?:write|create|implement|add|build|make)/i,
    /how (?:do|can) (?:I|we) (?:implement|create|build|write)/i,
    /code (?:this|that|it|the following)/i,
    /(?:gumawa|gawa|pagawa|buo|likha)\s+(?:ka\s+)?(?:ng\s+)?(?:panibagong\s+)?(?:landing|page|site|website|ui|design|component|file)/i,
    /(?:landing\s*page|3d|immersive|glass|aesthetic|ui\s*design)/i,
    /(?:create|build|make|generate)\s+(?:a\s+)?(?:new\s+)?(?:landing|page|website|ui|3d)/i,
  ];
  static tools = ["read_file", "search_files", "scan_project", "modify_file", "execute_command"];
  static riskLevel = "medium";
  static priority = 70;

  static score(task, context = {}) {
    const t = String(task || "").toLowerCase();

    const triggered = this.triggers.some((p) => p.test(t));
    // Boost for Tagalog + landing/3d keywords even if generic phrasing
    const tagalogLanding = /(gumawa|gawa|pagawa|panibagong|mas maganda|landing|3d|immersive)/i.test(t);
    if (!triggered && !tagalogLanding) return 0;
    if (!triggered && tagalogLanding) {
      // Give base score for Tagalog landing requests
      let score = 65;
      if (context.project) score += 15;
      if (/(landing|3d|immersive|glass|ui)/i.test(t)) score += 10;
      return Math.min(100, score);
    }

    let score = 70;

                                           
    if (context.project) score += 15;

                                                 
    if (/\.(js|ts|jsx|tsx|py|html|css|json)/i.test(t)) score += 10;
    if (/(landing|3d|immersive|glass|aesthetic)/i.test(t)) score += 10;

                                              
    if (context.memoryText) score += 5;

    return Math.min(100, score);
  }

  async execute(task, context) {
    const { callAI, project, memoryText, trustLevel, signal } = context;

    // If no project attached, don't hallucinate - tell user to connect
    if (!project) {
      const system = `You are Hermes, an AI developer assistant. The user wants coding work but no project is attached. Respond briefly: explain you need a project connected via /connect <folder> or Projects view, then provide the code as a suggestion they can apply manually. Never claim you created files.`;
      const result = await callAI([
        { role: "system", content: system },
        { role: "user", content: task },
      ]);
      const answer = result.content || "";
      const { steps, findings } = this.parseSteps(answer);
      return { answer, steps, findings, skill: "coding", toolRuns: [] };
    }

    const system = `You are Hermes, an AI developer assistant running the CODING skill. You MUST use tools to do real work — never hallucinate.

CRITICAL RULES - NO FAKE COMPLETION:
- NEVER say "Ginagawa ko na", "Done", or "Created files" unless you have actually called tools and got success
- To inspect files, use read_file / scan_project / search_files
- To create new files/folders, use execute_command (e.g. mkdir -p, echo, or node to write files)
- To edit existing files, use modify_file with exact from/to
- One tool call per turn, then wait for result
- Always verify: after creating files, read them back or run a check

Respond EXACTLY in this structure after tools are done:

# <short title of the coding task>

## Steps
- <what you actually did, verified>

## Code
<actual code blocks with file paths>

## Findings
- INFO: <notes>
- SUGGESTION: <ideas>

## Recommendation
<what to do next>

${memoryText ? `Memory (from past sessions — use this, don't repeat questions whose answers are here):\n${memoryText}\n` : ""}
Trust level: ${trustLevel || 1}. You have tools: ${this.constructor.tools.join(", ")}. Use them.

Project: ${project.name} (${project.path})
`;

    const tools = toolRegistry.toApiTools().filter(t => this.constructor.tools.includes(t.function.name) || ["read_file","scan_project","search_files","execute_command","modify_file"].includes(t.function.name));

    let messages = [
      { role: "system", content: system },
      { role: "user", content: task },
    ];

    let lastAnswer = "";
    const toolRuns = [];
    for (let loop = 0; loop < 6; loop++) {
      const result = await callAI(messages, { toolCalling: true, tools, signal });
      lastAnswer = result.content || "";
      const calls = result.toolCalls || [];
      if (!calls.length) break;
      // Execute first tool call only per spec (one at a time)
      const call = calls[0];
      try {
        const toolResult = await executeTool(call.name, call.args, { project, ctx: { callAI, project, signal } });
        const run = {
          tool: call.name,
          ok: true,
          args: this.summarizeArgs(call.args),
          result: typeof toolResult === "object" ? { ...toolResult, content: undefined } : { value: String(toolResult).slice(0, 200) },
        };
        // Outcome verification: confirm the effect actually happened.
        if (call.name === "modify_file") {
          const v = await verifyFileState(project, call.args?.path, {
            contains: String(call.args?.to ?? ""),
            notContains: String(call.args?.from ?? ""),
          });
          if (v.ok) run.outcome = "confirmed";
          else {
            run.outcome = "unverified";
            run.outcomeReason = v.reason;
          }
        }
        if (call.name === "execute_command" && Number.isFinite(toolResult?.exitCode)) {
          run.exitCode = toolResult.exitCode;
        }
        toolRuns.push(run);
        messages.push({
          role: "assistant",
          content: lastAnswer,
          tool_calls: [{ id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }],
        });
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(toolResult) });
      } catch (err) {
        toolRuns.push({ tool: call.name, ok: false, args: this.summarizeArgs(call.args), error: err.message });
        messages.push({
          role: "assistant",
          content: lastAnswer,
          tool_calls: [{ id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }],
        });
        messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: err.message }) });
      }
      if (loop === 5) break;
    }

    const answer = lastAnswer || "Task completed. Check the project files.";
    const { steps, findings } = this.parseSteps(answer);

    return {
      answer,
      steps,
      findings,
      skill: "coding",
      toolRuns,
    };
  }

  summarizeArgs(args) {
    if (!args || typeof args !== "object") return {};
    const keep = ["path", "query", "command", "operation"];
    const out = {};
    for (const k of keep) {
      if (args[k] !== undefined) out[k] = String(args[k]).slice(0, 120);
    }
    return out;
  }

  parseSteps(markdown) {
    const lines = markdown.split("\n");
    const steps = [];
    const findings = [];
    let inFindings = false;
    for (const line of lines) {
      if (line.startsWith("# ") || line.trim() === "") continue;
      if (line.startsWith("## ")) {
        inFindings = line.toLowerCase().includes("finding") || line.toLowerCase().includes("result");
        continue;
      }
      if (inFindings) {
        findings.push(line.replace(/^[-*•]\s*/, "").trim());
      } else if (line.startsWith("- ") || line.startsWith("* ")) {
        steps.push(line.replace(/^[-*•]\s*/, "").trim());
      }
    }
    return { steps: steps.filter(Boolean), findings: findings.filter(Boolean) };
  }
}

