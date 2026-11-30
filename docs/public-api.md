# Public API Reference

pi-flows exports its core types and functions from `pi-flows/extensions/flow-engine/index.js`. These are useful when building tools that run flows programmatically (CI integrations, test harnesses, custom commands) or when extending the dashboard.

---

## Import paths

```typescript
// Core engine: types, execution, discovery, parsing
import type {
  AgentConfig, FlowConfig, FlowResult, AgentResult,
  FlowStep, AgentStep, ForkStep,
  AgentDecisionStep, CodeStep, CodeDecisionStep,
  CodeNodeContext, CodeNodeHandler, CodeAskSpec, CodeAskResult,
  TemplateContext, SubagentEvent, ArchitectMeta, CardConfig,
  FlowRunOptions, FlowContext, FlowIOAdapter, FlowObserver,
} from "pi-flows/extensions/flow-engine/index.js";

import {
  spawnAgent, expandTemplateVariables,
  runFlow, FlowCancelledError,
  discoverAll, resolvePackageRoot,
  resolveModel,
  parseResult, hasArtifactElement,
  parseAgentFile, parseAgentString,
  parseFlowYamlFile, parseFlowYamlString,
  FlowManager, FlowHardError,
  classifyAgentOutcome, classifyThrownError, resolveRouteOutcome,
} from "pi-flows/extensions/flow-engine/index.js";

// Dashboard types
import type {
  WorkflowDefinition, WorkflowStage,
  AgentCardRenderer, CardStatus, CardData,
  DashboardMode, DetailEntry, DetailViewData,
  DetailScrollState, AgentDetailOverlayOptions,
  FlowPreviewOverlayOptions, BoxOptions,
} from "pi-flows/extensions/flow-dashboard/index.js";

import {
  registerWorkflow, resolveWorkflow,
  getCardRenderer, initCardTypes, registerMetric,
  AgentDashboard,
  renderBreadcrumb, renderDetailView,
  createDetailScrollState, moveUp, moveDown,
  toggleExpand, computeExpandedContentLines,
  createAgentDetailOverlay, createFlowPreviewOverlay,
  renderBox, padLine,
} from "pi-flows/extensions/flow-dashboard/index.js";
```

---

## Core Types

### `AgentConfig`

Parsed agent definition (from a `.md` file).

```typescript
interface AgentConfig {
  name:         string;
  description:  string;
  model?:       string;             // first declared ref, e.g. "claude-sonnet-4:high"; undefined when omitted
  modelRefs?:   string[];           // full ordered `model:` list ([] when omitted)
  thinking?:    string;             // "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
  tools:        string[];           // e.g., ["read", "grep", "bash"]
  skills?:      string[];           // e.g., ["my-backend-docs"]
  inputs?:      string[];           // declared input names
  outputs?:     Array<{ name: string; description?: string }>;
  systemPrompt: string;             // body of the .md file (template string)
  output?:      string;             // default output file
  interactive?: boolean;
  source:       string;             // absolute file path
  access?:      AccessRules;
  card?:        CardConfig;
  architect?:   ArchitectMeta;
}

interface AccessRules {
  read?:  string[];            // glob patterns for allowed reads
  write?: string[];            // glob patterns for allowed writes
  bash?:  { deny: string[] };  // command patterns to block
}
```

---

### `FlowConfig`

Parsed flow definition (from a `.yaml` file).

```typescript
interface FlowConfig {
  name:           string;
  description:    string;
  max_concurrent?: number;      // parallel agent cap (default: 4)
  task_required?:  boolean;
  task_prompt?:    string;
  ask?:            boolean;      // default ask switch for agent / agent-decision / fork steps
  context?:        ContextKeyDecl[];  // declared run-context keys, read as ${{context.KEY}}
  steps:           FlowStep[];
  source:          string;       // absolute file path
}

// One declared run-context key (see flows.md → Run Context)
interface ContextKeyDecl {
  name:         string;          // JavaScript identifier; not `changes` (reserved)
  type:         "string" | "number" | "boolean" | "object" | "array";  // default "string"
  description?: string;
  default?:     unknown;         // must match `type`
}

// One entry of the built-in, read-only `changes` context key
interface ChangeEntry {
  step:  string;
  item?: number;                 // fan-out instance index
  path:  string;
  patch: string;                 // unified patch, capped at flows.contextValueMaxBytes
}
```

---

### `FlowStep` (discriminated union)

```typescript
type FlowStep =
  | AgentStep
  | ForkStep
  | AgentDecisionStep
  | CodeStep
  | CodeDecisionStep;

interface AgentStep {
  stepType:    "agent";
  id:          string;
  agent:       string;
  task?:       string;
  output?:     string;
  reads?:      string[];
  inputs?:     Record<string, string>;   // key → template expression
  blockedBy?:  string[];
  on_error?:   string;
  ask?:        boolean;                  // ask switch (default: flow ask, else true)
  writes_context?: string[];             // declared context keys this step may write
}

interface ForkStep {
  stepType:    "fork";
  id:          string;
  question:    string;
  options:     string[];
  branches:    Record<string, string>;   // option text → step ID
  allowCustom?: boolean;
  multiSelect?: boolean;
  agent?:      string;
  task?:       string;
  ask?:           boolean;             // ask switch (default: flow ask, else true); false → always the fallback
  ask_timeout_s?: number;              // parent-attached runs: 1..86400, requires ask_default
  ask_default?:   string | string[];   // first fallback: no ask or timeout (list only with multiSelect)
}

interface AgentDecisionStep {
  stepType: "agent-decision";
  id:       string;
  agent:    string;
  task:     string;
  branches: Record<string, string>;   // branch name → step ID
  max_iterations?: number;             // required when a branch loops backward
  multi?:    boolean;                  // choose zero or more branches
  ask?:      boolean;                  // ask switch (default: flow ask, else false)
  writes_context?: string[];           // declared context keys this step may write
  branchFanout?: Record<string, BranchFanout>;  // branch label → fan-out declaration
}

interface CodeStep {
  stepType:    "code";
  id:          string;
  inputs?:     Record<string, string>;    // key → template expression
  outputs?:    Array<{ name: string }>;  // declared output names
  target?:     string;                    // overrides handler file path
  blockedBy?:  string[];
  on_error?:   string;
  timeout?:    number;                    // soft deadline — milliseconds
  writes_context?: string[];              // declared context keys this step may write
}

interface CodeDecisionStep {
  stepType:    "code-decision";
  id:          string;
  inputs?:     Record<string, string>;    // key → template expression
  outputs?:    Array<{ name: string }>;  // declared DATA output names (never `branch`)
  branches:    Record<string, string>;    // branch name → step ID
  target?:     string;                    // overrides handler file path
  blockedBy?:  string[];
  max_iterations?: number;                // required when a branch loops backward
  timeout?:    number;                    // soft deadline — milliseconds
  multi?:      boolean;                   // choose zero or more branches
  writes_context?: string[];              // declared context keys this step may write
  branchFanout?: Record<string, BranchFanout>;  // branch label → fan-out declaration
}

// Fan-out branch: `for_each` is a template, or "dynamic" (items from a code route).
interface BranchFanout {
  for_each:   string;
  max_items?: number;    // default 50, allowed 1–1000
}
```

See [flows.md → Multi-Route Decisions](./flows.md#multi-route-decisions).

---

### `AgentResult`

Result of running a single agent step.

```typescript
interface AgentResult {
  success:       boolean;
  output:        string;             // full raw output text
  stderr:        string;             // subprocess stderr
  exitCode:      number | null;
  result:        ParsedResult;       // parsed from finish tool call
  toolCalls:     ToolCallRecord[];
  duration:      number;             // milliseconds
  tokens:        { input: number; output: number };
  finishParams?: Record<string, any>; // raw finish tool call parameters
  typedOutputs?: Record<string, unknown>; // declared outputs in their real JSON types
  outcome?:      FailureOutcome;       // structural failure classification
  failureInfo?:  FailureInfo;          // present on soft/hard failures
}

interface ParsedResult {
  status:    "complete" | "error" | "blocked" | "unknown";
  summary:   string;
  outputs:   Record<string, unknown>;   // declared outputs in their real JSON types
}

interface ToolCallRecord {
  toolName:  string;
  input:     any;
  output:    any;
  duration:  number;   // milliseconds
  isError:   boolean;
}
```

---

### `FailureOutcome`

The three terminal outcomes a node can resolve to.

```typescript
type FailureOutcome = "success" | "soft" | "hard";
```

- `success` — falls through to the next step in file order.
- `soft` — recoverable; routes to `on_error`, or hard-fails the flow if no `on_error` is declared.
- `hard` — unrecoverable; aborts in-flight steps, skips pending steps, and ends the flow with status `error`.

See [flows.md → Failure Modes](./flows.md#failure-modes) for the full routing model.

---

### `FailureInfo`

Detail attached to a non-success outcome.

```typescript
interface FailureInfo {
  outcome: "soft" | "hard";
  message: string;   // surfaced in the flow result on a hard fail
  source:  string;   // step ID / origin of the failure
}
```

---

### `FlowResult`

Result of running a complete flow.

```typescript
interface FlowResult {
  lastResult:    AgentResult;
  results:       Record<string, StepResultEntry>;  // step ID → result
  forks:         Record<string, { answer: string; notes?: string }>;
  flowName:      string;
  stepCount:     number;
  totalDuration: number;    // wall-clock milliseconds
  status?:       "success" | "error" | "aborted" | "rejected";
  runId?:        string;    // engine-minted run identity
  reason?:       string;    // human-readable cause; set when status is "rejected"
  context?:      Record<string, unknown>;  // final run context (declared keys + built-in `changes`)
}
```

On a **hard** failure, `status` is `"error"` and the reason is carried in `lastResult` (its `failureInfo.message`).

`runId` is the identity minted once per run by `FlowManager.start()` and carried on every live `flow:*` event of that run. It is absent on legacy results and on dispatch rejections.

`status: "rejected"` marks a **dispatch that never started a flow** — distinct from `"error"`, which means a run started and failed. On a rejection, `reason` carries the human-readable cause, `results` is omitted, and there is no `runId`. See [events-api.md → `flow:run`](events-api.md#flowrun).

```typescript

interface StepResultEntry {
  fullOutput:  string;
  status:      string;      // "complete" | "error" | "blocked" | "aborted" | "skipped"
  summary:     string;
  outputs:     Record<string, unknown>;   // declared outputs in their real JSON types
  items?:      StepResultEntry[];          // fan-out target: per-item results in input order
}
```

In `extensions/flow-engine/types.ts` this shape is `StepResultValue`.

---

### `TemplateContext`

Context object passed to `expandTemplateVariables`.

```typescript
interface TemplateContext {
  task:    string;
  inputs:  Record<string, string>;
  results: Record<string, {
    fullOutput:  string;
    status:      string;
    summary:     string;
    outputs:     Record<string, unknown>;  // declared outputs in their real JSON types
  }>;
  loopCounters?:     Record<string, number>;
  loopMaxIterations?: Record<string, number>;
  flowInput?:        Record<string, unknown>;      // ${{flow.input.<name>}}
  item?:             { value: unknown; index: number };  // fan-out instance: ${{item}}, ${{item_index}}
}
```

---

### Multi-route types

Types added for [multi-route decisions](./flows.md#multi-route-decisions).

```typescript
// Identity of a fan-out instance, passed to per-agent callbacks.
interface ItemRef {
  index: number;   // 0-based
  count: number;
}

// Extra context on agent lifecycle callbacks.
interface AgentStartedExtra {
  nodeKind?:  NodeKind;
  target?:    string;
  modelFallback?: ModelFallbackInfo;
  itemIndex?: number;   // fan-out instance only
  itemCount?: number;
}

// Payload of `flow:decision` and `onDecision`.
interface DecisionEvent {
  flowName:   string;
  stepId:     string;
  nodeKind:   NodeKind;
  consumerId: string;
  chain:      string[];
  attempts:   DecisionAttempt[];
  routedBy?:  string;
  label?:     string;      // multi: first chosen label, absent when none
  labels?:    string[];    // multi: chosen labels in order (may be empty)
  routes?:    Array<{ branch: string; itemCount?: number }>;
  routeError?: string;     // multi: item expansion / max_items failed
}
```

See [events-api.md → `flow:decision`](./events-api.md#flowdecision).

---

### `CardConfig`

Agent card display configuration (from agent frontmatter).

```typescript
interface CardConfig {
  label?:  string;   // display name in the card header
  metric?: string;   // metric renderer name
  role?:   string;   // role label
}
```

---

### `ArchitectMeta`

Architect-facing metadata (from agent frontmatter).

```typescript
interface ArchitectMeta {
  use_when?:   string;
  produces?:   string;
  depends_on?: string;
  domain?:     string;
}
```

---

### `SubagentEvent`

Events emitted during agent execution (for streaming observers).

```typescript
type SubagentEventType = "started" | "complete" | "tool_call" | "tool_result";

interface SubagentEvent {
  type:       SubagentEventType;
  agentName:  string;
  flowName?:  string;
  stepId?:    string;
  timestamp:  number;
  data:       any;
}
```

---

### `FlowRunOptions`

Options for `runFlow()`.

```typescript
interface FlowRunOptions {
  flow:                FlowConfig;
  task:                string;
  cwd:                 string;
  modelRegistry?:      any;
  modelRuntime?:       any;
  extraAgentExtensions?: any[];
  extraCustomTools?:   any[];
  getModelRole?:       (role: string) => string | undefined;
  getAgent:            (name: string) => AgentConfig | undefined;
  getSkill?:           (name: string) => Skill | undefined;
  askUser:             (question: string, type: string, options?: string[], extra?: any)
                         => Promise<{ answer: string | string[]; notes?: string }>;  // list for multi-select
  // Parent-attached run: questions go to the parent session. Absent → detached.
  parent?:             { runId: string; ask: (spec: QuestionSpec, signal?: AbortSignal) => Promise<QuestionResult> };
  // Callbacks
  onAgentStarted?:     (agentName: string, stepId: string, resolvedModel?: string, extra?: AgentStartedExtra) => void;
  onAgentComplete?:    (agentName: string, stepId: string, result: AgentResult,
                         extra?: { nodeKind?: NodeKind; target?: string; itemIndex?: number; itemCount?: number }) => void;
  // `item` is set for a fan-out instance
  onToolCall?:         (agentName: string, stepId: string, toolName: string, input: any, item?: ItemRef) => void;
  onToolResult?:       (agentName: string, stepId: string, toolName: string, output: any, isError: boolean, item?: ItemRef) => void;
  onAssistantText?:    (agentName: string, stepId: string, text: string, item?: ItemRef) => void;
  onThinkingText?:     (agentName: string, stepId: string, text: string, item?: ItemRef) => void;
  onExtensionUIRequest?: (agentName: string, request: any, respond: (response: any) => void,
                         meta?: { stepId: string; item?: ItemRef }) => void;
  onLoopIteration?:    (stepId: string, iteration: number, maxIterations: number, loopTarget?: string) => void;
  onAutoDecision?:     (forkId: string, agentName: string, chosenBranch: string, targetStepId: string) => void;
  onContextWrite?:     (stepId: string, key: string, value: unknown) => void;  // one per applied run-context write
  onNotify?:           (message: string) => void;
  questionContextMaxBytes?: number;         // cap of a question's rendered context text (default 8192)
  signal?:             AbortSignal;
}
```

**`parent`** — set by `FlowManager` only for parent-attached runs. With it, steps whose effective `ask` is `true` ask through `parent.ask`: forks, the `ask_parent` tool of `agent` / `agent-decision` steps, and those agents' extension prompts (`ctx.ui.*`). Fork deciders never get `ask_parent`. Without it (a plain `runFlow` call) the run is detached and opens no questions: forks resolve through their fallback (`ask_default`, else the decider chain, else `on_error` or a hard failure naming the fork — see [flows.md → Fork fallback](flows.md#fork-fallback)), agents get no `ask_parent`, and extension prompts resolve cancelled. `askUser` is never consulted for forks. `QuestionSpec` / `QuestionResult` are defined in `extensions/flow-engine/flow-mailbox.ts` (not re-exported from `index.js`):

```typescript
interface QuestionSpec {
  stepId:       string;
  agent:        string;
  item?:        ItemRef;                  // fan-out instance
  kind:         "agent" | "extension" | "fork" | "code";
  question:     string;
  options?:     string[];
  multiSelect?: boolean;
  allowCustom?: boolean;
  canDecide?:   boolean;                  // fork: delegation to its decider offered
  timeoutS?:    number;
  default?:     string | string[];
  payload?:     Record<string, unknown>;  // the asker's own context; folded into `context`
  context?:     QuestionContext;          // built by the engine when the question opens
}

// Defined in extensions/flow-engine/question-context.ts (not re-exported from index.js)
interface QuestionContext {
  flow:      string;
  step:      string;
  values:    Record<string, unknown>;     // declared run-context values when the question opened
  changes:   Array<{ step: string; item?: number; path: string; added: number; removed: number }>;  // no patches
  upstream:  Record<string, string>;      // completed step ordered before the asker → its summary
  payload?:  Record<string, unknown>;     // ask_parent `context`, fork `ask_context:`
  text:      string;                      // rendered block, capped at questionContextMaxBytes
}

type QuestionResult =
  | { via: "reply"; answer: string | string[]; notes?: string; decide?: boolean }
  | { via: "timeout"; answer?: string | string[] }
  | { via: "cancel" };

interface OpenQuestion extends QuestionSpec {
  question_id: string;                    // "q-" + 12 hex chars
  runId:       string;
  expiresAt?:  number;                    // epoch ms; with timeoutS set to the effective timeout (incl. flows.askTimeoutS); both omitted when none
}
```

---

### `FlowContext`

Internal context passed through flow execution (available in `FlowRunOptions` callbacks via closure).

```typescript
interface FlowContext {
  task:                string;
  results:             Record<string, StepResultEntry>;
  forks:               Record<string, { answer: string; notes?: string }>;
  loopCounters:        Record<string, number>;
  loopMaxIterations:   Record<string, number>;
  steps:               FlowStep[];
}
```

---

### `FlowIOAdapter` and `FlowObserver`

Extension points for the `FlowManager`.

```typescript
interface FlowIOAdapter {
  askUser(question: string, type: "select" | "confirm" | "input" | "multiselect",
          options?: string[], extra?: AskUserExtra): Promise<AskUserResult>;  // AskUserResult.answer: string | string[]
  handleExtensionUIRequest(agentName: string, request: { id: string; method: string; [key: string]: any },
                           respond: (response: any) => void): void;
  onFlowStart?(): void;
  onFlowEnd?(): void;
  notify?(message: string): void;
}

interface FlowObserver {
  onFlowStarted?(runId: string, flowName: string, flow: FlowConfig, task: string): void;
  onAgentStarted?(agentName: string, stepId: string, config?: AgentConfig, resolvedModel?: string, extra?: AgentStartedExtra): void;
  onAgentComplete?(agentName: string, stepId: string, result: AgentResult,
                   extra?: { nodeKind?: NodeKind; target?: string; itemIndex?: number; itemCount?: number }): void;
  // `item` identifies a fan-out instance
  onAssistantText?(agentName: string, stepId: string, text: string, item?: ItemRef): void;
  onThinkingText?(agentName: string, stepId: string, text: string, item?: ItemRef): void;
  onToolCall?(agentName: string, stepId: string, toolName: string, input: any, item?: ItemRef): void;
  onToolResult?(agentName: string, stepId: string, toolName: string, output: any, isError: boolean, item?: ItemRef): void;
  onLoopIteration?(stepId: string, iteration: number, maxIterations: number, loopTarget?: string): void;
  onAutoDecision?(forkId: string, agentName: string, chosenBranch: string, targetStepId: string): void;
  onContextWrite?(stepId: string, key: string, value: unknown): void;  // one per applied run-context write
  onFlowComplete?(result: FlowResult): void;
  onQuestion?(question: OpenQuestion): void;                                   // parent-attached run opened a question
  onAnswer?(question: OpenQuestion, via: "reply" | "timeout" | "cancel",
            result?: QuestionResult): void;                                    // it closed; result = close result
}
```

The only adapter is `HeadlessFlowIOAdapter(ui?)` (`flow-io-tui.ts`, not re-exported from `index.js`): `askUser` returns the first option (forks never call it — they resolve through their [fallback](flows.md#fork-fallback)), extension UI requests resolve cancelled, and `notify` forwards to `ui.notify` when a `ui` is given. Flows never open a human dialog; the former `TuiFlowIOAdapter` / `AskUserQueue` were removed.

---

## Core Functions

### `runFlow(options)`

Execute a flow to completion. Returns a `FlowResult`.

```typescript
async function runFlow(options: FlowRunOptions): Promise<FlowResult>
```

```typescript
import { runFlow, parseFlowYamlFile, parseAgentFile, discoverAll } from "pi-flows/extensions/flow-engine/index.js";

const { agents, flows } = discoverAll(pkgRoot, projectRoot);

const result = await runFlow({
  flow:     flows.get("my-flow")!,
  task:     "Implement the login feature",
  cwd:      process.cwd(),
  getAgent: (name) => agents.get(name),
  askUser:  async (question, type, options) => {
    // Detached run: answer fork prompts (no `parent` → nothing asks a parent)
    console.log(question);
    return { answer: options?.[0] ?? "yes" };
  },
  onAgentComplete: (agentName, _stepId, result) => {
    console.log(`[${agentName}] done: ${result.result.summary}`);
  },
});

console.log(`Flow "${result.flowName}" finished in ${result.totalDuration}ms`);
```

Throws `FlowCancelledError` if `askUser` resolves with cancellation. Re-throws other errors.

---

### `spawnAgent(options)`

Run a single agent session. Lower-level than `runFlow`.

```typescript
async function spawnAgent(options: SpawnOptions): Promise<AgentResult>
```

`SpawnOptions` includes: `agent`, `task`, `templateContext`, `skills` (resolved pi `Skill[]` advertised via `formatSkillsForPrompt`), `cwd`, `modelRegistry`, `modelRuntime`, `extraAgentExtensions`, `extraCustomTools`, and streaming callbacks.

---

### `expandTemplateVariables(template, ctx)`

Expand `${{...}}` expressions in a template string.

```typescript
function expandTemplateVariables(template: string, ctx: TemplateContext): string
```

```typescript
import { expandTemplateVariables } from "pi-flows/extensions/flow-engine/index.js";

const expanded = expandTemplateVariables(
  "Implement: ${{task}}\nContext: ${{input.research}}",
  {
    task: "Add OAuth",
    inputs: { research: "OAuth requires..." },
    results: {},
  }
);
// → "Implement: Add OAuth\nContext: OAuth requires..."
```

---

### `discoverAll(packageRoot, projectRoot, extraAgentsDirs?, extraFlowsDirs?)`

Discover agents and flows from all registered directories.

```typescript
function discoverAll(
  packageRoot: string,
  projectRoot: string,
  extraAgentsDirs?: string[],
  extraFlowsDirs?: string[],
): DiscoveryResult

interface DiscoveryResult {
  agents:   Map<string, AgentConfig>;
  flows:    Map<string, FlowConfig>;
  warnings: string[];
}
```

Discovery priority (highest wins on name collision):
1. Project-local (`.pi/flows/`)
2. `extraAgentsDirs` / `extraFlowsDirs` (registration order)
3. pi-flows package built-ins

---

### `resolvePackageRoot(importMetaUrl)`

Resolve the package root from a module's `import.meta.url`. Assumes the calling module is two directories below the root.

```typescript
function resolvePackageRoot(importMetaUrl: string): string

// Usage in an extension:
const pkgRoot = resolvePackageRoot(import.meta.url);
// → /home/user/my-package
```

---

### `resolveModel(modelRef, thinking?, getModelRole?)`

Resolve a model reference string to a concrete model ID and thinking level.

```typescript
function resolveModel(
  modelRef:     string,
  thinking?:    string,
  getModelRole?: (role: string) => string | undefined,
): { modelId: string; thinking?: string }
```

```typescript
resolveModel("claude-sonnet-4:high");
// → { modelId: "claude-sonnet-4", thinking: "high" }

resolveModel("claude-haiku-3");
// → { modelId: "claude-haiku-3", thinking: undefined }
```

---

### `parseAgentFile(filePath)` / `parseAgentString(content, source)`

Parse an agent `.md` file.

```typescript
function parseAgentFile(filePath: string): AgentConfig
function parseAgentString(content: string, source: string): AgentConfig
```

Throws if required frontmatter fields (`name`, `description`, `model`) are missing.

---

### `parseFlowYamlFile(filePath)` / `parseFlowYamlString(content, source)`

Parse a flow `.yaml` file.

```typescript
function parseFlowYamlFile(filePath: string): FlowConfig
function parseFlowYamlString(content: string, source: string): FlowConfig
```

Throws if required fields (`name`, `description`, `steps`) are missing or the YAML is malformed.

---

### `parseResult(output)` / `hasArtifactElement(output)`

Parse the structured result from an agent's raw output text (legacy XML envelope format).

```typescript
function parseResult(output: string): ParsedResult
function hasArtifactElement(output: string): boolean
```

These are used internally by the engine. You typically don't need them directly — `AgentResult.result` is already parsed.

---

### `CodeNodeContext`

Context object passed as the second argument to every code-step handler. Exported from the package entrypoint.

```typescript
interface CodeNodeContext {
  /** Cooperative cancellation signal. Aborted when the step’s `timeout` expires or the flow is cancelled. */
  signal:      AbortSignal;
  /** Absolute path to the project root (same as `cwd` in `FlowRunOptions`). */
  cwd:         string;
  /** Stream a message to the step’s card in real time. */
  logger:      (msg: string) => void;
  /** Set the step’s summary text (becomes `${{result.id.summary}}` downstream). */
  setSummary:  (text: string) => void;
  /** Name of the running flow. */
  flowName:    string;
  /** The step’s `id` field. */
  stepId:      string;
  /** The task string passed when the flow was invoked. */
  task:        string;
  /** Run context. `get`: any declared key or `changes`, including this node's unapplied writes.
   *  `set`: only the step's `writes_context` keys, value of the declared type; otherwise throws.
   *  Writes are buffered and applied only when the node completes. */
  context: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };
  /** The parent session. */
  parent: {
    /** Throws synchronously on invalid arguments; the promise never rejects. */
    ask(spec: CodeAskSpec): Promise<CodeAskResult>;
    /** One-way message; true when delivered (attached run), false when detached. */
    tell(text: string): boolean;
  };
}

/** A code node's question to the parent (same argument rules as `ask_parent`). */
interface CodeAskSpec {
  question:     string;                     // required, non-empty
  options?:     string[];
  multiSelect?: boolean;
  allowCustom?: boolean;
  timeoutS?:    number;                     // integer 1..86400; default flows.askTimeoutS
  default?:     string;                     // needs timeoutS; an option unless allowCustom
  context?:     Record<string, unknown>;    // payload of the question's context block
  signal?:      AbortSignal;                // abort → question withdrawn, resolves "cancel"
}

type CodeAskResult =
  | { via: "reply"; answer: string | string[]; notes?: string }
  | { via: "timeout"; answer?: string | string[] }   // answer = default, if any
  | { via: "cancel" }                                // signal, node abort/timeout, run end
  | { via: "no-parent" };                            // detached run: at once, no question
```

`CodeNodeContext`, `CodeAskSpec` and `CodeAskResult` are exported from the package entrypoint. The question's kind is `"code"`; code nodes have no `ask` switch. See [flows.md → Run context and the parent in code nodes](flows.md#run-context-and-the-parent-in-code-nodes).

```typescript
import type { CodeNodeContext } from "@blackbelt-technology/pi-flows";

export default async function (input: { invoice: string }, ctx: CodeNodeContext) {
  ctx.logger("validating...");
  if (ctx.signal.aborted) throw new Error("cancelled");
  const r = await ctx.parent.ask({ question: "Post to NAV?", options: ["yes", "no"], timeoutS: 300, default: "no" });
  ctx.context.set("posted", r.via === "reply" && r.answer === "yes");  // writes_context: [posted]
  ctx.setSummary("Validation complete");
  return { valid: "true" };
}
```

---

### `CodeNodeHandler`

Helper type for declaring a typed code-step handler. The generic parameters `I` (input shape) and `O` (output shape) match the step’s `inputs` and `outputs` declarations.

```typescript
type CodeNodeHandler<I = Record<string, unknown>, O = Record<string, unknown>> =
  (input: I, ctx: CodeNodeContext) => Promise<O>;
```

```typescript
import type { CodeNodeContext, CodeNodeHandler } from "@blackbelt-technology/pi-flows";

interface Input  { invoice: string }
interface Output { valid: string; nav_record: string }

const handler: CodeNodeHandler<Input, Output> = async (input, ctx) => {
  return { valid: "true", nav_record: "..." };
};

export default handler;
```

---

### `FlowHardError`

A marker error class. Throw it from a code step (or any extension node) to force an **unconditional hard failure** that halts the flow regardless of any `on_error` target. A plain `throw` (any other `Error`) is treated as a recoverable **soft** failure.

```typescript
class FlowHardError extends Error {
  constructor(message: string);
}
```

```typescript
import { FlowHardError } from "@blackbelt-technology/pi-flows";
// or from the internal path:
import { FlowHardError } from "pi-flows/extensions/flow-engine/index.js";

// Soft failure — routes to on_error (or hard-fails if none declared):
throw new Error("validation failed");

// Hard failure — stops the whole flow immediately:
if (!apiKey) {
  throw new FlowHardError("Missing API key; provider unusable for the rest of the flow");
}
```

See [flows.md → Failure Modes](./flows.md#failure-modes) for the full routing model.

---

### Outcome classification helpers

The engine uses these to resolve a node's `FailureOutcome`. They are exported for tooling and tests.

| Function | Description |
|----------|-------------|
| `classifyAgentOutcome(finishParams, lastApiError)` | Classifies an agent end state into `success` / `soft` / `hard` from its `finish` params and any terminal API error. |
| `classifyThrownError(err)` | Classifies a thrown error: `FlowHardError` → `hard`, any other `Error` → `soft`. |
| `resolveRouteOutcome(result, onError)` | Resolves the effective route for a result: a `soft` failure with no `onError` target escalates to `hard`. |

---

## `FlowManager` class

High-level orchestrator for running flows with I/O adapters and observers.

```typescript
class FlowManager {
  constructor(
    config:    FlowManagerConfig,
    ioAdapter: FlowIOAdapter,
    observers: FlowObserver[],
  );

  get isRunning(): boolean;
  get activeFlowName(): string | null;
  get activeRunId(): string | null;
  get activeRunAttached(): boolean;
  readonly mailbox: FlowMailbox;          // questions of parent-attached runs

  setIOAdapter(adapter: FlowIOAdapter): void;
  addObserver(observer: FlowObserver): void;
  insertObserver(observer: FlowObserver): void;

  abort(): void;                          // also closes the run's open questions
  start(options: {
    flow: FlowConfig; flowName: string; task: string;
    flowInput?: Record<string, unknown>;
    attached?: boolean;                   // parent-attached: questions go to the parent's mailbox
  }): Promise<{ runId: string }>;
  askSession(questionId?: string): string[]; // post open questions (or one) as flow:ask messages; returns posted ids
}

interface FlowManagerConfig {
  getAgents:              () => Map<string, AgentConfig>;
  getModelRole:           () => ((role: string) => string | undefined) | undefined;
  getProjectRoot:         () => string;
  getPkgRoot:             () => string;
  getModelRegistry:       () => any;
  getModelRuntime:        () => any;
  getExtraAgentExtensions: () => any[];
  getExtensionTools:      () => any[];
  getSkill:               (name: string) => Skill | undefined;
}
```

`start` with `attached: true` hands the engine `FlowRunOptions.parent` bound to `mailbox`. When the run settles, its open questions close (`via: "cancel"`) and its outcome is recorded for the parent **before** observers get `onFlowComplete`. Nothing is posted into the parent session automatically: questions, `tell` notes and the outcome stay in the mailbox until the parent reads them with `flow_control`. `askSession(questionId?)` (person-triggered: `flow:ask-session` event, `/flows:ask-session` command) posts every open question, or only the named one, as one visible `flow:ask` message each (`deliverAs: "followUp"`, `triggerTurn: true`) and returns the posted ids. `FlowMailbox` (`flow-mailbox.ts`, not re-exported from `index.js`; `new FlowMailbox(hooks?, opts?)` with `opts.defaultTimeoutS`; `MailboxHooks { onQuestion?(q); onAnswer?(q, via, result?) }`) backs the `flow_control` tool: `ask(runId, spec, signal)`, `reply(input)`, `wait({ timeoutS, signal })` (its `WaitResult` carries `notes: FlowNote[]`), `open()`, `unseenNotes(): FlowNote[]` (read-only), getter `lastOutcome: RunOutcome | null`, `closeRun(runId)`. Notes reset on `startRun`.

---

## Dashboard Types

### `WorkflowDefinition` / `WorkflowStage`

```typescript
interface WorkflowDefinition {
  id:     string;
  stages: WorkflowStage[];
}

interface WorkflowStage {
  name:      string;    // display name in breadcrumb
  flows:     string[];  // flow names that map to this stage
  detailFn?: (ctx: any) => string;  // dynamic detail text
}
```

### `AgentCardRenderer`

```typescript
interface AgentCardRenderer {
  onToolCall(toolName: string, input: any): void;
  onToolResult(toolName: string, output: any): void;
  onComplete(result: AgentResult): void;
  renderMetric(width: number): string;
}
```

### `CardData`

```typescript
interface CardData {
  agentName:  string;
  status:     CardStatus;   // "pending" | "running" | "complete" | "error" | "blocked"
  stepId?:    string;
  startTime?: number;
  endTime?:   number;
  renderer:   AgentCardRenderer;
  result?:    AgentResult;
}

type CardStatus = "pending" | "running" | "complete" | "error" | "blocked";
```

### Dashboard functions

| Function | Description |
|----------|-------------|
| `registerWorkflow(def)` | Register a `WorkflowDefinition` in the registry. |
| `resolveWorkflow(flowName)` | Look up the workflow and stage index for a given flow name. |
| `getCardRenderer(name)` | Get the registered renderer factory for a card metric name. |
| `initCardTypes()` | Initialize built-in metric renderers (default, files, tests). |
| `registerMetric(name, factory)` | Register a custom metric renderer factory. |
| `renderBreadcrumb(workflow, stageIndex, width, theme)` | Render the pipeline breadcrumb to a string. |
| `renderBox(content, options)` | Render a TUI box with border and title. |
