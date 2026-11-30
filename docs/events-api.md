# Events API Reference

pi-flows communicates with extensions through a typed event bus exposed on `pi.events`. Every interaction — registering content, observing a running flow, and querying state — is mediated by named `flow:*` events.

---

## How the event bus works

```typescript
// Listen (subscribe)
const unsub = pi.events.on("flow:complete", (data: FlowResult) => { ... });
unsub(); // unsubscribe

// Emit (fire-and-forget)
pi.events.emit("flow:notify", { message: "Done!", level: "info" });

// Query pattern (synchronous mutation of the data object)
const query = { agents: undefined as any };
pi.events.emit("flow:get-agents", query);
const agents: Map<string, AgentConfig> = query.agents;
```

The **query pattern** (mutation of the data object) is used when the caller needs an immediate synchronous answer from pi-flows. The listener mutates the payload object in-place and returns.

---

## Category 1 — Registration (you → pi-flows)

Emit these events during your extension's `activate()` to register content with pi-flows.

### `flow:register-agents-dir`

Register a directory of agent `.md` files. Triggers an immediate re-discovery scan.

```typescript
pi.events.emit("flow:register-agents-dir", { dir: "/abs/path/to/agents" });
```

**Payload:**
```typescript
{ dir: string }  // Absolute path to directory containing *.md agent files
```

Re-discovery overwrites agents with the same `name` field — later registrations win.

---

### `flow:unregister-agents-dir`

Unregister a previously registered agents directory.

```typescript
pi.events.emit("flow:unregister-agents-dir", { dir: "/abs/path/to/agents" });
```

**Payload:** `{ dir: string }`

---

### `flow:register-flows-dir`

Register a directory of flow `.yaml` files. Triggers re-discovery and registers any new flows as slash-commands.

```typescript
pi.events.emit("flow:register-flows-dir", { dir: "/abs/path/to/flows" });
```

**Payload:** `{ dir: string }`

Flow names are derived from the filesystem path relative to the registered root:
- `flows/research.yaml` → `research`
- `flows/judo/research.yaml` → `judo:research`

Maximum nesting depth: one subfolder. Files nested two or more levels deep are skipped with a warning.

---

### `flow:unregister-flows-dir`

Unregister a previously registered flows directory.

```typescript
pi.events.emit("flow:unregister-flows-dir", { dir: "/abs/path/to/flows" });
```

**Payload:** `{ dir: string }`

---

### `flow:register-skills-dir`

Register a directory of skill bundles. Each subdirectory must contain a `SKILL.md` index file.

```typescript
pi.events.emit("flow:register-skills-dir", { dir: "/abs/path/to/skills" });
```

**Payload:** `{ dir: string }`

Skills registered here are resolvable by name when an agent declares them in `skills:`; they are advertised in the agent's prompt and read on demand with `read`. See [flow-authoring.md](flow-authoring.md) for skill directory format.

---

### `flow:register-agent-extension`

Inject an extension into every spawned agent subprocess. Use this to add guards, provider middleware, or custom tools to all subagent sessions.

```typescript
// Option A: factory function (in-process, preferred)
pi.events.emit("flow:register-agent-extension", {
  factory: async (piApi: ExtensionAPI) => {
    piApi.on("tool_call", (event: any) => {
      if (event.toolName === "bash" && event.params?.command?.startsWith("rm -rf")) {
        return { block: true, reason: "rm -rf not allowed" };
      }
    });
  },
});

// Option B: path to a TypeScript/JS file (loaded via dynamic import)
pi.events.emit("flow:register-agent-extension", {
  path: join(pkgRoot, "extensions", "my-guard.ts"),
});
```

**Payload:**
```typescript
{
  factory?: (pi: ExtensionAPI) => void | Promise<void>;  // in-process factory
  path?: string;   // path to an extension module file
}
```

Exactly one of `factory` or `path` must be set. Factories are preferred for performance (no module load overhead). Extensions registered here run in every spawned agent session — keep them lightweight.

> **Note:** `flow:register-guard-extension` is a deprecated alias for this event; prefer `flow:register-agent-extension`.

---

### `flow:register-gate`

Register a precondition gate that blocks named flows from running unless a condition is satisfied.

```typescript
pi.events.emit("flow:register-gate", {
  name:    "auth-required",
  check:   () => isAuthenticated(),
  flows:   ["judo:*"],           // supports trailing wildcard
  message: "You must be logged in. Run /login first.",
});
```

**Payload:**
```typescript
{
  name:    string;            // unique gate identifier
  check:   () => boolean;     // returns true if the gate PASSES (flow may run)
  flows:   string[];          // flow names or patterns (trailing * wildcard)
  message: string;            // shown to user when gate blocks the flow
}
```

Gates are checked synchronously before any flow step runs.

---

### `flow:register-tool`

Make a custom tool available inside spawned agent sessions (not the main session). Extension-provided tools appear alongside built-in tools in subagent sessions.

```typescript
import { Type } from "@sinclair/typebox";

pi.events.emit("flow:register-tool", {
  tool: {
    name: "my_domain_query",
    description: "Query domain-specific data.",
    parameters: Type.Object({
      entityId: Type.String({ description: "Entity to query" }),
    }),
    execute: async (_id, params, _signal, _onUpdate, _ctx) => {
      const result = await queryDomain(params.entityId);
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: {} };
    },
  },
});
```

**Payload:**
```typescript
{ tool: ToolDefinition }  // Full tool object including .execute()
```

`ToolDefinition` follows the same shape as `pi.registerTool()` — see the pi-coding-agent SDK docs.

---

### `flow:register-card`

Register a custom metric renderer for the agent dashboard. Called with a `name` that maps to the `card.metric` field in agent frontmatter.

```typescript
pi.events.emit("flow:register-card", {
  name:    "my-metric",
  factory: () => new MyMetricRenderer(),
});
```

**Payload:**
```typescript
{
  name:    string;             // matches agent frontmatter: card.metric: "my-metric"
  factory: () => AgentCardRenderer;
}
```

`AgentCardRenderer` interface:
```typescript
interface AgentCardRenderer {
  onToolCall(toolName: string, input: any): void;
  onToolResult(toolName: string, output: any): void;
  onComplete(result: AgentResult): void;
  renderMetric(width: number): string;  // single metric line shown in the card
}
```

---

### `flow:register-workflow`

Register a workflow pipeline definition used by the dashboard breadcrumb to show progress stages.

```typescript
pi.events.emit("flow:register-workflow", {
  id: "my-pipeline",
  stages: [
    { name: "Research", flows: ["my-pipeline:research"] },
    { name: "Implement", flows: ["my-pipeline:implement"] },
    { name: "Verify",    flows: ["my-pipeline:verify"] },
  ],
});
```

**Payload:**
```typescript
{
  id:     string;            // unique workflow identifier
  stages: WorkflowStage[];
}

interface WorkflowStage {
  name:      string;         // display name in breadcrumb
  flows:     string[];       // flow/command names that map to this stage
  detailFn?: (ctx: any) => string;  // optional dynamic detail text
}
```

---

### `flow:register-footer-segment`

Add a custom segment to the TUI footer bar.

```typescript
pi.events.emit("flow:register-footer-segment", {
  id:       "my-segment",
  priority: 10,              // higher = further right
  render:   () => "◉ connected",
});
```

**Payload:**
```typescript
{
  id:       string;
  priority: number;
  render:   () => string;    // returns styled text for the footer
}
```

---

## Category 2 — Runtime (pi-flows → you)

Listen to these events to observe a running flow.

#### Run identity (`runId`)

Every core lifecycle payload below carries a `runId: string` — an engine-minted identifier that is stable for the duration of one run and distinct across runs. It is minted once by `FlowManager.start()` and stamped onto every live payload, so it is present in **headless/RPC sessions too**, not only under the TUI.

The core set carrying `runId`: `flow:flow-started`, `flow:agent-started`, `flow:agent-complete`, `flow:assistant-text`, `flow:thinking-text`, `flow:subagent-tool-call`, `flow:subagent-tool-result`, `flow:auto-decision`, `flow:decision`, `flow:loop-iteration`, `flow:context`, `flow:agent-error`, `flow:question`, `flow:answer`, `flow:complete`. On `flow:complete` the payload is a `FlowResult`, which carries it as `FlowResult.runId`.

Use `runId` to correlate interleaved events when a host multiplexes several sessions, and to discard stale events from a previous run.

### `flow:flow-started`

Emitted when a flow begins execution.

```typescript
pi.events.on("flow:flow-started", (data: {
  runId:    string;    // stable for this run
  flowName: string;
  flow: FlowConfig;
  task: string;
}) => { ... });
```

---

### `flow:agent-started`

Emitted when an individual flow node begins.

```typescript
pi.events.on("flow:agent-started", (data: {
  runId:         string;
  agentName:     string;
  stepId:        string;
  resolvedModel: string;   // actual model ID after role resolution
  config?:       { model?: string; modelRefs?: string[] };  // model: entry 1 is config.model; modelRefs is the whole model: list in order
  nodeKind?:     NodeKind;  // the node's TYPE (all node types emit this)
  target?:       string;    // resolved handler path, code / code-decision only
  itemIndex?:    number;    // fan-out instance: 0-based item index
  itemCount?:    number;    // fan-out instance: number of items
}) => { ... });
```

`config.modelRefs` carries the whole `model:` list in order; `config.model` stays the first entry.

`nodeKind` is now emitted for **every** node type (see [NodeKind taxonomy](#nodekind-taxonomy)), not just code nodes. `target` is the resolved handler path, present only on `code`/`code-decision` started events.

---

### `flow:agent-complete`

Emitted when a flow node finishes (success or error).

```typescript
pi.events.on("flow:agent-complete", (data: {
  runId:     string;
  agentName: string;
  stepId:    string;
  result:    AgentResult;
  nodeKind?: NodeKind;   // the node's TYPE (all node types emit this)
  itemIndex?: number;    // fan-out instance only
  itemCount?: number;
}) => { ... });
```

#### Fan-out instances

When a [multi decision](flows.md#fan-out) fans a step out over items, each item runs as its own instance of that step. Every per-agent event of an instance — `flow:agent-started`, `flow:agent-complete`, `flow:assistant-text`, `flow:thinking-text`, `flow:subagent-tool-call`, `flow:subagent-tool-result` — carries the step's `stepId` plus `itemIndex` (0-based) and `itemCount`. Events of ordinary steps have no item fields. The TUI shows each instance as its own card, `<stepId>[i]`.

---

### `flow:assistant-text`

Streaming assistant text chunk from a running agent.

```typescript
pi.events.on("flow:assistant-text", (data: {
  runId:     string;
  agentName: string;
  stepId:    string;
  text:      string;
}) => { ... });
```

---

### `flow:thinking-text`

Streaming thinking/reasoning text chunk from a running agent.

```typescript
pi.events.on("flow:thinking-text", (data: {
  runId:     string;
  agentName: string;
  stepId:    string;
  text:      string;
}) => { ... });
```

---

### `flow:subagent-tool-call`

An agent called a tool.

```typescript
pi.events.on("flow:subagent-tool-call", (data: {
  runId:     string;
  agentName: string;
  stepId:    string;
  toolName:  string;
  input:     any;
}) => { ... });
```

---

### `flow:subagent-tool-result`

A tool call returned a result.

```typescript
pi.events.on("flow:subagent-tool-result", (data: {
  runId:     string;
  agentName: string;
  stepId:    string;
  toolName:  string;
  output:    any;
  isError:   boolean;
}) => { ... });
```

---

### `flow:auto-decision`

A fork was decided by its decider (fallback or parent delegation).

```typescript
pi.events.on("flow:auto-decision", (data: {
  runId:        string;
  forkId:       string;
  agentName:    string;
  chosenBranch: string;
  targetStepId: string;
}) => { ... });
```

---

### `flow:decision`

Emitted once per decision (a fork decided by its decider — fallback or parent delegation, fork "Other", `agent-decision`), after the [decider chain](flows.md#decider-chain-classifier-decisions) ran. Persisted as `flow_decision`. `flow:auto-decision` is still emitted for forks (its `agentName` is the entry that decided; `confidence` is added for classifiers).

```ts
pi.events.on("flow:decision", (data: {
  flowName: string;
  stepId: string;
  nodeKind: "fork" | "agent-decision";
  consumerId: string;          // pi-flows:<flow>:<step>
  chain: string[];             // resolved entries
  attempts: Array<{
    entry: string; outcome: "ok" | "untrusted" | "invalid-label" | "no-backend" | "off-machine"
      | "credentials" | "timeout" | "error" | "aborted";
    label?: string; confidence?: number; mode?: "shadow" | "enforce";
    trusted?: boolean; agreed?: boolean;   // agreed: shadow answer vs the routed label
    model?: string; latencyMs: number; reason?: string;
  }>;
  routedBy?: string;           // absent when the chain was exhausted
  label?: string;              // multi: first chosen label, absent when none
  labels?: string[];           // multi: chosen labels in order (may be empty)
  routes?: Array<{ branch: string; itemCount?: number }>;  // multi: chosen routes
  routeError?: string;         // multi: item expansion / max_items failed
  runId: string;
}) => { /* ... */ });
```

The payload never contains the classifier state or the task text.

**Multi decisions.** For a [`multi: true`](flows.md#multi-route-decisions) `agent-decision` the event is emitted after item expansion and carries `labels`, `routes` (with `itemCount` for fan-out routes) and, when expanding items or the `max_items` cap failed, `routeError`. A missing `label` with `routedBy` present means "nothing chosen". The TUI notify line reads `decided backend, docs via agent`, or `decided none via agent`. Code-decisions do not emit `flow:decision`.

### `flow:loop-iteration`

A loop decision step started a new iteration.

```typescript
pi.events.on("flow:loop-iteration", (data: {
  runId:         string;
  stepId:        string;
  iteration:     number;
  maxIterations: number;
  loopTarget?:   string;  // step jumped back to
}) => { ... });
```

---

### `flow:context`

A step's [run-context](flows.md#run-context) write was applied. Emitted once per written key, when the writing step completes with status `complete`, in completion order (a later write of the same key replaces the earlier one). A step that ends `error`, `blocked` or `skipped` emits none. Not persisted.

```typescript
pi.events.on("flow:context", (data: {
  runId:  string;
  stepId: string;   // the writing step
  key:    string;   // a key declared in the flow's `context:`
  value:  unknown;  // in the key's declared type
}) => { ... });
```

---

### `flow:question`

A [parent-attached](flows.md#parent-attached-runs) run opened a question: an agent's `ask_parent`, an agent extension prompt (`ctx.ui.*`), or a fork step. Persisted as `flow_question`.

```typescript
pi.events.on("flow:question", (data: {
  runId:        string;
  question_id:  string;                          // "q-" + 12 hex chars, unique within the process
  stepId:       string;
  agent:        string;
  item?:        { index: number; count: number }; // fan-out instance
  kind:         "agent" | "extension" | "fork" | "code";
  question:     string;
  options?:     string[];
  multiSelect?: boolean;
  allowCustom?: boolean;
  canDecide?:   boolean;                         // fork: delegation to its decider is offered
  timeoutS?:    number;                         // effective timeout, incl. the flows.askTimeoutS default; omitted when none
  expiresAt?:   number;                         // epoch ms the question times out; omitted when no timeout
  default?:     string | string[];
  payload?:     Record<string, unknown>;         // the asker's own context (ask_parent `context`, fork `ask_context:`)
  context?:     {                                // context block, built when the question opened
    flow:     string;
    step:     string;
    values:   Record<string, unknown>;           // declared run-context values
    changes:  Array<{ step: string; item?: number; path: string; added: number; removed: number }>;
    upstream: Record<string, string>;            // completed upstream step → summary
    payload?: Record<string, unknown>;
    text:     string;                            // rendered block, capped at flows.questionContextMaxBytes
  };
}) => { ... });
```

Several questions may be open at once (parallel steps, fan-out instances, extension prompts). The `context` object is the same [question context block](flows.md#question-context-block) the parent sees in `flow_control` `wait` / `status`. Nothing is posted into the parent session automatically; a person may post it as a visible `flow:ask` message with [`flow:ask-session`](#flowask-session--flowask-session-result). Answer it from outside the model with [`flow:reply`](#flowreply--flowreply-result).

---

### `flow:answer`

A question closed. Persisted as `flow_answer`.

```typescript
pi.events.on("flow:answer", (data: {
  runId:       string;
  question_id: string;
  stepId:      string;
  agent:       string;
  kind:        "agent" | "extension" | "fork" | "code";
  via:         "reply" | "timeout" | "cancel";
  answer?:     string | string[];   // the reply, or the question's default on timeout; omitted on decide
  notes?:      string;              // reply notes
  decide?:     true;                // reply delegated a fork to its decider
}) => { ... });
```

The persisted `flow_answer` entry carries `answer` / `notes` / `decide` too. Every open question closes — `via: "cancel"` — when the run ends for any reason (success, error, hard-fail halt, cancel) or its step is aborted, always **before** the run's `flow:complete`. Orphan reconciliation on resume persists `flow:answer { question_id, via: "cancel", runId }` for each question left open, before the run's terminal record.

---

### `flow:complete`

Emitted when the flow finishes (success, error, or abort).

```typescript
pi.events.on("flow:complete", (data: FlowResult) => {
  console.log(`Flow "${data.flowName}" completed in ${data.totalDuration}ms`);
  console.log(`Steps: ${data.stepCount}`);
});
```

`FlowResult` shape — see [public-api.md](public-api.md#flowresult). For a real run the payload carries `runId`; for a *dispatch rejection* (see [`flow:run`](#flowrun)) it does not, because no run existed.

`flow:complete` is therefore the **single terminal channel**: whether a run finished, failed, aborted, or was never started at all, exactly one `flow:complete` arrives.

---

### `flow:notify`

General notification from pi-flows to be displayed to the user.

```typescript
pi.events.on("flow:notify", (data: {
  message: string;
  level:   "info" | "warning" | "error";
}) => { ... });
```

---

### `flow:summary-ready`

Flow summary is ready to display in the TUI.

```typescript
pi.events.on("flow:summary-ready", (data: {
  flowResult: FlowResult;
  agentNames: string[];
}) => { ... });
```

---

### `flow:summary-dismissed`

The user dismissed the post-flow summary overlay.

```typescript
pi.events.on("flow:summary-dismissed", () => { ... });
```

---

## NodeKind taxonomy

`NodeKind` is a first-class discriminator carried end-to-end on flow node lifecycle events. It is an exported type in `extensions/flow-engine/types.ts`:

```typescript
type NodeKind =
  | "agent"
  | "fork"
  | "agent-decision"
  | "code"
  | "code-decision";
```

`NodeKind` is the node's TYPE. It is **distinct** from the dashboard timeline-entry `kind` (`text | thinking | tool | error`), which describes individual entries inside a card.

Every node executor emits its own `nodeKind` on the node's lifecycle started/complete callbacks. Previously only `code`/`code-decision` carried a tag, and it was silently dropped at the `FlowManager` fan-out. Now `FlowManager` forwards the kind to every observer, and the `EventEmitObserver` puts it on the `flow:agent-started` / `flow:agent-complete` payloads.

### FlowObserver signature change

The `FlowObserver` interface (in `extensions/flow-engine/flow-io.ts`) gained an optional `extra` parameter on two callbacks:

```typescript
interface FlowObserver {
  // 5th param added
  onAgentStarted(
    agentName: string,
    stepId: string,
    resolvedModel: string,
    /* ... */,
    extra?: { nodeKind?: NodeKind; target?: string },
  ): void;

  // 4th param added
  onAgentComplete(
    agentName: string,
    stepId: string,
    result: AgentResult,
    extra?: { nodeKind?: NodeKind; target?: string },
  ): void;
}
```

`FlowManager` now forwards this `extra` argument to every observer (it used to discard it — `flow-manager.ts`). The persisted `FlowEventRecord.data` is the exact emitted payload, so `nodeKind` lands in persisted records automatically with **no `FlowEventRecord` interface change**.

---

## Category 3 — Architect Lifecycle (pi-flows → you)

The Architect is the AI-powered flow designer. These events track its lifecycle.

| Event | Direction | Payload |
|-------|-----------|---------|
| `flow:architect-started` | emit | `{ flowName, mode: "new"\|"edit" }` |
| `flow:architect-tool-call` | emit | `{ toolName, input }` |
| `flow:architect-tool-result` | emit | `{ toolName, output, isError }` |
| `flow:architect-text` | emit | `{ kind: "assistant"\|"thinking", text }` |
| `flow:architect-context-generating` | emit | `{ mode: "new"\|"edit" }` |
| `flow:architect-context-ready` | emit | `{ hasContext: boolean }` |
| `flow:architect-preview` | emit | `{ flows, parsedFlows, flowPath, createdFiles }` |
| `flow:architect-replan` | emit | `{ iteration: number, notes: string }` |
| `flow:architect-saved` | emit | `{ flowName, flowPath }` |
| `flow:architect-complete` | emit | `{ choice: "save"\|"cancel"\|"error", flowName?, flowPath? }` |
| `flow:architect-cancelled` | emit | `{ phase: string }` |
| `flow:architect-error` | emit | `{ error?\|summary }` |
| `flow:architect-init-error` | emit | `{ reason: "no-flows"\|"agent-not-found" }` |
| `flow:architect-run-handoff` | emit | `{ flowName }` — auto-run after save |
| `flow:architect-abort` | listen | `{}` — send to cancel an in-progress architect run |

---

## Category 4 — Query/Control

Two-way synchronous query events and programmatic control signals.

### `flow:run`

Programmatically trigger a flow by name. This is the single programmatic entry point a host uses to start a flow.

```typescript
pi.events.emit("flow:run", { flowName: "my-flow" });
```

**Payload:** `{ flowName: string; task?: string; inputs?: Record<string, unknown>; notifyParent?: boolean }`

`notifyParent: true` makes the run [parent-attached](flows.md#parent-attached-runs): its questions, notes and outcome wait in the mailbox of the session that emitted the event, which reads and answers them with `flow_control`. Nothing is posted into that session automatically; a person may post open questions with [`flow:ask-session`](#flowask-session--flowask-session-result). Without it the run is detached and never asks anyone. The main-session [`flow_run`](tools-reference.md#flow_run) tool uses this same dispatch path with `notifyParent: true`.

#### Dispatch is always observable

A `flow:run` that does **not** start a flow is never dropped silently. The engine emits a terminal `flow:complete` — the same channel a real run finalizes on — carrying a rejection:

```typescript
pi.events.on("flow:complete", (data: FlowResult) => {
  if (data.status === "rejected") {
    // dispatch declined — no run ever started
    console.error(`${data.flowName}: ${data.reason}`);
    return;
  }
  // ...normal terminal handling
});
```

The rejection payload guarantees these stable top-level paths:

| Path | Value |
|---|---|
| `status` | `"rejected"` — machine-readable, distinct from a run that started and failed (`"error"`) |
| `reason` | human-readable cause, byte-identical to the message the slash-command path sends on `flow:notify` |
| `flowName` | the requested flow name |
| `lastResult.result.summary` | the same `reason` string, mirrored |

It **omits `results`** — so a host's post-flow summary is not generated for a run that never started — and carries **no `runId`**, because no run was ever minted.

**The decline reasons:**

| Cause | `reason` |
|---|---|
| Unknown flow | `Flow "<name>" no longer exists — it may have been deleted` |
| A flow is already running | `A flow is already running (<activeFlowName>)` |
| Blocked by a gate | the gate's own message |
| Invalid typed inputs (missing required input, type mismatch) | the input diagnostic |

Typed inputs are a pre-start check: a declined dispatch emits no `flow:flow-started`.

A consumer that never observed `flow_started` can render the outcome from `status === "rejected"` plus `reason` alone — no correlation with an earlier event is required.

**Single-run guard is atomic.** Two `flow:run` events racing into one session cannot start two concurrent runs: the check and the claim happen together, and the loser is declined with the "already running" reason (so it, too, gets a terminal `flow:complete`).

---

### `flow:abort`

Abort the currently running flow.

```typescript
pi.events.emit("flow:abort", {});
```

---

### `flow:set-edit-mode`

Toggle flow/agent authoring edit-mode. **Inbound: dashboard → pi-flows.** Converges on the same handler as the `/flows:edit-mode <on|off>` command.

```typescript
pi.events.emit("flow:set-edit-mode", { enabled: true });
```

**Payload:** `{ enabled: boolean }`

The handler: writes `flows.editFlow` to the project `.pi/settings.json` (read-merge-write, preserves other keys, never the global file; the write is skipped when the value is already set) and reconciles the `flow_agents`/`flow_write` tools to match. It does not call `ctx.reload()` and does not sync any skill file. The event and the `/flows:edit-mode` command behave identically; the change (tools and `manage-flows` skill prompt-visibility) takes effect from the next agent turn, since both are recomputed per turn from the effective `flows.editFlow` value.

---

### `flow:rediscover`

Force a full re-discovery of agents and flows from all registered directories.

```typescript
pi.events.emit("flow:rediscover", {});
```

Called automatically by `flow_write` and `flow_agents` (op `write`) after writing files.

---

### `flow:get-agents` (query)

Retrieve the current agent map synchronously.

```typescript
const q = {} as { agents: Map<string, AgentConfig> };
pi.events.emit("flow:get-agents", q);
const agents = q.agents;
```

---

### `flow:list-flows` (query)

List all discovered flows as a plain array.

```typescript
const q = {} as { flows: FlowListEntry[] };
pi.events.emit("flow:list-flows", q);

interface FlowListEntry {
  name:         string;
  description:  string;
  source:       string;
  taskRequired: boolean;
}
```

---

### `flow:get-session-entries` (query)

Get the current session's conversation entries.

```typescript
const q = {} as { entries: any[] };
pi.events.emit("flow:get-session-entries", q);
```

---

### `flow:get-spawn-context` (query)

Get context needed to spawn agent sessions programmatically.

```typescript
const q = {} as {
  modelRuntime:         any;
  modelRegistry:        any;
  extraAgentExtensions: any[];
  extensionTools:       any[];
};
pi.events.emit("flow:get-spawn-context", q);
```

---

### `flow:delete-request` / `flow:delete-result`

Request deletion of a project-local flow file.

```typescript
// Request
pi.events.emit("flow:delete-request", { flowName: "my-flow" });

// Listen for result
pi.events.on("flow:delete-result", (data: {
  success:   boolean;
  flowName:  string;
  error?:    string;
}) => { ... });
```

---

### `flow:reply` / `flow:reply-result`

Answer an open parent question from outside the model (e.g. a person on the dashboard card). Applied exactly like [`flow_control reply`](tools-reference.md#flow_control), same validation. The first reply wins (person or model); a later one gets `not_pending`.

```typescript
pi.events.emit("flow:reply", {
  question_id: string;
  answer?:     string | string[];
  notes?:      string;
  decide?:     boolean;
  requestId?:  string;   // echoed on the result
});

pi.events.on("flow:reply-result", (data: {
  question_id: string;
  outcome:     "answered" | "invalid" | "not_pending";
  reason?:     string;     // invalid: why
  options?:    string[];   // invalid: the valid options
  requestId?:  string;
}) => { ... });
```

---

### `flow:ask-session` / `flow:ask-session-result`

Post open parent questions into the parent session so its model answers them (e.g. the dashboard "Ask session" button). Person-triggered only — the engine never posts on its own. Same handler as the `/flows:ask-session [question_id]` command: `FlowManager.askSession(questionId?)`. Posts every open question, or only `question_id`, as one visible message each: `pi.sendMessage({ customType: "flow:ask", content, display: true }, { deliverAs: "followUp", triggerTurn: true })`, content rendered like `flow_control wait` output. Starts a turn when the session is idle; never interrupts a turn in progress. The model answers with `flow_control reply`.

```typescript
pi.events.emit("flow:ask-session", {
  question_id?: string;   // omit: all open questions
  requestId?:   string;   // echoed on the result
});

pi.events.on("flow:ask-session-result", (data: {
  posted:     string[];   // ids posted; [] when none open / unknown id
  requestId?: string;
}) => { ... });
```

---

### `flow:prompt-request` / `flow:prompt-response`

Low-level prompt bus used internally (main session). Prefer `ctx.ui.*` methods or the `ask_user` tool. Flow agents do not use it: their questions go to the parent through [`flow:question`](#flowquestion).

```typescript
// Emit a prompt
pi.events.emit("flow:prompt-request", {
  pipeline: "my-pipeline",
  type:     "input",     // "input" | "select" | "confirm"
  question: "Enter value:",
});

// Listen for the response
pi.events.on("flow:prompt-response", (data: {
  answer:     string;
  cancelled?: boolean;
}) => { ... });
```

---

## Category 5 — Role Management

Events for configuring model roles, provided by a role-managing extension (e.g. pi-agent-dashboard).

| Event | Direction | Payload |
|-------|-----------|---------|
| `flow:role-get-all` | query | `{ roles: Map<string, string> }` — mutated with current roles |
| `flow:role-set` | emit | `{ role: string, modelId: string }` |
| `flow:role-preset-load` | emit | `{ name: string }` |
| `flow:role-preset-save` | emit | `{ name: string }` |
| `flow:role-preset-delete` | emit | `{ name: string }` |
| `flow:roles-manage-request` | emit | `{}` — opens the roles management UI |
| `flow:get-available-models` | query | `{ models: string[] }` — mutated with authenticated models |
