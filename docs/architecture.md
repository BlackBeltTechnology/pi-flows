# pi-flows Architecture

> Internal design reference for pi-flows developers and package authors. For user-facing documentation, see [README.md](../README.md).

## System Overview

pi-flows is a multi-agent workflow orchestration engine for [pi](https://github.com/badlogic/pi-mono). It discovers and loads packages at runtime based on `package.json` manifests tagged with the `pi-package` keyword, then provides a DAG-based execution engine for coordinating multiple AI agents.

The engine is organized as a set of cooperating sub-extensions activated through a single entry point (`extensions/index.ts`), ensuring they share one module graph and consistent state.

## Component Stack

```
┌─────────────────────────────────────────────────────────────┐
│                         User (TUI)                          │
│               /flow commands, interactive prompts            │
└────────────────────────────┬────────────────────────────────┘
                             │
┌────────────────────────────▼────────────────────────────────┐
│                      pi-flows Engine                        │
│                                                             │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────┐  │
│  │ Flow Executor│  │ Agent Spawner│  │ Agent Dashboard   │  │
│  │              │  │              │  │ (TUI widget)      │  │
│  │ - DAG walk   │  │ - Process    │  │ - Card grid       │  │
│  │ - Branching  │  │   isolation  │  │ - Live metrics    │  │
│  │ - Loops      │  │ - Tool guard │  │ - Status tracking │  │
│  │              │  │ - Env inject │  │                   │  │
│  └──────────────┘  └──────────────┘  └──────────────────┘  │
│                                                             │
│  ┌──────────────────────────────────────────────────────┐   │
│  │                   Package Loader                     │   │
│  │  - Discovers pi-package dependencies                 │   │
│  │  - Loads extensions, skills, agents, flows           │   │
│  │  - Resolves namespaced flow commands (pkg:flow)      │   │
│  └──────────────────────────────────────────────────────┘   │
└─────────────────────────────┬───────────────────────────────┘
                              │
         ┌────────────────────┼────────────────────┐
         │                    │                    │
    ┌────▼────┐         ┌────▼────┐         ┌────▼────┐
    │ pkg-a   │         │ pkg-b   │         │ (other) │
    │         │         │         │         │         │
    │ agents/ │         │ agents/ │         │ agents/ │
    │ flows/  │         │ flows/  │         │ flows/  │
    │ skills/ │         │ skills/ │         │ skills/ │
    │ ext/    │         │         │         │ ext/    │
    └─────────┘         └─────────┘         └─────────┘
```

## Package Discovery

The pi-flows engine discovers packages through the npm dependency graph:

1. Scans `node_modules/` for packages with `"pi-package"` in `keywords`
2. Reads the `"pi"` manifest from each package's `package.json`
3. Registers extensions, skills, prompts, and themes from declared paths
4. Agents are loaded from `agents/` directories
5. Flows are loaded from `flows/<namespace>/<name>/flow.yaml` (see [On-Disk Flow Layout](#on-disk-flow-layout))

```json
{
  "name": "my-domain-package",
  "keywords": ["pi-package"],
  "pi": {
    "extensions": ["./extensions/my-ext"],
    "skills": ["./skills"],
    "prompts": ["./prompts"],
    "themes": ["./themes"]
  }
}
```

## On-Disk Flow Layout

Each flow is a **self-contained directory**. The definition file is always named `flow.yaml`, and that flow's code-node handlers (`<id>.ts` plus the generated `<id>.ts.default` scaffold) live in the **same directory**:

```mermaid
graph TD
  R[".pi/flows/flows/"] --> NS["&lt;namespace&gt;/"]
  NS --> F["&lt;name&gt;/"]
  F --> Y["flow.yaml — the definition"]
  F --> H["&lt;id&gt;.ts — code-node handler"]
  F --> D["&lt;id&gt;.ts.default — generated scaffold"]
```

Discovery derives the command id `<namespace>:<name>` from the directory structure (`<namespace>/<name>/flow.yaml`), and `FlowConfig.source` is the path to that `flow.yaml`.

**Handler resolution (single source of truth).** Code-node handlers resolve relative to the flow's own directory — `dirname(flow.source)/<id>.ts` — in **both** the executor and the scaffold generator. Because both compute the path the same way from the same `source`, generated and runtime paths are always identical; there is no separate reconstruction step. An explicit `target:` on a code node is the one exception: it still resolves against `cwd`.

Deleting a flow removes the whole flow directory, so handlers travel with their definition and can never be orphaned.

**Breaking change — clean break.** The previous flat layout (`.pi/flows/flows/<namespace>/<name>.yaml`) and the parallel `.pi/flows/handlers/<flow>/` handler tree are **no longer read**; there is no fallback. To migrate, move `<name>.yaml` → `<name>/flow.yaml`, move that flow's handlers into the same directory.

## Agent Isolation Model

Each agent runs as an in-process isolated session with controlled capabilities:

```
┌──────────────────────────────────────────────────┐
│ Parent Process (pi-flows engine)                 │
│                                                  │
│  spawnAgent(agentDef, task, inputs)              │
│    │                                             │
│    ├── Serialize AGENT_ALLOWED_TOOLS → env       │
│    ├── Inject context files                      │
│    ├── Wire inputs from upstream results         │
│    └── Create agent session                       │
│                                                  │
│  ┌────────────────────────────────────────────┐  │
│  │ Agent Session (isolated)                      │  │
│  │                                            │  │
│  │  ┌─────────┐  ┌──────────┐                │  │
│  │  │ Guard   │  │ Agent    │                │  │
│  │  │         │  │ Prompt   │                │  │
│  │  │ - Tool  │  │ (from    │                │  │
│  │  │   allow │  │  .md)    │                │  │
│  │  │ - File  │  │          │                │  │
│  │  │   access│  │ ${{task}}│                │  │
│  │  │ - Bash  │  │ ${{input │                │  │
│  │  │   deny  │  │    .x}}  │                │  │
│  │  └─────────┘  └──────────┘                │  │
│  │                                            │  │
│  │  → Produces <result> on finish             │  │
│  └────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────┘
```

### Model runtime inheritance

Flow agent sessions share the parent pi session's model runtime, including its registered providers and API keys.
They do not inherit the parent's selected model; every agent must still declare a valid `model:`.
Programmatic `runFlow` calls without a parent session omit the runtime, so pi builds its default disk-backed runtime.
Without a dashboard `model:resolve` handler, model references resolve through the registry captured from the session context.
The runtime is exposed only through pi's private `ModelRegistry.runtime` field, read by `getModelRuntime()` in one place.
If pi renames that field, agents fall back to the default runtime and `__tests__/model-runtime-accessor.test.ts` fails as a canary.

### Guard Layers

1. **Tool scoping** — `AGENT_ALLOWED_TOOLS` env var parsed into a Set. Only declared tools + `finish` are permitted.
2. **File access** — `access.read` and `access.write` glob patterns control filesystem operations.
3. **Bash deny list** — `access.bash.deny` patterns block specific shell commands.
4. **Agent extensions** — domain packages can register additional extensions (guards, provider middleware, custom tools) into spawned agent sessions via `flow:register-agent-extension`.

## Flow Execution Model

The flow executor walks a DAG of steps, managing parallelism and control flow:

### DAG Segment Execution

```
1. Initialize: completed = {}, running = {}, results = {}
2. Loop:
   a. Find unblocked steps: blockedBy ⊆ completed
   b. Filter by activeSteps (if branch exclusivity applies)
   c. Limit by max_concurrent
   d. Spawn agent processes for unblocked steps
   e. Wait for any completion
   f. Store result, add to completed set
   g. If all steps completed or error → exit loop
```

### Control Flow Primitives

**Fork (user decision):**
```
Fork step → present options to user → user selects → route to branch step(s)
                                                   → skip non-selected branches
```

**Agent Decision (agent routing):**
```
Agent decision step → agent calls finish({ branch }) → route to branches[branch] target
                                                     → backward branch loops (max_iterations safety limit)
```

**Code Decision (handler routing):**
```
Code decision step → handler returns { branch } → route to branches[branch] target
                                                → backward branch loops (max_iterations safety limit)
```

**Multi decision (`multi: true`, several lanes):**

A multi decision is a separator step like any decision. When it returns forward routes, the engine sets the next DAG segment's `activeSteps` to the union of `computeActiveSteps(segment, target)` over the chosen targets, plus a one-shot `overwriteSkipped` flag: steps outside the union are written as `skipped` even if they already have a result (e.g. from a previous loop pass). The flag is cleared after that segment run, so a later single route or `on_error` into the segment uses the normal rules. Choosing nothing skips the whole segment.

A fan-out route carries its item list into the segment. `runDagSegment` runs the target as instances, one per item, with a pool limited by `max_concurrent` minus the other steps of the same wave. When all instances settle they fold into one aggregate result for the target (`items`, status, summary), so steps blocked by it run once.

```mermaid
flowchart LR
  D{"multi decision"} -->|routes| A["activeSteps = ∪ computeActiveSteps(t)<br/>overwriteSkipped = true"]
  A --> S[runDagSegment]
  S --> L[lane steps]
  S --> F["fan-out target<br/>instances t[0..n-1]"]
  F --> G[aggregate result]
```

### Result Propagation

Results flow through the DAG via interpolation:

```
Step A produces:
  { status: "complete", summary: "...", fullOutput: "...", outputs: { record: { id: 1 } } }

Step B references:
  task: "Use this: ${{result.step-a.summary}}"
  inputs:
    data: "${{result.step-a.record}}"   # whole-value ref → handler receives the object { id: 1 }
```

## Sub-Extension Activation Order

All sub-extensions are loaded through a single entry point (`extensions/index.ts`) so they share one `jiti` module graph. This eliminates module identity issues where dynamic imports between extensions would create separate module instances. Activation order:

```
1. provider-register  — Provider management (and, in pi-agent-dashboard, model roles)
2. file-tracker       — Tracks file edits/writes in the main session for footer stats
3. flow-engine        — Discovery, DAG execution, agent spawning, tool registration
4. flow-dashboard     — TUI card grid, navigation, workflow breadcrumbs
5. flow-summary       — Post-flow summary widget with expandable step results
6. flow-context       — #flows: inline reference and flow_results tool for main session
7. flow-footer        — Footer segments: provider, git, file stats, context usage
```

## Extension Lifecycle

Extensions hook into the pi-coding-agent lifecycle:

```
1. Package loaded (npm dependency graph scan for "pi-package" keyword)
2. Extension module imported via jiti
3. default export function called with ExtensionAPI
4. Extension registers:
   - Commands (pi.registerCommand)
   - Event handlers (pi.on / pi.events.on)
   - Tools (pi.registerTool)
   - Flow events (pi.events.emit "flow:register-*")
5. session_start fires:
   - Session auth/model storage captured
   - TUI observer wired; slash-command runs parent-attached (if ctx.hasUI)
6. Events fire during agent execution:
   - "tool_call" → guard can block
   - flow:subagent-tool-call → observation
   - flow:subagent-tool-result → observation
7. Flow completes:
   - flow:complete → FlowResult emitted
   - Summary widget rendered
8. Cleanup on session end
```

## Flow Lifecycle on Session Close & Resume Reconciliation

A flow runs entirely in-process inside the parent pi session: `FlowManager` holds an in-memory promise plus an `AbortController`, and subagents are in-memory sessions. Closing the parent session destroys all of this mid-run. There is no checkpoint and no graceful-shutdown hook — **flows are not resumable** (executable state is never re-driven).

The only durable trace is the persisted `flow-event` stream. `FlowEventPersister` writes one entry per lifecycle event as `{ seq, eventType, data, flowRunId }`. The terminal `flow_complete` record is written only when the in-process promise settles, so a hard kill leaves a stream with **no terminal record**. Replaying such a stream on resume previously left the flow card hung on "running" forever, and the Abort button was a no-op (its `flow:abort` handler was gated by `if (flowManager.isRunning)`, which is `false` on a resumed session).

### Run identity

The run id is minted **once per run** by `FlowManager.start()`, before its first `await` and co-located with the atomic single-run guard — so the claim on the session and the identity of the run that claimed it are established together. It is exposed as `flowManager.activeRunId` and handed to every observer as the first parameter of `onFlowStarted(runId, flowName, flow, task)`. `EventEmitObserver` stamps it onto every live `flow:*` payload, which is why `runId` is present in headless/RPC sessions and not only under the TUI.

`FlowEventPersister` no longer self-mints a `flowRunId` when it sees `flow:flow-started`; it records the **supplied** id carried on the payload. The persisted `flowRunId` is therefore the same string as the `runId` on the live events, making the durable stream and the live stream correlatable.

The orphan-reconciliation path is the one deliberate exception and is **preserved unchanged**: it runs when there is no live run, so it injects an explicit id via `persistTerminal(orphanId, …)` rather than reading a live handle.

### Resume-time reconciliation

On `session_start`, pi-flows scans persisted `flow-event` entries via `findOrphanedRun()`:

1. Group records by `flowRunId`, pick the latest run (highest `seq`).
2. If that run has no `flow_complete` record, it is **orphaned**.
3. For an orphaned run, first close each question it left open (a persisted `flow_question` without `flow_answer`): emit and persist `flow:answer { via: "cancel" }`. Then synthesize a terminal event: emit `flow:complete` live (clearing connected dashboard clients) **and** persist a `flow_complete` record tagged with the orphaned run's `flowRunId` (making the next cold resume idempotent). The synthesized `FlowResult` has `status: "aborted"` and summary `"Flow interrupted — parent session closed"`.
4. Seed the resumed persister's `seq` counter past the orphan's max `seq` via `seedSeq(maxSeq)`, so the synthesized terminal record replays **after** the run's mid-run events (ordering correctness).

The `flow:abort` handler also reconciles when there is no live flow:

```
if (flowManager.isRunning) flowManager.abort();
else reconcileOrphanedFlow("user-abort");   // summary: "Flow aborted (no live run)"
```

Reconciliation is idempotent: once a run has a `flow_complete` record — from clean completion, prior resume reconciliation, or abort reconciliation — it is no longer orphaned.

```mermaid
flowchart TD
    A[session_start] --> B[findOrphanedRun]
    B --> C{latest run has<br/>flow_complete?}
    C -->|yes| D[no-op — already terminal]
    C -->|no| E[orphaned run]
    E --> Q["emit + persist flow:answer via cancel<br/>for each open question"]
    Q --> F[emit flow:complete live<br/>clears dashboard clients]
    E --> G["persist flow_complete<br/>status: aborted"]
    E --> H["seedSeq maxSeq<br/>terminal replays last"]
    G --> I[idempotent on next resume]
```

No dashboard-side code change is required — the synthesized `flow_complete` rides the existing replay/reducer path. Explicit non-goals: no re-driving of executable state, no `SIGTERM` handler.

## FlowManager Architecture

The `FlowManager` class is the central orchestration component. It decouples execution logic from UI through a pluggable I/O adapter, observers, and a mailbox for parent-attached runs:

```mermaid
flowchart LR
  FM[FlowManager] --> IO["FlowIOAdapter<br/>HeadlessFlowIOAdapter<br/>askUser · handleExtensionUIRequest · notify"]
  FM --> OBS["FlowObserver[]<br/>TuiFlowObserver · EventEmitObserver<br/>onFlowStarted · onAgentStarted/Complete · onToolCall/Result<br/>onQuestion · onAnswer · onFlowComplete"]
  FM --> MB["FlowMailbox<br/>parent-attached runs"]
```

The adapter is always a `HeadlessFlowIOAdapter`: flows never open a human dialog. It serves detached runs only, where it never decides a fork: detached forks resolve through their [fallback](flows.md#fork-fallback) (`ask_default`, else the decider chain, else `on_error` or a hard failure naming the fork), and extension prompts resolve cancelled. On `session_start` (if `ctx.hasUI`) it is replaced by one carrying `ctx.ui` for engine notices, and a `TuiFlowObserver` is added.

### Parent-attached runs and the mailbox

`FlowManager.start({ ..., attached })` returns `{ runId }`. A run is attached when started by `flow_run`, by `flow:run` with `notifyParent: true`, or by a slash command in a UI session; only then does the engine get `FlowRunOptions.parent` (`{ runId, ask }`) bound to the manager's `FlowMailbox`. Without it the run is detached and never asks.

```mermaid
flowchart LR
  A[agent ask_parent] --> P
  X[extension ctx.ui.*] --> P
  F[fork step] --> P
  P[FlowRunOptions.parent<br/>runId + ask] --> MB[(FlowMailbox<br/>in FlowManager)]
  MB -- onQuestion/onAnswer --> OBS[observers<br/>EventEmitObserver emits + persists]
  MB -- new question / note / run end --> WK[wake blocked flow_control wait]
  AS[flow:ask-session event /<br/>/flows:ask-session] --> ASK[FlowManager.askSession]
  MB -- open questions --> ASK
  ASK --> PS[post flow:ask message<br/>into parent session]
  BR[flow:reply bus event] --> MB
  FS[flow_control wait / status] -- read --> MB
  FC[flow_control reply] --> MB -- resolve --> P
```

- **Askers.** Only steps whose effective [ask switch](flows.md#the-ask-switch) is `true` ask. `ask_parent` is a per-spawn tool added to such `agent` and `agent-decision` steps, including fan-out instances (the guard always allows it). Extension prompts from those agents reach the mailbox through the subagent UI bridge, which carries the step, item, signal and timeout; with `ask: false` they resolve cancelled. Forks ask with `canDecide` when they have a decider. Fork deciders never ask.
- **Parking.** Each question parks its asker independently; several may be open at once. Ids are `q-` + 12 hex chars of a UUID. A parked agent keeps its place in its wave.
- **Default timeout.** A question without its own timeout closes after `flows.askTimeoutS` seconds (default 3600; `0` = none), read once when the run starts. Then `ask_parent` returns its no-answer text, a fork uses its fallback, and an extension prompt resolves cancelled. See [Question timeout](flows.md#question-timeout).
- **Closing.** The run's questions close (`via: "cancel"`) when the run promise settles — before observers see `flow:complete` — and on `abort()`. The halt signal and step-abort signals close them earlier. A closed fork question ends the fork cancelled without an unhandled rejection.
- **Everything pulled; posting is person-triggered.** A new item wakes a blocked `wait`. The engine never posts into the parent session: questions, `tell` notes and the run outcome stay stored until `flow_control` (`status` / `wait`) reads them, so a run costs the parent no unrequested turn. An unanswered question times out.
- **Ask session.** `flow:ask-session { question_id?, requestId? }` (dashboard "Ask session" button) and `/flows:ask-session [question_id]` (TUI) share `FlowManager.askSession(questionId?)`: it posts every open question, or only the named one, as one message each — `pi.sendMessage({ customType: "flow:ask", content, display: true }, { deliverAs: "followUp", triggerTurn: true })` (content rendered like `wait` output) — and returns the posted ids. Starts a turn when idle, never interrupts one. The event replies `flow:ask-session-result { posted, requestId? }`; the command notifies "No open flow questions." when nothing is posted. The model answers with `flow_control reply`.
- **External replies.** `flow:reply` on the bus is applied like `flow_control reply` (same validation) and answered with `flow:reply-result`; first reply wins (person or model), a later one gets `not_pending`. `wait` marks what it returns, so returned items never end a later wait; `status` marks nothing.

### Lifecycle marker turn guard

The `[flow] <name> started` / completion markers (assistant messages that open pi's persistence gate) are appended only while the parent session is idle. A marker due during a model turn — which may hold an unresolved `tool_use` such as `flow_control wait` — is deferred and appended at `agent_end`, still subject to the "no user message" guard.
