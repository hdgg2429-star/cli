                                                       
  
                                                   
                                          
                                                                     
                                                               
                                                 
                                         
                                           
  
         
                                                                                       
                        
                                                                              

import { initSkills, routeTask, listSkills as getSkillList } from "./skills/index.js";
import { registerBuiltinTools, toolRegistry } from "./tools/index.js";
import { initSubagents, subagentManager, subagentRegistry } from "./subagents/index.js";
import { Brain } from "./brain.js";
import { AgentLoop } from "./agent.js";
import { ContextManager } from "./contextManager.js";
import { retrieveMemory, recordTaskResult } from "./memoryStore.js";

let initialized = false;

   
                                    
                                    
   
export async function initHermes() {
  if (initialized) return;

                       
  registerBuiltinTools();

                         
  initSkills();

                        
  initSubagents();

  initialized = true;
  console.log("[hermes] All systems initialized");
}

   
                                            
  
                                                     
                                                                                                                      
                                                                    
   
export async function processTask(task, context = {}) {
  if (!initialized) await initHermes();

  const {
    project = null,
    memoryText: callerMemoryText = undefined,
    trustLevel = 1,
    callAI,
    brainstormConfig = null,
    imageDataUrl = null,
    useAgentLoop, // true = force agent loop, false = force direct Brain, undefined = auto
    maxIterations,
    timeBudgetMs,
    sessionId = "default",
  } = context;

  if (!callAI) throw new Error("callAI function is required");

  // Phase 2 — Memory retrieval. When the caller has not supplied memory
  // text, pull relevant project memory (.hermes/memory) instead of nothing.
  let memoryText = callerMemoryText;
  if (memoryText === undefined && project?.path) {
    try {
      memoryText = await retrieveMemory({ projectPath: project.path, task, sessionId });
    } catch {
      memoryText = null;
    }
  }

  const fullContext = {
    project,
    memoryText: memoryText ?? null,
    trustLevel,
    callAI,
    brainstormConfig,
    imageDataUrl,
  };

  // AUTO mode: tasks the router maps to a tool-using skill go through the
  // AgentLoop (plan → execute → verify). Simple queries and chat stay on the
  // direct Brain path so they don't pay iteration overhead.
  const wantsLoop =
    typeof useAgentLoop === "boolean"
      ? useAgentLoop
      : needsTools(task, { project, memoryText, trustLevel });

  if (wantsLoop) {
    const contextManager = new ContextManager({});
    const agent = new AgentLoop({ ...fullContext, contextManager });
    const result = await agent.run(task, {
      maxIterations,
      timeBudgetMs,
      onProgress: (progress) => {},
    });
    await persistMemory(project, task, result, sessionId);
    return result;
  }

  const brain = new Brain(fullContext);
  const plan = await brain.plan(task);
  const result = await brain.execute(plan, task);
  await persistMemory(project, task, { ...result, plan }, sessionId);

  return {
    ...result,
    plan,
  };
}

/**
 * Phase 2 — write the outcome of a run into project-local memory
 * (.hermes/memory). Best-effort: failures are swallowed by design.
 */
async function persistMemory(project, task, result, sessionId) {
  if (!project?.path) return;
  try {
    await recordTaskResult({ projectPath: project.path, task, result, sessionId });
  } catch {}
}

function needsTools(task, routeContext) {
  try {
    const routed = routeTask(task, routeContext);
    return !!(routed?.skill && (routed.skill.tools || []).length > 0);
  } catch {
    return false;
  }
}

   
                                                      
   
export function getSkills() {
  return getSkillList();
}

   
                                                     
   
export function getTools() {
  return toolRegistry.list();
}

   
                                                        
   
export function previewRoute(task, context = {}) {
  return routeTask(task, context);
}

   
                                       
   
export function getHermesStatus() {
  return {
    initialized,
    skills: getSkillList(),
    tools: toolRegistry.list().map(({ execute, ...meta }) => meta),
    version: "1.0.0",
  };
}

                           
export { Brain } from "./brain.js";
export { AgentLoop } from "./agent.js";
export { ContextManager } from "./contextManager.js";
export {
  ProjectMemory,
  retrieveMemory,
  recordTaskResult,
} from "./memoryStore.js";
export {
  toolRegistry,
  executeTool,
  assessRisk,
  gatedToolDecision,
  checkToolPermission,
  TRUST_LEVELS,
  normalizeTrustLevel,
} from "./tools/index.js";
export { skillRegistry, routeTask, listSkills } from "./skills/index.js";
export { subagentManager, subagentRegistry, initSubagents } from "./subagents/index.js";
