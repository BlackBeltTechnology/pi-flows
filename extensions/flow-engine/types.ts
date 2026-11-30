// ---------------------------------------------------------------------------
// Flow Engine -- Type Definitions
//
// Generic flow orchestration types. No framework-specific dependencies.
// ---------------------------------------------------------------------------

// ---- Node failure model ----------------------------------------------------

/**
 * The outcome of a single node execution.
 *
 * - `success` — node completed; falls through to the next step in file order.
 * - `soft`    — recoverable failure; routes to its `on_error`, or hard-fails
 *               the flow when no `on_error` is declared.
 * - `hard`    — unrecoverable failure; aborts in-flight parallel steps, skips
 *               pending steps, and ends the flow with status `error`.
 */
export type FailureOutcome = "success" | "soft" | "hard";

/** Structured detail for a non-success node outcome. */
export interface FailureInfo {
  /** `soft` or `hard` — never `success`. */
  outcome: "soft" | "hard";
  /** Human-readable failure message surfaced to the flow result / dashboard. */
  message: string;
  /**
   * Where the classification came from, for diagnostics. Examples:
   * `agent_finish_error`, `agent_no_finish`, `api_error`, `thrown_error`,
   * `flow_hard_error`, `agent_not_found`.
   */
  source: string;
}

/**
 * Marker error for code/extension nodes to request an unconditional HARD
 * failure. A plain `throw` (any non-`FlowHardError` error) is classified SOFT;
 * `throw new FlowHardError(msg)` is HARD and halts the flow regardless of
 * `on_error`. Exported from the package entrypoint as public API.
 */
export class FlowHardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FlowHardError";
    // Restore the prototype chain so `instanceof FlowHardError` survives
    // transpilation to ES5-style constructors.
    Object.setPrototypeOf(this, FlowHardError.prototype);
  }
}

// ---- Card display configuration (from agent frontmatter card: block) ------

export interface CardConfig {
  label?: string;
  metric?: string;
  role?: string;
}

// ---- Architect metadata (from agent frontmatter architect: block) ---------

export interface ArchitectMeta {
  use_when?: string;
  produces?: string;
  depends_on?: string;
  domain?: string;
}

// ---- Agent output declaration (from frontmatter outputs: block) -----------

export interface AgentOutput {
  name: string;
  description?: string;
  /** Declared JSON type of the output (default string). */
  type?: "string" | "number" | "boolean" | "object" | "array";
  /** Regex the string value MUST match. Explicit pattern wins over type. */
  pattern?: string;
}

// ---- Agent configuration (parsed from .md frontmatter) --------------------

/** Reported when an agent runs on a fallback instead of its first `model:` entry. */
export interface ModelFallbackInfo {
  requested: string[];
  used: string;
  reason: "no-resolver" | "resolver-error" | "no-model-declared";
}

/** Extra context on agent lifecycle callbacks. */
export interface AgentStartedExtra {
  nodeKind?: NodeKind;
  target?: string;
  modelFallback?: ModelFallbackInfo;
  /** Fan-out instance (change: multi-route-decisions): 0-based index and item count. */
  itemIndex?: number;
  itemCount?: number;
}

/** Fan-out branch declaration: `for_each` is a template or `dynamic` (items from a code route). */
export interface BranchFanout {
  for_each: string;
  max_items?: number;
}

/** Fan-out instance identity passed to per-agent observer callbacks. */
export interface ItemRef {
  index: number;
  count: number;
}

export interface AgentConfig {
  name: string;
  description: string;
  /** First declared `model:` ref (display/catalog); undefined when omitted. */
  model?: string;
  /** Full ordered `model:` ref list (single ref → one entry; omitted → []). */
  modelRefs?: string[];
  thinking?: string; // off, minimal, low, medium, high, xhigh, max
  tools: string[]; // e.g., ["read", "write", "edit", "grep", "bash"]
  skills?: string[]; // e.g., ["judo-backend-docs"]
  inputs?: string[]; // Declared input names (contract for flow wiring)
  outputs?: AgentOutput[]; // Declared output names + optional type/pattern (contract for result wiring)
  systemPrompt: string; // The body of the .md file (prompt template with {task}, {input.*}, etc.)
  output?: string; // Default output filename
  interactive?: boolean;
  fork_session?: boolean; // Inherit operator session data via SessionManager.forkFrom (default off)
  context_files?: string[]; // Paths pre-read at spawn and injected into the system prompt
  source: string; // File path where this agent was discovered
  access?: AccessRules; // Inline access control from frontmatter
  card?: CardConfig; // Card display configuration from frontmatter
  architect?: ArchitectMeta; // Optional architect-facing metadata
}

// ---- Access control rules (from agent frontmatter) ------------------------

export interface AccessRules {
  read?: string[]; // Glob patterns for allowed read paths
  write?: string[]; // Glob patterns for allowed write paths
  bash?: {
    deny: string[]; // Command patterns to block
  };
}

// ---- Flow configuration (parsed from .yaml flow files) --------------------

/**
 * A declared flow-level input (change: flow-typed-io-and-run-state). A run may
 * be started with a structured object validated against this schema; values are
 * referenceable as `${{flow.input.<name>}}` and delivered typed to code nodes.
 */
export interface FlowInputDecl {
  type: "string" | "number" | "boolean" | "object" | "array";
  required?: boolean;
}

// ---- Decider chain (change: classifier-decisions) -------------------------

export type TrustMode = "auto" | "calibrated" | "confidence";

/** Parsed `decider:` — entries are `system-one`, `provider/model` or `agent`. */
export interface DeciderSpec {
  entries?: string[];
  trust?: TrustMode;
  minConfidence?: number;
}

/** Emitted once per decision (change: classifier-decisions). Never carries state or task text. */
export interface DecisionEvent {
  flowName: string;
  stepId: string;
  nodeKind: NodeKind;
  consumerId: string;
  chain: string[];
  attempts: import("./decider/types.js").DecisionAttempt[];
  /** The entry that routed; absent when the chain was exhausted. */
  routedBy?: string;
  label?: string;
  /** Multi decision: every chosen label, in returned order (may be empty). */
  labels?: string[];
  /** Multi decision: chosen routes, with the item count of fan-out routes. */
  routes?: Array<{ branch: string; itemCount?: number }>;
  /** Multi decision: why item expansion / the cap failed after routing. */
  routeError?: string;
}

/** A declared run-context key (change: flow-context-and-parent-asks). */
export interface ContextKeyDecl {
  name: string;
  type: "string" | "number" | "boolean" | "object" | "array";
  description?: string;
  default?: unknown;
}

/** One file change made through `edit` / `write`, recorded in the built-in `changes` key. */
export interface ChangeEntry {
  step: string;
  item?: number;
  path: string;
  patch: string;
}

export interface FlowConfig {
  name: string;
  description: string;
  max_concurrent?: number;
  task_required?: boolean; // Prompt user for task if no command args provided
  task_prompt?: string; // Custom prompt text (default: "Describe what you want <name> to do:")
  inputs?: Record<string, FlowInputDecl>; // Optional typed flow-input schema
  decision_agent?: string; // Agent for decision steps without their own agent:
  decider?: DeciderSpec; // Default decider chain for decision steps without their own
  ask?: boolean; // Default ask switch for agent / agent-decision / fork steps (change: flow-context-and-parent-asks)
  parent?: "required" | "optional"; // required → a detached start is declined before any step runs
  context?: ContextKeyDecl[]; // Declared run-context keys, read as ${{context.KEY}}
  steps: FlowStep[];
  source: string; // File path where this flow was discovered
}

// ---- Flow steps (discriminated union on `stepType`) -----------------------

/**
 * First-class node-type discriminator carried end-to-end on a node's lifecycle
 * events (started/complete), so observers and the dashboard pick a card
 * renderer for live AND replayed runs. Distinct from the dashboard
 * timeline-entry `kind` (`text | thinking | tool | error`).
 */
export type NodeKind =
  | "agent"
  | "fork"
  | "agent-decision"
  | "code"
  | "code-decision";

export type FlowStep =
  | AgentStep
  | CodeStep
  | CodeDecisionStep
  | ForkStep
  | AgentDecisionStep;

export interface AgentStep {
  stepType: "agent";
  id: string; // Step identifier (usually agent name)
  agent: string; // Agent name to dispatch
  task?: string; // Optional task override (template string)
  output?: string; // Output file
  inputs?: Record<string, string>; // Named inputs wired from template expressions
  blockedBy?: string[]; // Step IDs that must complete before this step runs
  on_error?: string; // Route to step ID on error (soft failure)
  ask?: boolean; // Ask switch: false → no ask_parent tool (change: flow-context-and-parent-asks)
  writes_context?: string[]; // Declared run-context keys this step may write
}

export interface ForkStep {
  stepType: "fork";
  id: string;
  question: string;
  options: string[];
  branches: Record<string, string>; // option -> step ID mapping
  allowCustom?: boolean;  // Appends "Other (describe)" option. Custom freetext routes through the fork's agent. Requires agent: field.
  multiSelect?: boolean;
  on_error?: string;      // Route to step ID when the fork gets no answer and its fallback is exhausted
  agent?: string;         // Decision agent (fallback, parent delegation, free text)
  task?: string;          // Context/task for the agent when auto-deciding
  decider?: DeciderSpec;  // Decider chain for the fallback / parent delegation / free text
  state?: Record<string, string>; // Template-expanded classifier state (default { task })
  branchMeans?: Record<string, string>; // label -> criterion, from the `{ to, means }` branch form
  /** Parent-attached runs: seconds until the question closes with `ask_default` (change: add-flow-parent-mailbox). */
  ask_timeout_s?: number;
  /** Option (or list of options for multiSelect): taken on timeout, and the first fallback. */
  ask_default?: string | string[];
  /** Ask switch: false → never asks, resolves through its fallback (change: flow-context-and-parent-asks). */
  ask?: boolean;
  /** Payload templates attached to the fork's question (name → template). */
  ask_context?: Record<string, string>;
}

export interface AgentDecisionStep {
  stepType: "agent-decision";
  id: string;
  ask?: boolean; // Ask switch (default false): true → the decision agent gets ask_parent
  writes_context?: string[]; // Declared run-context keys this step may write
  agent?: string; // Agent to dispatch for decision (default: flow decision_agent → flows.decisionAgent → flow-decision)
  task: string; // Task for the decision agent
  branches: Record<string, string>; // branch label -> step ID mapping
  max_iterations?: number; // Required only when a branch forms a backward (loop) edge
  on_error?: string; // Route to step ID when the decider chain is exhausted
  decider?: DeciderSpec; // Decider chain (default: flow decider → flows.decider → [agent])
  state?: Record<string, string>; // Template-expanded classifier state (default { task })
  branchMeans?: Record<string, string>; // label -> criterion, from the `{ to, means }` branch form
  multi?: boolean; // Zero or more branches (change: multi-route-decisions)
  branchFanout?: Record<string, BranchFanout>; // label -> fan-out declaration
}

export interface CodeStep {
  stepType: "code";
  id: string; // Step identifier (becomes default handler filename)
  target?: string; // Optional override handler path (default: .pi/flows/handlers/<flow>/<id>.ts)
  inputs?: Record<string, string>; // Named inputs wired from template expressions
  outputs?: Array<{ name: string }>; // Declared output names (strings only)
  blockedBy?: string[]; // Step IDs that must complete before this step runs
  on_error?: string; // Route to step ID on error (soft failure)
  timeout?: number; // Optional soft timeout in milliseconds
  writes_context?: string[]; // Declared run-context keys this step may write
}

/**
 * A `code-decision` node executes a TypeScript handler exactly like a `code`
 * node (same handler path convention, input wiring, execution context, soft
 * timeout, and soft/hard failure model) and additionally routes on a reserved
 * `branch` output resolved against `branches:`. A branch target may point
 * forward (decide/exit) or backward (loop), in which case `max_iterations` is
 * required. The reserved `branch` key MUST NOT be declared as a data output.
 */
export interface CodeDecisionStep {
  stepType: "code-decision";
  id: string;
  target?: string; // Optional override handler path
  inputs?: Record<string, string>; // Named inputs wired from template expressions
  outputs?: Array<{ name: string }>; // Declared DATA output names (strings only; never `branch`)
  branches: Record<string, string>; // branch label -> step ID mapping
  branchMeans?: Record<string, string>; // label -> description, from the `{ to, means }` branch form
  blockedBy?: string[]; // Step IDs that must complete before this step runs
  on_error?: string; // Route to step ID on a soft failure (handler error/timeout/missing branch)
  max_iterations?: number; // Required only when a branch forms a backward (loop) edge
  timeout?: number; // Optional soft timeout in milliseconds
  writes_context?: string[]; // Declared run-context keys this step may write
  multi?: boolean; // Zero or more branches (change: multi-route-decisions)
  branchFanout?: Record<string, BranchFanout>; // label -> fan-out declaration
}

// ---- Agent execution results ----------------------------------------------

export interface AgentResult {
  /** Run-context writes of this step, applied only if it completes (change: flow-context-and-parent-asks). */
  contextWrites?: Record<string, unknown>;
  /** File changes made through `edit` / `write` (fan-out aggregates carry the item index). */
  changes?: Array<{ path: string; patch: string; item?: number }>;
  success: boolean;
  output: string; // Raw full output text
  stderr: string; // Subprocess stderr (for diagnostics)
  exitCode: number | null; // Process exit code
  result: ParsedResult; // Parsed from <result> envelope
  toolCalls: ToolCallRecord[];
  duration: number; // ms
  tokens: { input: number; output: number };
  finishParams?: Record<string, any>; // Raw finish tool call args (if captured)
  typedOutputs?: Record<string, unknown>; // Extracted typed output values from declared agent/code outputs (real JSON types)
  /**
   * True when the step did not complete because the run was cancelled
   * mid-batch via AbortSignal. See change: fix-pi-flows-end-to-end (Group 3).
   */
  cancelled?: boolean;
  /**
   * Structural outcome classification (success | soft | hard). Set by
   * `classifyAgentOutcome`. The DAG scheduler routes on this, not on `success`.
   */
  outcome?: FailureOutcome;
  /** Failure detail when `outcome` is `soft` or `hard`. */
  failureInfo?: FailureInfo;
  /** Fan-out aggregate: per-instance results in input order. */
  items?: StepResultValue[];
}

export interface ToolCallRecord {
  toolName: string;
  input: any;
  output: any;
  duration: number;
  isError: boolean;
}

// ---- Parsed <result> XML envelope -----------------------------------------

export interface ParsedResult {
  status: "complete" | "error" | "blocked" | "unknown";
  files: ResultFile[];
  artifacts: string; // Raw XML string of <artifacts> block
  summary: string;
}

export interface ResultFile {
  path: string;
  action: "created" | "modified" | "read";
}

// ---- Enriched flow result (returned by runFlow) ---------------------------

/**
 * A step's stored result. `status`/`summary`/`fullOutput` are string meta;
 * `outputs` is the typed value channel (declared outputs in their real JSON
 * types) and the ONLY channel referenced for values. Template
 * `${{result.X.<name>}}` resolves against `outputs`; a whole-value code-node
 * input receives the typed value (change: flow-typed-io-and-run-state). The
 * legacy `artifacts`/`files` fields are removed; a produced path is a declared
 * `*_path` output.
 */
export interface StepResultValue {
  status: string;
  summary: string;
  fullOutput: string;
  outputs: Record<string, unknown>;
  /** Fan-out target: per-instance results in input order (`${{result.<t>.items}}`). */
  items?: StepResultValue[];
}

export interface FlowResult {
  lastResult: AgentResult;
  results: Record<string, StepResultValue>;
  forks: Record<string, { answer: string; notes?: string }>;
  flowName: string;
  stepCount: number;
  totalDuration: number; // wall-clock ms for entire flow
  // outcome — absent on legacy results. "rejected" is a DISPATCH rejection
  // (flow:run declined before a run started: unknown flow / already-running /
  // gate-blocked), distinct from "error" (a run that started and failed).
  status?: "success" | "error" | "aborted" | "rejected";
  runId?: string; // engine-minted run identity — absent on legacy results / dispatch rejections
  reason?: string; // human-readable cause — set on "rejected" (byte-identical to the command-path text)
  context?: Record<string, unknown>; // final run context incl. `changes` (change: flow-context-and-parent-asks)
}

// ---- Template context for variable expansion ------------------------------

export interface TemplateContext {
  task: string;
  inputs: Record<string, string>;
  results: Record<string, StepResultValue>;
  loopCounters?: Record<string, number>;
  loopMaxIterations?: Record<string, number>;
  /** Typed flow-level inputs, referenceable as `${{flow.input.<name>}}`. */
  flowInput?: Record<string, unknown>;
  /** Fan-out instance: `${{item}}`, `${{item.<field>}}`, `${{item_index}}`. */
  item?: { value: unknown; index: number };
  /** Run context: `${{context.KEY}}` (change: flow-context-and-parent-asks). */
  context?: Record<string, unknown>;
}

// ---- Persisted flow-event record ------------------------------------------

// Shape of the custom session entry (customType "flow-event") written via
// pi.appendEntry for each flow-run lifecycle event. This is the cross-repo
// contract the dashboard's replay path consumes to rebuild flow cards on
// reload. See openspec/changes/persist-flow-runs.
export interface FlowEventRecord {
  // Monotonic per session; replay orders by this to reproduce live ordering.
  seq: number;
  // The dashboard PROTOCOL event name (mapped), e.g. "flow_tool_call" — NOT
  // the raw "flow:*" channel name. Lets a consumer re-forward verbatim.
  eventType: string;
  // The exact payload the bridge would have forwarded for this event.
  data: unknown;
  // Identifies the originating flow run (disambiguates multiple runs in one
  // session; also the supersede key for any future terminal-collapse entry).
  flowRunId: string;
}

// ---- Code node context & handler type ---------------------------------

export interface CodeNodeContext {
  signal: AbortSignal; // Flow abort signal; handler should respect it
  cwd: string; // Project root
  logger: (msg: string) => void; // Logs to step card
  setSummary: (text: string) => void; // Sets step summary
  flowName: string; // Name of the containing flow
  stepId: string; // ID of this step
  task: string; // Overall flow task text
  /** Run context: `get` any declared key or `changes`; `set` only the step's writes_context keys. */
  context: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };
  /** The parent session: `ask` never rejects; `tell` is one-way (change: flow-context-and-parent-asks). */
  parent: {
    ask(spec: CodeAskSpec): Promise<CodeAskResult>;
    tell(text: string): boolean;
  };
}

/** A code node's question to the parent. Invalid arguments throw synchronously. */
export interface CodeAskSpec {
  question: string;
  options?: string[];
  multiSelect?: boolean;
  allowCustom?: boolean;
  /** Seconds until the question closes with `default` (needs `default` to return one). */
  timeoutS?: number;
  default?: string;
  /** Facts for the parent, shown in the question's context block. */
  context?: Record<string, unknown>;
  /** Abort to withdraw the question (resolves `{ via: "cancel" }`). */
  signal?: AbortSignal;
}

/** How a code node's question ended. */
export type CodeAskResult =
  | { via: "reply"; answer: string | string[]; notes?: string }
  | { via: "timeout"; answer?: string | string[] }
  | { via: "cancel" }
  | { via: "no-parent" };

/**
 * Generic handler type for code nodes.
 * Handler is the default export of a .ts module.
 * Input keys are always strings (template-expanded); output must match declared outputs.
 */
export type CodeNodeHandler<I = Record<string, unknown>, O = Record<string, unknown>> = (
  input: I,
  ctx: CodeNodeContext,
) => Promise<O>;

// ---- Validation diagnostic ------------------------------------------------

export interface Diagnostic {
  line: number;
  severity: "error" | "warning";
  message: string;
  suggestion?: string;
}
