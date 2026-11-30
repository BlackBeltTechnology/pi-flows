/**
 * Public flow-testing API (`@blackbelt-technology/pi-flows/testing`).
 *
 * Drives the REAL `spawnAgent` / `runFlow` loops (guard, finish latch, retry
 * stop-gate, tool dispatch, abort wiring, DAG scheduling, code/fork/loop
 * routing) against a scripted `pi-ai` faux provider — zero network, zero
 * credentials, deterministic.
 *
 * This module is shipped (it lives under `extensions/`) and exposed via the
 * `./testing` subpath export so downstream flow packages can test their own
 * flows in-repo. The in-repo suites consume it through the thin re-export
 * `__tests__/faux-harness.ts`.
 *
 * Public surface: the faux runners (`runFauxFlow`, `runFaux`, `spawnFaux`),
 * the scripting verbs (`scriptFinish`, `scriptToolThenFinish`, `scriptAskParent`, `scriptError`,
 * `scriptSlowText`), the scripted faux `parent` (`FauxParent`, `FauxRunResult`),
 * helpers (`makeAgent`, `lastUserText`), the flow loader
 * (`parseFlowYamlString`), and supporting types. The engine entrypoints
 * `runFlow` / `spawnAgent` are intentionally NOT exported — the faux runners
 * wrap them, so the committed public API is the scripted-faux-testing
 * semantics rather than the engine's internal signatures.
 */

import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

import {
  fauxAssistantMessage,
  fauxToolCall,
  fauxText,
  type FauxResponseStep,
} from "@earendil-works/pi-ai/providers/faux";
import type { JsonObject } from "@earendil-works/pi-ai";
import type { registerFauxProvider as RegisterFauxProviderFn } from "@earendil-works/pi-ai/compat";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Skill } from "@earendil-works/pi-coding-agent";

import { spawnAgent, type SpawnOptions } from "./execution.js";
import { runFlow, type FlowRunOptions } from "./flow-execution.js";
import { parseFlowYamlString } from "./flow-parser-yaml.js";
import { FlowMailbox, type OpenQuestion, type QuestionResult } from "./flow-mailbox.js";
import type { AgentConfig, AgentResult, FlowConfig, FlowResult } from "./types.js";

export type { FauxResponseStep, AgentConfig, AgentResult, FlowConfig, FlowResult };
export { parseFlowYamlString };

type FauxRegistration = ReturnType<typeof RegisterFauxProviderFn>;

// CRITICAL: pi-coding-agent bundles its OWN nested copy of `@earendil-works/pi-ai`.
// The api-provider registry is module-scoped, so a top-level pi-ai copy is a
// DIFFERENT registry than the one `createAgentSession` resolves streams through.
// We must register the faux api into the EXACT pi-ai instance pi-coding-agent
// uses — or every session fails with "No API provider registered".
/**
 * Locate the `pi-ai/compat` dist file belonging to the pi-coding-agent install.
 *
 * Primary strategy: anchor to pi-coding-agent's real install location via
 * `createRequire(...).resolve("@earendil-works/pi-coding-agent/package.json")`
 * and follow the dependency edge — robust across npm (deduped + version-pinned)
 * and pnpm (symlink) layouts. Falls back to a directory walk-up for the
 * dev-clone layout. Throws a clear, layout-naming error if nothing resolves.
 */
function resolveNestedCompatPath(): string {
  const REL = join("@earendil-works", "pi-ai", "dist", "compat.js");
  const tried: string[] = [];

  // Primary: follow the dependency edge to pi-coding-agent's real install.
  try {
    const here = createRequire(fileURLToPath(import.meta.url));
    const pcaPkg = here.resolve("@earendil-works/pi-coding-agent/package.json");
    const pcaDir = dirname(pcaPkg);

    // (a) pi-coding-agent's NESTED pi-ai copy (what its dist imports when pinned).
    const nested = join(pcaDir, "node_modules", REL);
    tried.push(nested);
    if (existsSync(nested)) return nested;

    // (b) pi-ai resolved from pi-coding-agent's OWN resolver (hoisted/sibling /
    //     pnpm-symlinked). Resolving the package.json sidesteps pi-ai's
    //     export map (which only declares an `import` condition).
    try {
      const pcaRequire = createRequire(pcaPkg);
      const piAiPkg = pcaRequire.resolve("@earendil-works/pi-ai/package.json");
      const hoisted = join(dirname(piAiPkg), "dist", "compat.js");
      tried.push(hoisted);
      if (existsSync(hoisted)) return hoisted;
    } catch {
      // pi-ai package.json not exported / not resolvable from here — fall through.
    }
  } catch {
    // pi-coding-agent not resolvable as a dependency — fall through to walk-up.
  }

  // Last-resort fallback: directory walk-up (dev-clone layout).
  const PCA = join("@earendil-works", "pi-coding-agent");
  let dir = dirname(fileURLToPath(import.meta.url));
  while (true) {
    const nm = join(dir, "node_modules");
    if (existsSync(nm)) {
      const nestedW = join(nm, PCA, "node_modules", REL);
      if (existsSync(nestedW)) return nestedW;
      const hoistedW = join(nm, REL);
      if (existsSync(join(nm, PCA)) && existsSync(hoistedW)) return hoistedW;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  throw new Error(
    "pi-flows/testing: could not locate pi-coding-agent's @earendil-works/pi-ai/dist/compat.js. " +
      "The faux provider must register into the SAME pi-ai instance that pi-coding-agent " +
      "resolves streams through, or runs fail with \"No API provider registered\". This usually " +
      "means @earendil-works/pi-coding-agent is not installed as a resolvable dependency, or the " +
      "install layout (npm/pnpm) hid its pi-ai copy. Tried: " +
      (tried.join(", ") || "(dependency-edge resolution failed)") +
      ".",
  );
}

/**
 * Structural `CredentialStore` reporting a faux api-key credential for the
 * given provider ids. The current pi SDK resolves session auth through a
 * `ModelRuntime`; a scripted, zero-network faux provider still needs auth to
 * *resolve* (the key is never sent anywhere), so we hand it a canned key.
 */
function fauxCredentialStore(providerIds: string[]): any {
  const cred = { type: "api_key" as const, key: "faux" };
  const ids = new Set(providerIds);
  return {
    read: async (id: string) => (ids.has(id) ? cred : undefined),
    list: async () => [...ids].map((id) => ({ providerId: id, type: "api_key" as const })),
    modify: async (id: string, fn: (c: any) => Promise<any>) => fn(ids.has(id) ? cred : undefined),
    delete: async () => {},
  };
}

/**
 * Load the `fauxProvider` factory from the SAME nested `pi-ai` copy that
 * pi-coding-agent (hence the session's `ModelRuntime`) resolves against, so the
 * `Provider` object registered on the runtime is type-compatible.
 */
let cachedFauxProvider: ((opts: any) => any) | undefined;
async function getFauxProviderFactory(): Promise<(opts: any) => any> {
  if (cachedFauxProvider) return cachedFauxProvider;
  const compatPath = resolveNestedCompatPath();
  const fauxPath = compatPath.replace(/compat\.js$/, join("providers", "faux.js"));
  const mod = await import(pathToFileURL(fauxPath).href);
  cachedFauxProvider = mod.fauxProvider as (opts: any) => any;
  return cachedFauxProvider;
}

/** A faux provider registered on a session `ModelRuntime`. */
export interface FauxRuntimeRegistration {
  /** Response-scriptable faux handle (getModel / models / setResponses / state). */
  faux: FauxRegistration;
  /** Runtime to hand to `spawnAgent` / `runFlow` as `modelRuntime`. */
  runtime: any;
}

/**
 * Register a scripted faux provider on a disk-/network-inert `ModelRuntime`.
 *
 * The current pi SDK assembles and streams every request THROUGH the session's
 * `ModelRuntime` (`prepareRequest` -> `provider.streamSimple`), so the faux
 * provider must live on the runtime — both to resolve auth (its `Provider` auth
 * yields an empty, no-secret credential) and to serve the scripted responses.
 * Nothing is ever sent to a network.
 */
export async function registerFauxOnRuntime(opts: {
  api: string;
  provider: string;
  models: Array<{ id: string }>;
  tokensPerSecond?: number;
}): Promise<FauxRuntimeRegistration> {
  const fauxProvider = await getFauxProviderFactory();
  const fp = fauxProvider({
    api: opts.api,
    provider: opts.provider,
    models: opts.models,
    tokensPerSecond: opts.tokensPerSecond,
  });
  const runtime: any = await ModelRuntime.create({
    credentials: fauxCredentialStore([opts.provider]),
    modelsPath: null,
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  runtime.registerNativeProvider(fp.provider);
  const faux: FauxRegistration = {
    ...fp,
    unregister: () => {
      try {
        runtime.unregisterProvider(opts.provider);
      } catch {
        // best-effort teardown
      }
    },
  };
  return { faux, runtime };
}

/** Args accepted by the guard's `finish` tool. */
export interface FinishArgs {
  status: "complete" | "error" | "blocked";
  summary: string;
  files?: Array<{ path: string; action: "created" | "modified" | "read" }>;
  artifacts?: string;
  /** Decision branch (only when the agent runs under decisionBranches). */
  branch?: string;
  /** Declared typed outputs (string-valued). */
  [key: string]: unknown;
}

/** A schema-valid `finish` tool-call response. */
export function scriptFinish(args: FinishArgs, finishToolName = "finish"): FauxResponseStep {
  const { status, summary, files = [], artifacts, ...rest } = args;
  return fauxAssistantMessage([
    fauxToolCall(finishToolName, { status, summary, files, ...(artifacts !== undefined ? { artifacts } : {}), ...rest }),
  ]);
}

/** A tool call (turn 1) followed by a finish (turn 2). */
export function scriptToolThenFinish(
  toolName: string,
  toolArgs: JsonObject,
  finishArgs: FinishArgs,
  finishToolName = "finish",
): FauxResponseStep[] {
  return [
    fauxAssistantMessage([fauxToolCall(toolName, toolArgs)]),
    scriptFinish(finishArgs, finishToolName),
  ];
}

/** A faux agent turn that calls `ask_parent` (needs an attached run: pass `parent`). */
export function scriptAskParent(args: JsonObject): FauxResponseStep {
  return fauxAssistantMessage([fauxToolCall("ask_parent", args)]);
}

// ---- faux parent --------------------------------------------------------------

/** A question the run opened, with how it closed (absent while still open). */
export type FauxQuestion = OpenQuestion & { closed?: QuestionResult };

/**
 * What the scripted parent does with one question: reply, delegate a fork to
 * its decider, force a timeout (the question's `default`, no real waiting),
 * cancel, or `undefined` to leave it open.
 */
export type FauxParentReply =
  | { answer: string | string[]; notes?: string }
  | { decide: true; notes?: string }
  | "timeout"
  | "cancel"
  | undefined;

/** Scripted parent session: called once per opened question. */
export type FauxParent = (q: FauxQuestion) => FauxParentReply | Promise<FauxParentReply>;

/** A `ctx.parent.tell` message from a code node. */
export interface FauxTell { stepId: string; text: string }

/** A faux run's FlowResult plus what the run asked, told and wrote. */
export type FauxRunResult = FlowResult & {
  questions: FauxQuestion[];
  tells: FauxTell[];
  /** Final run context: declared keys plus the built-in `changes`. */
  context: Record<string, unknown>;
};

/** A real mailbox bound to the run, answered by the scripted parent. */
function attachFauxParent(parent: FauxParent | undefined, flowName: string) {
  const questions: FauxQuestion[] = [];
  const tells: FauxTell[] = [];
  if (!parent) return { questions, tells, options: {} as Partial<FlowRunOptions>, close: () => undefined };
  const runId = `faux-${Math.random().toString(36).slice(2, 10)}`;
  let opened: FauxQuestion | undefined;
  const mailbox: FlowMailbox = new FlowMailbox({
    onQuestion: (q) => {
      const rec: FauxQuestion = { ...q };
      questions.push(rec);
      opened = rec;
      // Answer after the asker has parked (never inside its own ask call).
      void Promise.resolve()
        .then(() => parent(rec))
        .then((r) => {
          if (r === undefined) return;
          if (r === "timeout" || r === "cancel") mailbox.closeQuestion(q.question_id, r);
          else if ("decide" in r) mailbox.reply({ question_id: q.question_id, decide: true, notes: r.notes });
          else mailbox.reply({ question_id: q.question_id, answer: r.answer, notes: r.notes });
        });
    },
  });
  mailbox.startRun(runId, flowName);
  const ask: NonNullable<FlowRunOptions["parent"]>["ask"] = async (spec, signal) => {
    opened = undefined;
    const pending = mailbox.ask(runId, spec, signal);
    const rec = opened as FauxQuestion | undefined; // set synchronously by onQuestion
    const r = await pending;
    if (rec) rec.closed = r;
    return r;
  };
  const tell = (stepId: string, text: string) => { tells.push({ stepId, text }); return true; };
  return {
    questions,
    tells,
    options: { parent: { runId, ask, tell } } as Partial<FlowRunOptions>,
    close: () => mailbox.dispose(),
  };
}

/** A provider-level error response (drives soft-fail routing). */
export function scriptError(message: string): FauxResponseStep {
  return fauxAssistantMessage([], { stopReason: "error", errorMessage: message });
}

/** A long text block that streams slowly (for abort-mid-stream tests). */
export function scriptSlowText(text: string): FauxResponseStep {
  return fauxAssistantMessage([fauxText(text)]);
}

/** Minimal AgentConfig with sensible defaults; override via `partial`. */
export function makeAgent(partial: Partial<AgentConfig> = {}): AgentConfig {
  return {
    name: "faux-agent",
    description: "faux test agent",
    model: "faux/faux-1",
    tools: [],
    systemPrompt: "You are a faux test agent.",
    source: "<faux-harness>",
    ...partial,
  };
}

/**
 * Build a `modelRegistry` stub backed by the faux provider's models. Shape
 * matches what model resolution reads: `find(provider, id)`, `getAll()`.
 */
export function makeFauxRegistry(faux: FauxRegistration): any {
  return {
    find: (_provider: string, id: string) => faux.getModel(id),
    getAll: () => faux.models,
    getAvailable: () => faux.models,
    // Faux needs no real credentials — report auth as configured.
    hasConfiguredAuth: () => true,
    isUsingOAuth: () => false,
    getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "faux", headers: {} }),
    registerProvider: () => {},
    unregisterProvider: () => {},
  };
}

export interface SpawnFauxOptions {
  agent?: Partial<AgentConfig>;
  task?: string;
  responses: FauxResponseStep[];
  signal?: AbortSignal;
  /** Faux model `api` — set "anthropic-messages" to exercise the Anthropic provider path. */
  modelApi?: string;
  /** Faux model id (default "faux-1"). */
  modelId?: string;
  /** Streaming rate; low values make abort-mid-stream deterministic. */
  tokensPerSecond?: number;
  cwd?: string;
  /**
   * Resolved skill bundles to advertise in the agent's system prompt (mirrors
   * what the flow executor builds from `agent.skills` via `getSkill`). They are
   * rendered with pi's `formatSkillsForPrompt` (name + description + location);
   * the agent reads SKILL.md / topic files on demand with `read`. Build these
   * with pi's `loadSkillsFromDir` against a real skill directory.
   */
  skills?: Skill[];
  /** Forwarded to spawnAgent: extra ToolDefinitions for the agent session. */
  extraCustomTools?: any[];
  /** Forwarded to spawnAgent: extra agent extension factories. */
  extraAgentExtensions?: SpawnOptions["extraAgentExtensions"];
  /** Forwarded to spawnAgent: observe tool calls as reported to callers. */
  onToolCall?: SpawnOptions["onToolCall"];
  /** Forwarded to spawnAgent: observe tool results as reported to callers. */
  onToolResult?: SpawnOptions["onToolResult"];
}

export interface SpawnFauxOutcome {
  result: AgentResult;
  faux: FauxRegistration;
  /** Tool name the agent should call to finish (always the plain `finish`). */
  finishToolName: string;
}

/**
 * Run the real `spawnAgent` loop against a scripted faux provider.
 *
 * Registers a faux api into pi-ai's global registry for the duration of the
 * call and unregisters it afterwards, so tests do not leak provider state.
 */
export async function spawnFaux(options: SpawnFauxOptions): Promise<SpawnFauxOutcome> {
  const modelId = options.modelId ?? "faux-1";
  // `api` is BOTH the global-registry key and the model's `api` field — they
  // must match (compat's wrapStream throws on mismatch).
  const api = options.modelApi ?? "faux";
  const provider = api === "anthropic-messages" ? "anthropic" : "faux";
  const { faux, runtime } = await registerFauxOnRuntime({
    api,
    provider,
    models: [{ id: modelId }],
    tokensPerSecond: options.tokensPerSecond,
  });
  faux.setResponses(options.responses);

  const finishToolName = "finish";
  const registry = makeFauxRegistry(faux);
  const agent = makeAgent({ model: `${provider}/${modelId}`, ...options.agent });

  try {
    const result = await spawnAgent({
      agent,
      task: options.task ?? "do the thing",
      templateContext: { task: options.task ?? "do the thing", inputs: {}, results: {} },
      pi: {} as any, // unused: resolvedModelId bypasses resolveModel
      cwd: options.cwd ?? process.cwd(),
      modelRegistry: registry,
      modelRuntime: runtime,
      resolvedModelId: `${provider}/${modelId}`,
      skills: options.skills,
      signal: options.signal,
      extraCustomTools: options.extraCustomTools,
      extraAgentExtensions: options.extraAgentExtensions,
      onToolCall: options.onToolCall,
      onToolResult: options.onToolResult,
    });
    return { result, faux, finishToolName };
  } finally {
    faux.unregister();
  }
}

/** Extract the text of the last user message in a faux stream context. */
export function lastUserText(context: any): string {
  const messages = context?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") {
      const content = m.content;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        return content.map((b: any) => (b.type === "text" ? b.text : "")).join("\n");
      }
    }
  }
  return "";
}

export interface RunFauxOptions {
  flow: FlowConfig;
  agents: AgentConfig[];
  /**
   * Per-turn response selector. Receives the dispatched task text (last user
   * message) and the resolving model; returns a faux assistant message
   * (typically `scriptFinish(...)`). Selection is by content/model id — never
   * by queue order — so it is robust under parallel scheduling.
   */
  responder: (taskText: string, model: any, context?: any) => FauxResponseStep;
  cwd?: string;
  /**
   * Scripted parent session. Set → the run is parent-attached and every
   * question goes to this responder; unset → the run is detached.
   */
  parent?: FauxParent;
  /** Upper bound on faux turns to queue (covers retries). Default 24. */
  maxTurns?: number;
  signal?: AbortSignal;
  /** Structured flow-level inputs, validated against `flow.inputs`. */
  flowInput?: Record<string, unknown>;
  /** Override the flow task string (default "flow task"). */
  task?: string;
  /** `flows.modelFallback` for the run (default session). */
  modelFallback?: "session" | "error";
  /** `flows.decisionAgent` for the run. */
  decisionAgent?: string;
  /** Install a `model:resolve` handler on the pi stub (default: silent). */
  resolveHandler?: (probe: any) => void;
  /** Run with no captured session model (default: the faux model). */
  withoutParentModel?: boolean;
  /** Observe agent starts (incl. `modelFallback` extra). */
  onAgentStarted?: FlowRunOptions["onAgentStarted"];
  /** `flows.decider` for the run. */
  decider?: FlowRunOptions["decider"];
  /** Replace decider entries (`system-one`, `provider/model`) with fakes. */
  entryOverrides?: FlowRunOptions["entryOverrides"];
  /** Observe `flow:decision` payloads. */
  onDecision?: FlowRunOptions["onDecision"];
  /** Observe applied run-context writes. */
  onContextWrite?: FlowRunOptions["onContextWrite"];
  /** `flows.contextValueMaxBytes` for the run (default 65536). */
  contextValueMaxBytes?: number;
  /** `flows.questionContextMaxBytes` for the run (default 8192). */
  questionContextMaxBytes?: number;
  /** Observe agent completion. */
  onAgentComplete?: FlowRunOptions["onAgentComplete"];
}

/**
 * Run the real `runFlow` DAG executor against a scripted faux provider. One
 * faux api/model backs every agent; the `responder` selects each turn's
 * response by inspecting the dispatched task, so concurrent steps stay
 * deterministic without relying on queue ordering.
 */
export async function runFaux(options: RunFauxOptions): Promise<FauxRunResult> {
  const { faux, runtime } = await registerFauxOnRuntime({ api: "faux", provider: "faux", models: [{ id: "faux-1" }] });

  // Queue N copies of a content-routing factory. Each stream call shifts one;
  // every copy delegates to the user responder, so order is irrelevant.
  const factory = (context: any, _opts: any, _state: any, model: any): any =>
    options.responder(lastUserText(context), model, context);
  const fauxParent = attachFauxParent(options.parent, options.flow.name);
  faux.setResponses(Array.from({ length: options.maxTurns ?? 24 }, () => factory));

  const registry = makeFauxRegistry(faux);
  const agentMap = new Map(options.agents.map((a) => [a.name, a]));

  // pi stub: `events.emit` is silent (no model:resolve handler) so resolveModel
  // falls through to the in-process registry fallback using `pi.modelRegistry`.
  const pi: any = {
    events: {
      emit: (ch: string, probe: any) => { if (ch === "model:resolve") options.resolveHandler?.(probe); },
      on: () => undefined,
    },
    modelRegistry: registry,
  };

  const runOptions: FlowRunOptions = {
    flow: options.flow,
    task: options.task ?? "flow task",
    flowInput: options.flowInput,
    cwd: options.cwd ?? process.cwd(),
    modelRegistry: registry,
    modelRuntime: runtime,
    pi,
    getAgent: (name: string) => agentMap.get(name),
    askUser: async () => ({ answer: "" }), // forks never call it (they ask `parent` or use their fallback)
    signal: options.signal,
    decider: options.decider,
    entryOverrides: options.entryOverrides,
    onDecision: options.onDecision,
    onContextWrite: options.onContextWrite,
    contextValueMaxBytes: options.contextValueMaxBytes,
    questionContextMaxBytes: options.questionContextMaxBytes,
    onAgentComplete: options.onAgentComplete,
    modelFallback: options.modelFallback,
    decisionAgent: options.decisionAgent,
    onAgentStarted: options.onAgentStarted,
    parentModel: options.withoutParentModel ? undefined : { model: faux.getModel("faux-1") as any },
    ...fauxParent.options,
  };

  try {
    return fauxResult(await runFlow(runOptions), fauxParent);
  } finally {
    fauxParent.close();
    faux.unregister();
  }
}

export interface RunFauxFlowOptions extends RunFauxOptions {
  /**
   * Source for `code` / `code-decision` handlers, keyed by step id. Each entry
   * is written to a temp `.mjs` file and wired into the step's `target:`. The
   * source must `export default async function handler(input, ctx)`.
   */
  codeHandlers?: Record<string, string>;
  /** Observe step lifecycle (e.g. to tally loop re-entries). */
  onAgentStarted?: FlowRunOptions["onAgentStarted"];
  onAgentComplete?: FlowRunOptions["onAgentComplete"];
}

/**
 * Full-integration variant of {@link runFaux}: materializes code-node handlers
 * to temp files, attaches the scripted `parent`, and surfaces lifecycle callbacks — so a
 * single large flow can exercise agents, code/code-decision nodes, forks,
 * agent-decision loops, and on_error routing against one scripted faux model.
 */
export async function runFauxFlow(options: RunFauxFlowOptions): Promise<FauxRunResult> {
  // Materialize code handlers into a temp dir and point each step's target at it.
  const handlerDir = mkdtempSync(join(tmpdir(), "faux-handlers-"));
  if (options.codeHandlers) {
    for (const step of options.flow.steps) {
      const src = options.codeHandlers[step.id];
      if (src && (step.stepType === "code" || step.stepType === "code-decision")) {
        const file = join(handlerDir, `${step.id}.mjs`);
        writeFileSync(file, src, "utf8");
        (step as { target?: string }).target = file;
      }
    }
  }

  const { faux, runtime } = await registerFauxOnRuntime({ api: "faux", provider: "faux", models: [{ id: "faux-1" }] });
  const factory = (context: any, _o: any, _s: any, model: any): any => options.responder(lastUserText(context), model, context);
  const fauxParent = attachFauxParent(options.parent, options.flow.name);
  faux.setResponses(Array.from({ length: options.maxTurns ?? 48 }, () => factory));

  const registry = makeFauxRegistry(faux);
  const agentMap = new Map(options.agents.map((a) => [a.name, a]));
  const pi: any = { events: { emit: () => undefined, on: () => undefined }, modelRegistry: registry };

  const runOptions: FlowRunOptions = {
    flow: options.flow,
    task: options.task ?? "flow task",
    flowInput: options.flowInput,
    cwd: options.cwd ?? process.cwd(),
    modelRegistry: registry,
    modelRuntime: runtime,
    pi,
    getAgent: (name: string) => agentMap.get(name),
    decider: options.decider,
    entryOverrides: options.entryOverrides,
    onDecision: options.onDecision,
    onContextWrite: options.onContextWrite,
    contextValueMaxBytes: options.contextValueMaxBytes,
    questionContextMaxBytes: options.questionContextMaxBytes,
    askUser: async () => ({ answer: "" }), // forks never call it (they ask `parent` or use their fallback)
    onAgentStarted: options.onAgentStarted,
    onAgentComplete: options.onAgentComplete,
    signal: options.signal,
    parentModel: { model: faux.getModel("faux-1") as any },
    ...fauxParent.options,
  };

  try {
    return fauxResult(await runFlow(runOptions), fauxParent);
  } finally {
    fauxParent.close();
    faux.unregister();
  }
}

function fauxResult(result: FlowResult, p: { questions: FauxQuestion[]; tells: FauxTell[] }): FauxRunResult {
  return { ...result, questions: p.questions, tells: p.tells, context: result.context ?? {} };
}
