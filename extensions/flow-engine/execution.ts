import type { AgentConfig, AgentResult, ContextKeyDecl, ParsedResult, StepResultValue, TemplateContext, ToolCallRecord } from "./types.js";
import { classifyAgentOutcome } from "./failure.js";
import { createFinishLatch, describeBadFinish } from "./finish-latch.js";
import type { ExtensionAPI, ExtensionFactory, ExtensionUIContext, ModelRuntime, ResourceLoader } from "@earendil-works/pi-coding-agent";
import {
  createAgentSession,
  SessionManager,
  formatSkillsForPrompt,
  createReadTool,
  createBashTool,
  createEditTool,
  createWriteTool,
  createGrepTool,
  createFindTool,
  createLsTool,
  createExtensionRuntime,
  createEventBus,
  generateUnifiedPatch,
} from "@earendil-works/pi-coding-agent";
import type { ModelRegistry, Skill } from "@earendil-works/pi-coding-agent";
import { resolveAgentModel, type ParentModelSnapshot } from "./model-roles.js";
import { parseResult } from "./result-parser.js";
import type { GuardOptions } from "./guard.js";
import { createGuardExtension } from "./guard.js";
import { ASK_PROMPT_CAN, ASK_PROMPT_CANNOT } from "./tools/ask-parent.js";
import { existsSync, readFileSync } from "node:fs";
import { resolve as pathResolve, join as pathJoin, dirname } from "node:path";

/**
 * Decide how a spawned agent's session should be created.
 * Pure — no SDK calls — so the fork/in-memory decision is unit-testable.
 *
 * - fork_session off            → in-memory (default behavior)
 * - fork_session on + main file → fork the operator's persisted session
 * - fork_session on + no file   → in-memory fallback (main session not persisted)
 */
export function planAgentSession(
  forkSession: boolean | undefined,
  mainSessionFile: string | undefined,
): { mode: "fork"; file: string } | { mode: "in-memory"; reason?: string } {
  if (!forkSession) return { mode: "in-memory" };
  if (mainSessionFile) return { mode: "fork", file: mainSessionFile };
  return { mode: "in-memory", reason: "main session not persisted to disk" };
}

/**
 * Read declared context files relative to `cwd`, returning preamble sections
 * for found files and the paths that were missing or unreadable. Pure I/O —
 * no prompt assembly — so injection is unit-testable.
 */
export function loadContextFiles(
  cwd: string,
  files: string[] | undefined,
): { sections: string[]; missing: string[]; unreadable: string[] } {
  const sections: string[] = [];
  const missing: string[] = [];
  const unreadable: string[] = [];
  for (const file of files ?? []) {
    const absPath = pathResolve(cwd, file);
    if (!existsSync(absPath)) {
      missing.push(file);
      continue;
    }
    try {
      sections.push(`## Context: ${file}\n\n${readFileSync(absPath, "utf-8")}`);
    } catch {
      unreadable.push(file);
    }
  }
  return { sections, missing, unreadable };
}

// Template variable expansion
export function expandTemplateVariables(template: string, ctx: TemplateContext): string {
  return expandItemVariables(template, ctx)
    // Primary syntax: ${{...}}
    .replace(/\$\{\{task\}\}/g, () => ctx.task)
    .replace(/\$\{\{input\.([\w-]+)\}\}/g, (_, name) => ctx.inputs[name] ?? "")
    .replace(/\$\{\{flow\.input\.([\w-]+)\}\}/g, (_, name) => serializeForText(ctx.flowInput?.[name]))
    .replace(/\$\{\{context\.([\w]+)\}\}/g, (_, key) => serializeForText(ctx.context?.[key]))
    .replace(/\$\{\{result\.([\w-]+)\.status\}\}/g, (_, id) => ctx.results[id]?.status ?? "")
    .replace(/\$\{\{result\.([\w-]+)\.summary\}\}/g, (_, id) => ctx.results[id]?.summary ?? "")
    // The agent's reply text; a declared output of the same name wins.
    .replace(/\$\{\{result\.([\w-]+)\.fullOutput\}\}/g, (_, id) => {
      const r = ctx.results[id];
      return r?.outputs?.fullOutput !== undefined ? serializeForText(r.outputs.fullOutput) : r?.fullOutput ?? "";
    })
    // Catch-all for typed outputs: ${{result.STEP.anyField}} resolves against the
    // typed `outputs` map and is serialized at this text boundary (compact JSON
    // for non-strings). Standard fields above are matched first.
    .replace(/\$\{\{result\.([\w-]+)\.([\w]+)\}\}/g, (_, id, field) => serializeForText(resultField(ctx.results[id], field)))
    .replace(/\$\{\{result\.([\w-]+)\}\}/g, (_, id) => ctx.results[id]?.fullOutput ?? "")
    // 1-based: an uninitialized counter (e.g. the first loop-body pass, before
    // the decision step has run) resolves to 1 so body and decision agree.
    .replace(/\$\{\{loop\.([\w-]+)\.iteration\}\}/g, (_, id) => String(ctx.loopCounters?.[id] ?? 1))
    .replace(/\$\{\{loop\.([\w-]+)\.max\}\}/g, (_, id) => String(ctx.loopMaxIterations?.[id] ?? 0));
}

/**
 * Serialize a value for insertion at a TEXT boundary (agent prompt / template).
 * Strings pass through; primitives via String(); objects/arrays via compact
 * JSON. null/undefined -> empty string. (change: flow-typed-io-and-run-state)
 */
/**
 * Coerce a declared agent output to its declared type. The finish schema has
 * already validated the (string) form; a non-string value (model emitted a
 * typed tool arg) passes through. (change: flow-typed-io-and-run-state)
 */
export function coerceDeclaredOutput(raw: unknown, type?: string): unknown {
  if (typeof raw !== "string") return raw;
  if (type === "number") { const n = Number(raw); return Number.isNaN(n) ? raw : n; }
  if (type === "boolean") return raw === "true" ? true : raw === "false" ? false : raw;
  return raw;
}

export function serializeForText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  try { return JSON.stringify(v); } catch { return String(v); }
}

/**
 * A typed result field: a fan-out target's `items` (change:
 * multi-route-decisions), else the declared output of that name.
 */
function resultField(r: StepResultValue | undefined, field: string): unknown {
  if (!r) return undefined;
  if (field === "items" && r.items !== undefined) return r.items;
  return r.outputs?.[field];
}

/**
 * Fan-out instance variables: `${{item}}` (strings raw, others compact JSON),
 * `${{item.<field>}}` (one level, "" when absent) and `${{item_index}}`.
 * Outside an instance they are left untouched.
 */
function expandItemVariables(template: string, ctx: TemplateContext): string {
  const it = ctx.item;
  if (!it) return template;
  return template
    .replace(/\$\{\{item_index\}\}/g, () => String(it.index))
    .replace(/\$\{\{item\.([\w-]+)\}\}/g, (_, field) => {
      const v = it.value;
      return v && typeof v === "object" && !Array.isArray(v) ? serializeForText((v as Record<string, unknown>)[field]) : "";
    })
    .replace(/\$\{\{item\}\}/g, () => serializeForText(it.value));
}

const WHOLE_RESULT_FIELD = /^\$\{\{result\.([\w-]+)\.([\w]+)\}\}$/;
const WHOLE_RESULT_BARE = /^\$\{\{result\.([\w-]+)\}\}$/;
const WHOLE_FLOW_INPUT = /^\$\{\{flow\.input\.([\w-]+)\}\}$/;
const WHOLE_CONTEXT = /^\$\{\{context\.([\w]+)\}\}$/;

/**
 * Resolve a code-node input value (Option A / typed delivery). When the input
 * is EXACTLY a single result reference, return the TYPED value unchanged; a
 * standard string field returns its string; a reference embedded in other text
 * returns the interpolated string. (change: flow-typed-io-and-run-state)
 */
export function resolveCodeInput(template: string, ctx: TemplateContext): unknown {
  const m = template.match(WHOLE_RESULT_FIELD);
  if (m) {
    const r = ctx.results[m[1]];
    if (!r) return "";
    switch (m[2]) {
      case "status": return r.status;
      case "summary": return r.summary;
      // A declared output of the same name wins (as in text expansion).
      case "fullOutput": return r.outputs?.fullOutput !== undefined ? r.outputs.fullOutput : r.fullOutput;
      default: { const v = resultField(r, m[2]); return v === undefined ? "" : v; }
    }
  }
  const b = template.match(WHOLE_RESULT_BARE);
  if (b) return ctx.results[b[1]]?.fullOutput ?? "";
  const fi = template.match(WHOLE_FLOW_INPUT);
  if (fi) return ctx.flowInput?.[fi[1]] ?? "";
  const cx = template.match(WHOLE_CONTEXT);
  if (cx) return ctx.context?.[cx[1]] ?? "";
  return expandTemplateVariables(template, ctx);
}

// Tool factory map: agent tool name -> SDK tool factory
const TOOL_FACTORIES: Record<string, (cwd: string) => any> = {
  read: createReadTool,
  bash: createBashTool,
  edit: createEditTool,
  write: createWriteTool,
  grep: createGrepTool,
  find: createFindTool,
  ls: createLsTool,
};

export interface SpawnOptions {
  agent: AgentConfig;
  task: string;
  templateContext: TemplateContext;
  /**
   * Resolved skill bundles for this agent (from `agent.skills`). Advertised in
   * the system prompt via pi's `formatSkillsForPrompt` (name + description +
   * location) so the agent loads SKILL.md and its topic files on demand with
   * `read` — mirroring pi's own progressive-disclosure skill mechanism.
   */
  skills?: Skill[];
  preambleSections?: string[];
  /** Extension API handle — used by `resolveModel` to emit `model:resolve`. */
  pi: ExtensionAPI;
  cwd: string;
  /** Session model registry (`ctx.modelRegistry`) — the model-resolution
   *  fallback and Model-object lookup. */
  modelRegistry?: ModelRegistry;
  /** Parent session's providers/keys runtime, shared so runtime-registered
   *  providers work. Never carries the model. When omitted the SDK builds its
   *  default disk-backed runtime. */
  modelRuntime?: ModelRuntime;
  /** Operator's live SessionManager. When the agent declares `fork_session`,
   *  its persisted file is forked via SessionManager.forkFrom for context inheritance. */
  mainSessionManager?: SessionManager;
  extraAgentExtensions?: ExtensionFactory[];
  extraCustomTools?: any[];  // ToolDefinition[] — extension tools to include in the session
  /** Engine-injected `ask_parent` (parent-attached worker agents): replaces any
   *  same-named custom tool and is never guard-blocked. See change: add-flow-parent-mailbox. */
  askParentTool?: any;
  /** Agent / agent-decision steps: append the `## Asking the parent` section
   *  stating whether the agent can ask. See change: flow-context-and-parent-asks. */
  askStatus?: "can" | "cannot";
  /** Run-context keys this step may write via finish({ context }). */
  contextKeys?: ContextKeyDecl[];
  onToolCall?: (toolName: string, input: any) => void;
  onToolResult?: (toolName: string, output: any, isError: boolean) => void;
  onAssistantText?: (text: string) => void;
  onThinkingText?: (text: string) => void;
  onExtensionUIRequest?: (request: any, respond: (response: any) => void) => void;
  decisionBranches?: string[];
  /** Multi decision: finish takes `branches` (change: multi-route-decisions). */
  decisionMulti?: boolean;
  signal?: AbortSignal;
  /** Pre-resolved model ID — when provided, skips model resolution. */
  resolvedModelId?: string;
  /** Pre-resolved Model object — used directly (no registry re-lookup by id). */
  resolvedModel?: any;
  /** Session model snapshot (flow start) for the fallback chain. */
  parentModel?: ParentModelSnapshot;
  /** `flows.modelFallback` (default "session"). */
  modelFallback?: "session" | "error";
  /** Thinking level from the same pre-resolution (frontmatter > ref level). */
  resolvedThinking?: string;
}

/**
 * Build an Extension object from a factory function.
 *
 * Replaces loadExtensionFromFactory which is not exported from the top-level
 * pi-coding-agent package (blocked by exports map). Creates a minimal
 * ExtensionAPI that records handlers and tools into an Extension-shaped
 * object, which the ExtensionRunner will later bind with real actions.
 */
async function buildExtensionFromFactory(factory: ExtensionFactory, runtime: any): Promise<any> {
  const handlers = new Map<string, any[]>();
  const tools = new Map<string, any>();

  // Minimal ExtensionAPI — only needs to record registrations.
  // Action methods (sendMessage, sendUserMessage, etc.) delegate to runtime
  // which gets wired by ExtensionRunner._bindExtensionCore at build time.
  const api: any = {
    on: (event: string, handler: any) => {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event)!.push(handler);
    },
    registerTool: (tool: any) => {
      tools.set(tool.name, { definition: tool, extensionPath: "<guard>" });
    },
    registerCommand: () => {},
    registerShortcut: () => {},
    registerFlag: () => {},
    getFlag: () => undefined,
    registerMessageRenderer: () => {},
    registerProvider: (...args: any[]) => runtime.registerProvider?.(...args),
    unregisterProvider: (...args: any[]) => runtime.unregisterProvider?.(...args),
    // Action methods — delegate to runtime (stubs replaced at bind time)
    sendMessage: (...args: any[]) => runtime.sendMessage(...args),
    sendUserMessage: (...args: any[]) => runtime.sendUserMessage(...args),
    appendEntry: (...args: any[]) => runtime.appendEntry(...args),
    setSessionName: (...args: any[]) => runtime.setSessionName(...args),
    getSessionName: () => runtime.getSessionName(),
    setLabel: (...args: any[]) => runtime.setLabel(...args),
    exec: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
    getActiveTools: () => runtime.getActiveTools(),
    getAllTools: () => runtime.getAllTools(),
    setActiveTools: (...args: any[]) => runtime.setActiveTools(...args),
    getCommands: () => runtime.getCommands(),
    setModel: async () => false,
    getThinkingLevel: () => runtime.getThinkingLevel(),
    setThinkingLevel: (...args: any[]) => runtime.setThinkingLevel(...args),
    events: createEventBus(),
  };

  // Run the factory — it calls api.on() and api.registerTool().
  // MUST await: see the doc comment above. Async factories (e.g. ones that
  // dynamic-import a module before registering hooks) will otherwise return a pending Promise and leave
  // `handlers` empty.
  await factory(api);

  // Return Extension-shaped object
  return {
    path: "<guard>",
    resolvedPath: "<guard>",
    handlers,
    tools,
    messageRenderers: new Map(),
    commands: new Map(),
    flags: new Map(),
    shortcuts: new Map(),
  };
}

export async function spawnAgent(options: SpawnOptions): Promise<AgentResult> {
  const { agent, task, templateContext, pi, cwd } = options;
  const startTime = Date.now();
  const toolCalls: ToolCallRecord[] = [];
  // File changes through edit / write (change: flow-context-and-parent-asks):
  // snapshot the file at tool start, record the unified patch at a successful end.
  const changeSnapshots = new Map<string, { path: string; abs: string; before: string | null }>();
  const changes: Array<{ path: string; patch: string }> = [];

  // Check if already aborted before creating session
  if (options.signal?.aborted) {
    const duration = Date.now() - startTime;
    return {
      success: false,
      output: "Aborted by user",
      stderr: "",
      exitCode: null,
      result: { status: "error" as const, summary: "Aborted by user", files: [], artifacts: "" },
      toolCalls,
      duration,
      tokens: { input: 0, output: 0 },
    };
  }

  // Resolve model (skip if pre-resolved)
  let modelId: string;
  let thinking: string | undefined;
  let preModel: any = options.resolvedModel;
  if (options.resolvedModelId) {
    modelId = options.resolvedModelId;
    thinking = options.resolvedThinking ?? agent.thinking;
  } else {
    try {
      const r = resolveAgentModel(pi, agent, {
        registry: options.modelRegistry,
        parentModel: options.parentModel,
        modelFallback: options.modelFallback,
      });
      modelId = r.modelId;
      thinking = r.thinking;
      preModel = r.model;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        output: `Failed to resolve model: ${msg}`,
        stderr: msg,
        exitCode: null,
        result: { status: "error" as const, summary: `Failed to resolve model: ${msg}`, files: [], artifacts: "" },
        toolCalls,
        duration: Date.now() - startTime,
        tokens: { input: 0, output: 0 },
      };
    }
  }

  // Build system prompt: expand template variables in agent body
  let systemPrompt = expandTemplateVariables(agent.systemPrompt, templateContext);

  // Advertise skills the pi way: name + description + location only, so the
  // agent reads SKILL.md (and its topic files) on demand with `read`. This
  // reuses pi's own formatter, keeping identical semantics to the main session.
  if (options.skills?.length) {
    const skillBlock = formatSkillsForPrompt(options.skills);
    if (skillBlock) systemPrompt = `${skillBlock}\n\n${systemPrompt}`;
  }

  // Inject context file contents
  if (options.preambleSections?.length) {
    const preamble = options.preambleSections.join("\n\n---\n\n");
    systemPrompt = `## Context\n\n${preamble}\n\n` + systemPrompt;
  }

  if (options.askStatus) {
    systemPrompt += `\n\n## Asking the parent\n\n${options.askStatus === "can" ? ASK_PROMPT_CAN : ASK_PROMPT_CANNOT}`;
  }


  // Resolve Model object from modelId
  // modelId may be "provider/model-id" or just "model-id"
  let model: any = preModel;
  try {
    if (!model && options.modelRegistry) {
      const parts = modelId.split("/");
      if (parts.length >= 2) {
        // Explicit provider/model format
        model = options.modelRegistry.find(parts[0], parts.slice(1).join("/"));
      }
      if (!model) {
        // Search all models in registry by model ID
        const allModels = options.modelRegistry.getAll?.() ?? [];
        model = allModels.find((m: any) => m.id === modelId);
      }
    }
    // Note: pi-ai's standalone `getModel` catalog helper was removed in 0.80;
    // resolution relies solely on the injected modelRegistry (per the
    // flow-model-resolution spec). No tertiary pi-ai catalog fallback.
  } catch {
    // Model resolution failed — will be caught below
  }

  if (!model) {
    const duration = Date.now() - startTime;
    return {
      success: false,
      output: `Failed to resolve model: ${modelId}`,
      stderr: `Model "${modelId}" not found in registry`,
      exitCode: null,
      result: { status: "error" as const, summary: `Failed to resolve model: ${modelId}`, files: [], artifacts: "" },
      toolCalls,
      duration,
      tokens: { input: 0, output: 0 },
    };
  }

  // Tool names stay plain pi names on every provider API. pi-flows does no
  // provider-specific prompt or wire handling; a host that needs it (e.g. the
  // dashboard's system-prompt section rewrite) registers an agent extension
  // via flow:register-agent-extension.

  // Built-in pi tools (read/write/grep/find/bash/edit/ls) the agent declares.
  // pi-coding-agent's createAgentSession({ tools }) accepts a STRING ARRAY of
  // tool NAMES that select subsets of its built-in tool registry. Passing tool
  // definition objects (the previous behaviour) silently failed: the SDK's
  // `allowedToolNames` set was filled with `[object Object]` entries that
  // never match real tool names, so EVERY tool got filtered out and the
  // outbound payload contained no `tools` array. A spawned subagent then
  // saw "Available tools: (none)" and refused to call any tool.
  //
  // pi's SDK looks tools up by their canonical lowercase name ("read",
  // "bash", "grep", "find", "ls", "edit", "write"). Outbound canonical
  // capitalization for anthropic-messages sessions happens later in pi-ai —
  // for built-in AND custom tools — we MUST pass
  // the lowercase pi-internal names here.
  // An agent that declares `skills:` reads the advertised SKILL.md / topic
  // files with the standard `read` tool (pi's own skill mechanism), so ensure
  // `read` is available even if the agent did not list it.
  const hasSkills = !!options.skills?.length;
  const effectiveTools = hasSkills && !agent.tools.includes("read")
    ? [...agent.tools, "read"]
    : agent.tools;

  const builtinToolNames = effectiveTools.filter(t => TOOL_FACTORIES[t]);

  // Custom tools (flow_agents, flow_write, …) are passed as full
  // ToolDefinition objects via `customTools`, under their plain names. The SDK
  // adds them to its tool registry.
  const customTools = options.askParentTool
    ? [...(options.extraCustomTools ?? []).filter((t: any) => t?.name !== options.askParentTool.name), options.askParentTool]
    : (options.extraCustomTools ?? []);

  // When the agent sandboxes reads (`access.read`), widen it to include the
  // resolved skill directories so `read` can reach the advertised SKILL.md and
  // its topic files. Agents without `access` rules are unrestricted already.
  let accessRules = agent.access;
  if (accessRules?.read && options.skills?.length) {
    const skillGlobs = options.skills.map(s => pathJoin(dirname(s.filePath), "**"));
    accessRules = { ...accessRules, read: [...accessRules.read, ...skillGlobs] };
  }

  // Build guard options
  const guardOptions: GuardOptions = {
    allowedTools: [...effectiveTools, "finish", ...(options.askParentTool ? [options.askParentTool.name] : [])],
    requireFinish: true,
    accessRules,
    decisionBranches: options.decisionBranches,
    decisionMulti: options.decisionMulti,
    agentOutputs: agent.outputs,
    allowAskUser: !!options.onExtensionUIRequest,
    contextKeys: options.contextKeys,
  };

  // Build extension factories array
  const extensionFactories: ExtensionFactory[] = [
    createGuardExtension(guardOptions),
    ...(options.extraAgentExtensions ?? []),
  ];

  // Build Extension objects from factories.
  // We construct them manually because loadExtensionFromFactory is not
  // exported from the top-level pi-coding-agent package (ERR_PACKAGE_PATH_NOT_EXPORTED).
  const runtime = createExtensionRuntime();
  const extensions: any[] = [];
  for (const factory of extensionFactories) {
    try {
      // MUST await — see buildExtensionFromFactory doc comment. Async
      // factories register hooks
      // only after their internal awaits resolve.
      const ext = await buildExtensionFromFactory(factory, runtime);
      extensions.push(ext);
    } catch {
      // Skip failed extensions
    }
  }


  // Use getAppendSystemPrompt (NOT getSystemPrompt) so the SDK builds
  // the full default system prompt WITH tool descriptions and guidelines,
  // then appends our agent-specific prompt. If we used getSystemPrompt,
  // the SDK treats it as a complete custom prompt and skips tool descriptions.
  const capturedSystemPrompt = systemPrompt;
  const resourceLoader: ResourceLoader = {
    getExtensions: () => ({
      extensions,
      errors: [],
      runtime,
    }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => undefined,
    // spawnAgent composes the prompt in memory — no on-disk source backs it.
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => capturedSystemPrompt ? [capturedSystemPrompt] : [],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  };

  // Create subagent UI context — bridges select/confirm/input through the
  // onExtensionUIRequest callback (parent question, or cancelled when detached).
  const uiContext = createSubagentUIContext(agent.name, options.onExtensionUIRequest);

  // Create agent session.
  //
  // IMPORTANT: we pass `tools: undefined` (NOT a filtered name list) so
  // pi-coding-agent's `allowedToolNames` is undefined and the SDK does NOT
  // filter out our `customTools` or extension-registered tools (the guard's
  // `finish`, `flow_agents`, etc.).
  //
  // The agent's tool sandbox is enforced by the guard extension (which blocks
  // tool_call events for unauthorized names) — not by the SDK's name allowlist.
  // We then call setActiveToolsByName below to tell the agent which tools to
  // expose in its system prompt and on the wire.
  // Session manager: fork the operator's persisted session when the agent
  // opts in via `fork_session`, otherwise a fresh in-memory session. A fork
  // requires the main session to be persisted to disk (getSessionFile()); if
  // it isn't, fall back to in-memory (current behavior).
  const sessionPlan = planAgentSession(
    agent.fork_session,
    options.mainSessionManager?.getSessionFile?.(),
  );
  let agentSessionManager: SessionManager;
  if (sessionPlan.mode === "fork") {
    try {
      agentSessionManager = SessionManager.forkFrom(sessionPlan.file, cwd);
    } catch (err: any) {
      console.warn(
        `[pi-flows] fork_session: forkFrom failed for "${agent.name}" (${err?.message}); ` +
        "falling back to in-memory session.",
      );
      agentSessionManager = SessionManager.inMemory();
    }
  } else {
    if (agent.fork_session) {
      console.warn(
        `[pi-flows] fork_session set on "${agent.name}" but ${sessionPlan.reason}; ` +
        "falling back to in-memory session.",
      );
    }
    agentSessionManager = SessionManager.inMemory();
  }

  let session: any;
  try {
    const { session: sess } = await createAgentSession({
      model,
      thinkingLevel: thinking as any,
      tools: undefined,                  // see comment above
      customTools: customTools,
      resourceLoader,
      sessionManager: agentSessionManager,
      // Providers/keys via the parent session's runtime (pi >=0.80.8 ignores
      // the old authStorage/modelRegistry options). Omitted when absent so the
      // SDK builds its default disk-backed runtime.
      ...(options.modelRuntime ? { modelRuntime: options.modelRuntime } : {}),
      cwd,
    });
    session = sess;
  } catch (err: any) {
    const duration = Date.now() - startTime;
    return {
      success: false,
      output: `Failed to create agent session: ${err.message}`,
      stderr: err.message,
      exitCode: null,
      result: { status: "error" as const, summary: `Session creation failed: ${err.message}`, files: [], artifacts: "" },
      toolCalls,
      duration,
      tokens: { input: 0, output: 0 },
    };
  }

  // Bind extensions with UI context
  await session.bindExtensions({ uiContext });

  // Activate the tools the agent should see on the wire. This MUST happen
  // after bindExtensions because that's when the guard extension registers
  // its `finish` tool into the session's tool registry. Calling
  // setActiveToolsByName here:
  //   - Picks the plain built-in names (read/grep/find — or Read/Grep/Find
  //     once pi-ai canonicalizes them outbound).
  //   - Adds customTools under their plain names (flow_agents, flow_write, …).
  //   - Adds the guard's finish tool.
  //   - Adds tools registered by agent extensions, but only those the agent
  //     declares in `tools` (undeclared ones would be guard-blocked anyway).
  // The system prompt + outbound `tools` array are rebuilt accordingly.
  const extensionToolNames = extensions
    .flatMap((ext: any) => [...ext.tools.keys()])
    .filter((name: string) => effectiveTools.includes(name));
  const activeToolNames = [...new Set([
    ...builtinToolNames,
    ...customTools.map((t: any) => t.name),
    ...extensionToolNames,
    "finish",
  ])];
  try {
    session.setActiveToolsByName(activeToolNames);
  } catch {
    // setActiveToolsByName is best-effort — even if it fails the tool
    // registry still contains the tools; only the system-prompt `Available
    // tools:` listing might lag.
  }

  // Wire event capture
  const finishToolName = "finish";
  const recordsByCallId = new Map<string, ToolCallRecord>();
  // First-correct-finish-wins latch: captures finish args at END (keyed by
  // toolCallId), freezes the first non-error finish, and ignores all later
  // finish ends. See finish-latch.ts and change latch-agent-finish-result.
  const finishLatch = createFinishLatch();
  // Cap for the stop-gate reminder loop (below). Exhaustion ends in a clean
  // SOFT failure via classifyAgentOutcome. See node-failure-model D4.
  const MAX_FINISH_RETRIES = 2;
  // The same cap applies to finish calls that are REJECTED (invalid/missing
  // branch, missing declared output): the initial attempt + MAX_FINISH_RETRIES
  // reminders. The 3rd rejected finish aborts the session; the step then
  // fails SOFT naming the problem. See node-failure-model "Capped no-finish reminder".
  const finishArgsById = new Map<string, unknown>();
  let badFinishCount = 0;
  let badFinishMessage: string | undefined;
  let lastAssistantText = "";
  let lastApiError: string | undefined;
  let accumulatedTokens = { input: 0, output: 0 };

  session.subscribe((event: any) => {
    switch (event.type) {
      case "tool_execution_start": {
        if (event.toolName === finishToolName) {
          finishLatch.start(event.toolCallId, event.args);
          finishArgsById.set(event.toolCallId, event.args);
        }
        const tc: ToolCallRecord = {
          toolName: event.toolName,
          input: event.args,
          output: "",
          duration: 0,
          isError: false,
        };
        toolCalls.push(tc);
        if (event.toolCallId) recordsByCallId.set(event.toolCallId, tc);
        if ((event.toolName === "edit" || event.toolName === "write") && typeof event.args?.path === "string" && event.toolCallId) {
          const abs = pathResolve(options.cwd, event.args.path);
          let before: string | null = null;
          try { before = existsSync(abs) ? readFileSync(abs, "utf-8") : null; } catch { before = null; }
          changeSnapshots.set(event.toolCallId, { path: event.args.path, abs, before });
        }
        options.onToolCall?.(event.toolName, event.args);
        break;
      }
      case "tool_execution_end": {
        const rawResult = event.result;
        let output: any = rawResult;
        if (rawResult?.content?.[0]?.text) {
          try { output = JSON.parse(rawResult.content[0].text); } catch { output = rawResult.content[0].text; }
        }
        // tool_execution_end arrives in COMPLETION order, so parallel calls
        // must be matched by toolCallId, not by position.
        const rec = recordsByCallId.get(event.toolCallId) ?? toolCalls[toolCalls.length - 1];
        if (rec) {
          rec.output = output ?? "";
          rec.isError = !!event.isError;
        }
        options.onToolResult?.(event.toolName || rec?.toolName || "", output, !!event.isError);
        const snap = event.toolCallId ? changeSnapshots.get(event.toolCallId) : undefined;
        if (snap) {
          changeSnapshots.delete(event.toolCallId);
          if (!event.isError) {
            let patch: string | undefined = typeof rawResult?.details?.patch === "string" ? rawResult.details.patch : undefined;
            if (patch === undefined) {
              try { patch = generateUnifiedPatch(snap.path, snap.before ?? "", readFileSync(snap.abs, "utf-8")); } catch { patch = undefined; }
            }
            if (patch) changes.push({ path: snap.path, patch });
          }
        }

        // First-correct-finish-wins latch (D2/D3). The latch freezes the first
        // non-error finish and tells us to abort exactly once; it runs AFTER
        // this tool's result is recorded, so no dangling tool_use is left in
        // history. Error ends (malformed / guard-blocked duplicate) and any end
        // after the latch are no-ops: never clear the result, never followUp
        // here. A malformed single finish self-corrects via the model's natural
        // retry on the returned error tool result, with the stop-gate as backstop.
        if (finishLatch.end(event.toolCallId, !!event.isError)) {
          session.abort();
        } else if (
          event.toolName === finishToolName && event.isError && !finishLatch.latched &&
          finishArgsById.has(event.toolCallId)
        ) {
          // Rejected finish: count it against the same cap as a missing finish.
          badFinishCount++;
          badFinishMessage = describeBadFinish(finishArgsById.get(event.toolCallId), {
            decisionBranches: options.decisionBranches,
            decisionMulti: options.decisionMulti,
            outputNames: (agent.outputs ?? []).map((o) => o.name),
            errorText: typeof output === "string" ? output : rawResult?.content?.[0]?.text,
          });
          if (badFinishCount > MAX_FINISH_RETRIES) session.abort();
        }
        break;
      }
      case "message_end": {
        if (event.message?.role === "assistant") {
          // Detect API errors
          if (event.message.stopReason === "error" && event.message.errorMessage) {
            lastApiError = event.message.errorMessage;
          }
          // Accumulate token usage
          const msgUsage = event.message.usage;
          if (msgUsage) {
            accumulatedTokens.input += msgUsage.input || 0;
            accumulatedTokens.output += msgUsage.output || 0;
          }
          // Extract text and thinking blocks
          const content = event.message.content;
          if (Array.isArray(content)) {
            for (const block of content) {
              if (block.type === "text" && block.text) {
                lastAssistantText = block.text;
                options.onAssistantText?.(block.text);
              } else if (block.type === "thinking" && block.thinking && !block.redacted) {
                options.onThinkingText?.(block.thinking);
              }
            }
          }
        }
        break;
      }
    }
  });

  // Wire abort signal
  const onAbort = () => { session.abort(); };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  // Build user message
  let userMessage = `Task: ${expandTemplateVariables(task, templateContext)}`;

  // Execute prompt with a CAPPED no-finish reminder (not an unbounded nag).
  // The guard's agent_end → followUp retry doesn't work in-process because
  // Agent.emit() doesn't await async listeners, so we remind here explicitly.
  // After at most MAX_FINISH_RETRIES the run falls through to
  // classifyAgentOutcome, which resolves a clean SOFT failure (no
  // status:"unknown", no loop). See node-failure-model D4.
  let finishRetries = 0;

  try {
    await session.prompt(userMessage, { expandPromptTemplates: false });

    // Stop-gate: remind (≤MAX) only while no correct finish has been latched;
    // then stop and classify. Keyed on the latch, not finishParams, so a
    // duplicate/blocked finish can never spuriously trigger a reminder. (D4)
    while (!finishLatch.latched && badFinishCount <= MAX_FINISH_RETRIES && finishRetries < MAX_FINISH_RETRIES && !options.signal?.aborted) {
      finishRetries++;
      await session.prompt(
        `You did not call the \`${finishToolName}\` tool. You MUST call \`${finishToolName}\` to submit your result.\n\n` +
        "Call it now with:\n" +
        "- status: \"complete\", \"error\", or \"blocked\"\n" +
        "- summary: brief description of what you did",
        { expandPromptTemplates: false }
      );
    }
  } catch (err: any) {
    // prompt() may throw on catastrophic errors
    if (!lastApiError) lastApiError = err.message;
  }

  // Our own cap-abort surfaces as a provider "aborted" error; it is not an API failure.
  if (!finishLatch.latched && badFinishCount > MAX_FINISH_RETRIES) lastApiError = undefined;

  // Cleanup abort listener
  options.signal?.removeEventListener("abort", onAbort);

  const duration = Date.now() - startTime;
  const aborted = options.signal?.aborted;
  // The frozen result (set once by the latch on the first correct finish).
  const finishParams: any = finishLatch.params;

  // Handle user-initiated abort (Ctrl+X / external signal).
  // Skip this path if finish was called — the session was aborted intentionally
  // after finish completed, and finishParams holds the real result.
  if (aborted && !finishParams) {
    return {
      success: false,
      output: lastAssistantText || "Aborted by user",
      stderr: "",
      exitCode: null,
      result: { status: "error" as const, summary: "Aborted by user", files: [], artifacts: "" },
      toolCalls,
      duration,
      tokens: { ...accumulatedTokens },
      // User abort is a soft, non-fatal stop (distinct from a hard API failure).
      outcome: "soft",
      failureInfo: { outcome: "soft", message: "Aborted by user", source: "user_abort" },
    };
  }

  // Handle API errors with no useful output
  if (lastApiError && !finishParams && toolCalls.length === 0) {
    let errorMsg = lastApiError;
    try {
      const match = lastApiError.match(/^\d+\s+(.*)/);
      if (match) {
        const body = JSON.parse(match[1]);
        errorMsg = `API error: ${body.error?.message || lastApiError}`;
      }
    } catch { /* use raw error string */ }

    return {
      success: false,
      output: errorMsg,
      stderr: lastApiError,
      exitCode: null,
      result: { status: "error", summary: errorMsg, files: [], artifacts: "" },
      toolCalls: [],
      duration,
      tokens: { ...accumulatedTokens },
      // Terminal API error after pi exhausted its retries: provider is
      // unusable for the rest of the flow -> HARD.
      outcome: "hard",
      failureInfo: { outcome: "hard", message: errorMsg, source: "api_error" },
    };
  }

  // Build AgentResult from accumulated data
  const parsed: ParsedResult = finishParams
    ? {
        status: finishParams.status as ParsedResult["status"],
        summary: finishParams.summary ?? "",
        files: Array.isArray(finishParams.files)
          ? finishParams.files.map((f: any) => ({ path: f.path, action: f.action }))
          : [],
        artifacts: finishParams.artifacts ?? "",
      }
    : parseResult(lastAssistantText);

  // Extract typed outputs from finishParams based on agent's declared outputs
  const typedOutputs: Record<string, unknown> = {};
  if (finishParams && agent.outputs) {
    for (const output of agent.outputs) {
      const raw = finishParams[output.name];
      if (raw === undefined) continue;
      // Store the declared output in its real type. The finish schema validates
      // the string form (incl. numeric/boolean patterns); here we coerce that
      // validated string to the declared type so downstream gets a real value.
      typedOutputs[output.name] = coerceDeclaredOutput(raw, (output as { type?: string }).type);
    }
  }

  // Run-context writes (change: flow-context-and-parent-asks): only the step's keys, coerced to their types.
  let contextWrites: Record<string, unknown> | undefined;
  const ctxParam = finishParams?.context;
  if (ctxParam && typeof ctxParam === "object" && options.contextKeys?.length) {
    for (const k of options.contextKeys) {
      if ((ctxParam as Record<string, unknown>)[k.name] === undefined) continue;
      (contextWrites ??= {})[k.name] = coerceDeclaredOutput((ctxParam as Record<string, unknown>)[k.name], k.type);
    }
  }

  // Structural outcome classification (success | soft | hard). The DAG
  // scheduler routes on `outcome`, not on `parsed.status === "complete"`.
  let { outcome, failureInfo } = classifyAgentOutcome(finishParams ?? undefined, lastApiError);
  if (!finishParams && badFinishCount > 0 && outcome === "soft") {
    // The agent DID call finish but never with a valid payload: name the problem.
    failureInfo = {
      outcome: "soft",
      message: `Agent's finish was rejected ${badFinishCount} time(s): ${badFinishMessage}`,
      source: "agent_finish_invalid",
    };
  }
  // No valid finish: a soft failure is status "error" (never "unknown") and
  // its summary states the reason.
  if (!finishParams) {
    parsed.status = "error";
    parsed.summary = failureInfo?.message || "Agent did not call finish";
  }

  return {
    success: parsed.status === "complete",
    output: lastAssistantText,
    stderr: "",
    exitCode: null,
    result: parsed,
    toolCalls,
    duration,
    tokens: { ...accumulatedTokens },
    finishParams: finishParams ?? undefined,
    typedOutputs: Object.keys(typedOutputs).length > 0 ? typedOutputs : undefined,
    ...(contextWrites ? { contextWrites } : {}),
    ...(changes.length ? { changes } : {}),
    outcome,
    failureInfo,
  };
}

/**
 * Create an ExtensionUIContext for subagent sessions that bridges
 * select/confirm/input calls through the onExtensionUIRequest callback:
 * in a parent-attached run they become parent questions, otherwise they
 * resolve as cancelled (change: add-flow-parent-mailbox). Non-interactive
 * methods are no-ops since subagents don't own any TUI surface.
 */
function createSubagentUIContext(
  agentName: string,
  onExtensionUIRequest?: (request: any, respond: (response: any) => void) => void,
): ExtensionUIContext {
  const bridgeRequest = (method: string, args: any): Promise<any> => {
    if (!onExtensionUIRequest) {
      if (method === "confirm") return Promise.resolve(false);
      return Promise.resolve(undefined);
    }

    return new Promise((resolve) => {
      const id = `${agentName}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      onExtensionUIRequest(
        { id, method, ...args },
        (response: any) => {
          if (response.cancelled) {
            resolve(method === "confirm" ? false : undefined);
          } else if (method === "confirm") {
            resolve(!!response.confirmed);
          } else {
            resolve(response.value);
          }
        },
      );
    });
  };

  return {
    // The prompt's own signal/timeout travel with the request so a parent
    // question can close on them (change: add-flow-parent-mailbox).
    select: (title, selectOptions, opts) =>
      bridgeRequest("select", { title, options: selectOptions, signal: opts?.signal, timeout: opts?.timeout }) as Promise<string | undefined>,
    confirm: (title, message, opts) =>
      bridgeRequest("confirm", { title, message, signal: opts?.signal, timeout: opts?.timeout }) as Promise<boolean>,
    input: (title, placeholder, opts) =>
      bridgeRequest("input", { title, placeholder, signal: opts?.signal, timeout: opts?.timeout }) as Promise<string | undefined>,
    notify: () => {},
    onTerminalInput: () => () => {},
    setStatus: () => {},
    setWorkingMessage: () => {},
    setWorkingVisible: () => {},
    setWorkingIndicator: () => {},
    setHiddenThinkingLabel: () => {},
    addAutocompleteProvider: () => {},
    getEditorComponent: () => undefined,
    setWidget: () => {},
    setFooter: () => {},
    setHeader: () => {},
    setTitle: () => {},
    custom: () => Promise.resolve(undefined as any),
    pasteToEditor: () => {},
    setEditorText: () => {},
    getEditorText: () => "",
    editor: () => Promise.resolve(undefined),
    setEditorComponent: () => {},
    get theme(): any { return {}; },
    getAllThemes: () => [],
    getTheme: () => undefined,
    setTheme: () => ({ success: false }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => {},
  };
}
