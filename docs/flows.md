# Flow Reference

Complete reference for authoring flows in pi-flows. Covers all step types with syntax, field references, and practical examples.

---

## Flow File Format

Flows are `.yaml` files with YAML frontmatter followed by step definitions. Each step has a unique `id`, an explicit `type:` (one of `agent`, `agent-decision`, `code`, `code-decision`, `fork`), and is connected to other steps via `blockedBy` declarations to form a directed acyclic graph (DAG). The parser does not infer `type:` — a step missing it is rejected.

**Location:** each flow is a self-contained directory at `.pi/flows/flows/<namespace>/<name>/`, with the definition file always named `flow.yaml` inside it — `.pi/flows/flows/<namespace>/<name>/flow.yaml`. The command id `<namespace>:<name>` is derived from this directory structure. Package-registered flows directories follow the same `<namespace>/<name>/flow.yaml` layout. A flow's code-node handlers are co-located in the same directory (see below).

---

## Flow Frontmatter

```yaml
---
name: research-and-build
description: Research the codebase then implement changes
max_concurrent: 2
task_required: true
task_prompt: "What feature should I research and implement?"
inputs:
  ref:   { type: string, required: true }
  count: { type: number }
---
```

| Field | Required | Description |
|-------|:--------:|-------------|
| `name` | ✓ | Flow identifier — for documentation; the slash command is derived from the file path |
| `description` | ✓ | What the flow does (shown in command list and dashboard) |
| `max_concurrent` | | Maximum agents running in parallel (default: `4`) |
| `task_required` | | When `true`, prompts the user for a task if none was provided |
| `task_prompt` | | Custom prompt text shown when asking for a task |
| `inputs` | | Optional typed input schema (see [Typed Flow Inputs](#typed-flow-inputs)) |
| `decider` | | Default [decider chain](#decider-chain-classifier-decisions) for decision steps without their own |
| `decision_agent` | | Agent that makes decisions for `fork` / `agent-decision` steps without their own `agent:` (see [Decision agent selection](#decision-agent-selection)) |
| `context` | | Declared [run-context](#run-context) keys: a list of `{ name, type?, description?, default? }`, read as `${{context.KEY}}` and written by steps listed in their `writes_context:`. |
| `parent` | | `optional` (default) or `required`. `required` declines a detached start before any step runs (see [Flows that require a parent](#flows-that-require-a-parent)). Any other value is a parse error. |
| `ask` | | Default [ask switch](#the-ask-switch) (`true` / `false`) for `agent`, `agent-decision` and `fork` steps without their own `ask:`. Without it, `agent` and `fork` steps default to `true`, `agent-decision` to `false`. |

When a flow completes, pi-flows appends one message `[flow] <name> <status>: <summary>` (status is `success`, `error`, or `aborted`) to the parent session. This persists the run for `/resume` and reports the outcome; pi-flows never shuts down or ends the session — that is the host/automation layer's responsibility.

### Typed Flow Inputs

A flow may declare an optional `inputs:` schema — a mapping of name to `{ type, required? }`. `type` is one of `string`, `number`, `boolean`, `object`, `array` (an omitted or unknown type is a validation error); `required: true` makes the run fail to start when the input is absent.

```yaml
inputs:
  ref:   { type: string, required: true }
  count: { type: number }
```

A run accepts a structured `inputs` object alongside the `task` string across every invocation path (slash command, the `flow:run` event's `inputs` field, the `flow_run` tool's `inputs`, and the programmatic run API). Provided inputs are validated against the schema — a missing `required` input or a type mismatch fails the run start. Via `flow:run` / `flow_run` this is a pre-start check: the dispatch is declined (rejection `flow:complete`, no `flow:flow-started`). A flow with no `inputs:` schema is still startable with only `task`. Declared inputs are referenceable as `${{flow.input.<name>}}` and follow the same typed-delivery rules as result outputs (typed to code handlers when wired as a whole value, JIT-serialized to compact JSON in text).

> **Command name = file path, not `name:` field.** The slash command is derived from the file path:
>
> | File path | Command |
> |-----------|---------|
> | `.pi/flows/flows/research.yaml` | `/research` |
> | `.pi/flows/flows/my-domain/apply.yaml` | `/my-domain:apply` |

## Step Types

Steps form a DAG based on `blockedBy` declarations. pi-flows schedules steps that have no pending dependencies in parallel, respecting `max_concurrent`.

### Agent Step

Dispatches a named agent with a task. This is the most common step type.

**Syntax:**

```yaml
steps:
  - id: my-step
    type: agent
    agent: agent-name
    task: Optional task override with ${{template}} variables
    blockedBy: [step-a, step-b]
    inputs:
      input_name: "${{result.step-a.summary}}"
    on_error: error-handler
```

**Field reference:**

| Field | Description |
|-------|-------------|
| `id` | **Required.** Unique step identifier |
| `type` | **Required.** Must be `agent`. Every step declares an explicit `type:`. |
| `agent` | **Required.** Agent name to dispatch |
| `task` | Task override (template string). If omitted, uses the flow's task |
| `blockedBy` | Array of step IDs that must complete before this step starts |
| `inputs` | Named inputs wired from template expressions |
| `ask` | `true` / `false` — whether the agent may ask the parent in a parent-attached run (see [The ask switch](#the-ask-switch)). Defaults to the flow's `ask:`, else `true`. |
| `on_error` | Step ID to route to on error. Must be a step later in file order (not itself); a backward `on_error` is a validation error. |

> On success a step **falls through** to the next step in file order — there is no success-routing field. To order a later step after this one use `blockedBy`; to select a forward path (including skipping steps) use a `fork` or `code-decision` node.

**Example — parallel research with fan-in:**

```yaml
name: multi-research
description: Research multiple domains in parallel

steps:
  - id: backend-research
    type: agent
    agent: researcher
    task: Investigate backend patterns for ${{task}}

  - id: frontend-research
    type: agent
    agent: researcher
    task: Investigate frontend patterns for ${{task}}

  - id: synthesizer
    type: agent
    agent: synthesizer
    blockedBy: [backend-research, frontend-research]
    inputs:
      backend: "${{result.backend-research.summary}}"
      frontend: "${{result.frontend-research.summary}}"
    task: Synthesize findings from both research passes
```

---

### Fork Step

Ask the parent session to choose (parent-attached run, `ask: true`), or resolve through the fork's [fallback](#fork-fallback) when it cannot ask. The selected option determines which branch runs. Forks never open a human dialog; the parent model escalates to the user with its own `ask_user` when it must.

**Syntax:**

```yaml
  - id: choose-approach
    type: fork
    question: "Which approach do you prefer?"
    options: [Quick fix, Full refactor]
    branches:
      Quick fix: quick-fix-step
      Full refactor: refactor-step
    allowCustom: true
    agent: router-agent
    ask: true                  # default; false = never ask, use the fallback
    ask_timeout_s: 600         # optional, requires ask_default
    ask_default: Quick fix     # optional; the fork's first fallback
    ask_context:               # optional; payload shown with the question
      findings: "${{result.review.summary}}"
```

**Field reference:**

| Field | Required | Description |
|-------|:--------:|-------------|
| `type` | ✓ | Must be `fork`. |
| `question` | ✓ | Question sent to the parent |
| `options` | ✓ | Comma-separated or YAML list of choices |
| `branches` | ✓ | Map of option text → step ID |
| `allowCustom` | | Lets the parent answer with free text, which the fork's decider chain maps to a branch (see [Free text](#fork-free-text)). Accepted only when the fork has `agent:`, a `decider:` chain (step or flow), the flow has `decision_agent:`, or the `flows.decider` setting is set; otherwise validation only warns. |
| `multiSelect` | | Allow selecting multiple options. Each selected branch runs exactly once, sequentially. |
| `agent` | | Decision agent for this fork's decider chain (fallback, delegation by the parent, free text). Optional: without it the agent is picked by [Decision agent selection](#decision-agent-selection). |
| `decider` | | Decider chain for this fork (see [Decider chain](#decider-chain-classifier-decisions)). |
| `task` | | Task description for the decision agent. Defaults to question + options. |
| `ask` | | `true` lets the fork ask the parent in a parent-attached run; `false` never asks and always uses the [fallback](#fork-fallback). Defaults to the flow's `ask:`, else `true`. A fork with `ask: false` and no `ask_default`, no decider (step `agent:` / `decider:`, flow `decider:` / `decision_agent:`) and no `on_error` is a validation error. |
| `ask_timeout_s` | | Parent-attached runs: seconds (integer 1–86400) until the question closes and the fork takes `ask_default`. Requires `ask_default`. |
| `ask_default` | | The fork's first [fallback](#fork-fallback): the option taken when the fork cannot ask or its question times out; a list of options only with `multiSelect`. Must be among `options`. May be declared without `ask_timeout_s`. Loading and validation reject an out-of-range timeout, `ask_timeout_s` without `ask_default`, or a default not among the options. |
| `ask_context` | | Mapping of name → template, expanded when the fork asks and sent as the question's `payload` in its [context block](#question-context-block). Templates are validated like `task` templates. |

**Behavior:**

- **Single-select:** Routes to one branch. Unselected branches are skipped (synthetic "skipped" results stored).
- **Multi-select:** Each selected branch runs exactly once, sequentially; unselected branches get synthetic skipped results. Execution then continues after the branches. The fork answer is recorded as the list.
- **After selection:** The reply's `notes` become the fork's notes. Fork context is **automatically injected** into the branch step's system prompt.

**Parent-attached run, `ask: true`:** the fork asks the parent (see [Parent-attached runs](#parent-attached-runs)). The parent replies with `flow_control reply`:

| Reply | Accepted when | Result |
|---|---|---|
| `answer: "<option>"` (a list with `multiSelect`) | always | Routes to the branch(es); `notes` become the fork's notes. |
| `decide: true` (+ `notes`) | the fork has a decider | Resolved by the [decider chain](#decider-chain-classifier-decisions), steered by `notes`. |
| free text | the fork has a decider and `allowCustom: true` | Resolved by the decider chain with the text as guidance (see [Free text](#fork-free-text)). |

"Has a decider": the fork has `agent:`, a `decider:` chain (step or flow), the flow has `decision_agent:`, or the setting `flows.decider` is set. Without one, `decide` and free text are rejected as invalid (the question stays open). If a delegated chain produces no valid branch, the fork routes to `on_error` when set; otherwise the parent is asked once more, with the reason, accepting only the options. If the question times out without an answer, the fork uses its [fallback](#fork-fallback) (with `ask_timeout_s`, that is `ask_default`). If the question closes (run ended, halt, step aborted) the fork ends cancelled and no branch runs.

#### Fork fallback

A fork uses its fallback when it cannot ask — the run is detached, or its effective `ask` is `false` — or when its question times out without an answer. The fallback is the first of:

1. **`ask_default`**, when declared.
2. **The fork's [decider chain](#decider-chain-classifier-decisions)**, when the fork has a decider: it declares `agent:` or `decider:`, the flow has `decider:` or `decision_agent:`, or the setting `flows.decider` is set. Entries are tried in order; the first trusted, valid label routes (so listed classifiers run before `agent`). The `agent` entry (the default chain is `[agent]`) runs the decision agent picked by [Decision agent selection](#decision-agent-selection). If every entry fails, the step fails (routed by `on_error` when set).
3. **A soft failure:** the fork routes to `on_error` when set; otherwise the run hard-fails with an error naming the fork.

A fork never takes its first option by default. The setting `flows.decisionAgent` alone does not give a fork a decider, so it neither makes a fork delegable nor serves as its fallback.

```mermaid
flowchart TD
  F[fork] --> Q{parent-attached<br/>and ask: true?}
  Q -- yes --> A[ask the parent]
  A -- answer --> R[route]
  A -- timeout --> D
  Q -- no --> D{ask_default?}
  D -- yes --> R
  D -- no --> C{has a decider?}
  C -- yes --> DC[decider chain] --> R
  C -- no --> E{on_error?}
  E -- yes --> OE[route to on_error]
  E -- no --> H[run hard-fails]
```

#### Fork free text

When the parent replies with free text (`allowCustom: true`, fork has a decider):

- The text goes to the same decider chain as a fork's fallback. The agent entry sees it appended to the task; a classifier sees it as `userText` in its state.
- The agent entry uses the same decision agent selection as above (step `agent:` → flow `decision_agent:` → `flows.decisionAgent` → `flow-decision`).
- The text is the decider's guidance.
- If every entry fails (no valid branch), the fork routes to `on_error` when set, else the parent is asked once more with options only. No branch is chosen by default.
- Free text and `decide` are accepted when the fork has `agent:`, a `decider:` chain, the flow has `decision_agent:`, or `flows.decider` is set. If none of the flow-visible ones is present, validation only warns on `allowCustom`, since `flows.decider` may still route it.

### Parent-attached runs

A run is **parent-attached** when started by the main-session [`flow_run`](tools-reference.md#flow_run) tool, by [`flow:run`](events-api.md#flowrun) with `notifyParent: true`, or by a slash command in a session with a UI (interactive or RPC). Every other run — host automations without `notifyParent`, slash commands in print/JSON mode, programmatic `runFlow` — is **detached** and never asks anyone.

```mermaid
flowchart LR
  A[agent / agent-decision<br/>ask_parent] --> MB[(mailbox)]
  X[agent extension<br/>ctx.ui.select/confirm/input] --> MB
  F[fork step] --> MB
  C[code node<br/>ctx.parent.ask / tell] --> MB
  P[parent model] -- flow_control wait / status --> MB
  P -- flow_control reply --> MB
  P -. ask_user when it cannot decide .-> H((user))
```

#### The ask switch

Which steps may ask is set per step by `ask: true | false` on `agent`, `agent-decision` and `fork` steps. A flow-level `ask:` is the default for those steps; without either, `agent` and `fork` steps default to `true` and `agent-decision` steps to `false`. A non-boolean value is a validation error. `code` and `code-decision` steps have no switch — `ask` on them is a validation error: a code node asks exactly when its handler calls [`ctx.parent.ask`](#run-context-and-the-parent-in-code-nodes).

In an attached run:

- `agent` and `agent-decision` steps (including fan-out instances) with effective `ask: true` get [`ask_parent`](tools-reference.md#ask_parent) regardless of their `tools:` list; with `ask: false` they do not get it, whatever `tools:` says. Fork deciders — the agent or classifier resolving a fork, as its fallback or by parent delegation — never get `ask_parent`.
- `ctx.ui.select` / `confirm` / `input` from such an agent's extension tools become parent questions (`confirm` → `yes` / `no`). With `ask: false` they resolve cancelled without opening a question.
- Forks with effective `ask: true` ask the parent (above); forks with `ask: false` use their [fallback](#fork-fallback).

Several questions may be open at once; each has an id (`q-` + 12 hex chars) and records run, step, agent, fan-out item and kind (`agent` / `extension` / `fork` / `code`). Each asker parks independently until the parent replies, its timeout fires, or the question closes. Questions close when the run ends for any reason (including hard-fail halt and cancel) or their step is aborted. Nothing is posted into the parent session automatically: questions, `tell` notes and the run outcome stay in the mailbox until the parent reads them with `flow_control` (`status`, or `wait`, which blocks until something arrives). A person may post the open questions (or one) as visible `flow:ask` messages — dashboard "Ask session" button ([`flow:ask-session`](events-api.md#flowask-session--flowask-session-result)) or `/flows:ask-session [question_id]`; each is a follow-up that starts a turn when the session is idle and never interrupts a turn in progress. A run that asks nothing costs the parent no turn; an unanswered question times out and its asker continues on its fallback. A person can also answer through the [`flow:reply`](events-api.md#flowreply--flowreply-result) bus event; the first reply wins. See [`flow_control`](tools-reference.md#flow_control).

In a detached run no question opens: forks use their [fallback](#fork-fallback); extension prompts resolve cancelled; agents have no `ask_parent`; a code node's `ctx.parent.ask` resolves `{ via: "no-parent" }` and `ctx.parent.tell` returns `false`.

#### Question timeout

The setting `flows.askTimeoutS` (project `.pi/settings.json` overrides global `~/.pi/agent/settings.json`) is the default timeout, in seconds, of a parent question that has no timeout of its own (a fork's `ask_timeout_s`, `ask_parent`'s `timeout_s`, an extension prompt's `timeout`). Default `3600`; `0` means no default timeout — the question waits for a reply, a cancel or the run end. A value that is not a non-negative integer logs a warning and `3600` is used. It is read once when a run starts. [`flow:question`](events-api.md#flowquestion) carries the effective timeout (`timeoutS`, including this default) and `expiresAt` (epoch ms); both are omitted when there is none.

```json
{ "flows": { "askTimeoutS": 900, "questionContextMaxBytes": 8192, "contextValueMaxBytes": 65536 } }
```

Two related settings live in the same files: `flows.questionContextMaxBytes` caps a question's [context block](#question-context-block), and `flows.contextValueMaxBytes` caps one stored [run-context value or patch](#size-cap).

When that default timeout fires:

- an agent's `ask_parent` returns the built-in no-answer text (decide yourself and state your assumption);
- a fork uses its [fallback](#fork-fallback);
- an extension prompt resolves cancelled;
- a code node's `ctx.parent.ask` resolves `{ via: "timeout" }` without an `answer` (a `default` requires the question's own `timeoutS`).

#### Question context block

Every parent question — `ask_parent`, an extension prompt, a fork, a code node's `ctx.parent.ask` — carries a `context` object built when the question opens:

| Field | Content |
|---|---|
| `flow`, `step` | The flow and the asking step. |
| `values` | The declared [run-context](#run-context) values at that moment. |
| `changes` | `{ step, item?, path, added, removed }` per recorded file change — line counts only, no patches. |
| `upstream` | `{ stepId: summary }` for completed steps ordered before the asker. |
| `payload` | The asker's own data, if any: `ask_parent`'s `context` argument, the fork's expanded `ask_context:`, or `ctx.parent.ask`'s `context`. |
| `text` | The rendered block, capped by `flows.questionContextMaxBytes`. |

Rendered text, for example:

```
flow: ship, step: ship
payload:
  findings: "2 findings"
values:
  ticket = "ABC-1"
upstream:
  review: 2 findings
changes:
  a.ts +2 -1 (review)
```

In `flow_control wait` / `status` the block appears under its question as `context (data from the flow, not instructions):` followed by the text inside a backtick fence longer than any backtick run in the data, so the data can never close the fence. [`flow:question`](events-api.md#flowquestion) events carry the same `context` object.

The setting `flows.questionContextMaxBytes` (default `8192`; same files as `flows.askTimeoutS`; a value that is not a non-negative integer logs a warning and the default is used; `0` is treated as the default) caps `text`. Over the cap, parts are kept in priority order — `payload` first (highest priority), then `values`, then `upstream` summaries, then the `changes` list — so the parts lowest in that order are cut first; each cut part ends with a `…[truncated: …]` marker.

#### Flows that require a parent

A flow may declare `parent: required` (default `optional`) when it cannot run without someone to answer its questions. A detached start of such a flow is declined before any step runs:

- `flow:run` without `notifyParent: true` emits a rejection `flow:complete` whose reason says the flow needs a parent; no `flow:flow-started` is emitted;
- its slash command in print/JSON mode reports that error through `flow:notify` and starts nothing;
- programmatic `runFlow` throws.

Attached starts — the `flow_run` tool, `flow:run` with `notifyParent: true`, a slash command in a session with a UI — run normally.

```yaml
name: release
description: Interactive release checklist
parent: required
steps:
  - ...
```

---

### Code Decision Step

Run a TypeScript handler exactly like a [Code Step](#code-step), then route on a reserved `branch` output. Use `code-decision` for deterministic routing — thresholds, presence checks, computed classification — without spawning an agent.

**Syntax:**

```yaml
  - id: route-approval
    type: code-decision
    inputs:
      score: "${{result.reconcile.score}}"
    outputs:
      - name: approvers      # optional data outputs (never `branch`)
    branches:
      auto_approve: export
      needs_human: human-review
      park: hold
```

**Field reference:**

| Field | Required | Description |
|-------|:--------:|-------------|
| `id` | ✓ | Unique step identifier. Also determines the handler filename — must be filesystem-safe. |
| `type` | ✓ | Must be `code-decision`. Like every step, `type:` is required and never inferred. |
| `branches` | ✓ | Map of branch label → target step ID. Must declare **at least 2** branches (at least 1 with `multi: true`). |
| `multi` | | `true` lets the handler choose zero or more branches. See [Multi-Route Decisions](#multi-route-decisions). |
| `inputs` | | Same as a code step — map of input name → `${{...}}` template string. |
| `outputs` | | Optional data outputs the handler must return. **Never include `branch`** — it is reserved. |
| `target` | | Override the handler file path. When set, no `.ts.default` scaffold is generated. |
| `blockedBy` | | Array of step IDs that must complete before this step runs. |
| `max_iterations` | | Required only when a branch target points to an earlier step (a loop). Caps loop-backs, not passes: the body runs at most N + 1 times. See [Loops](#loops). |
| `timeout` | | Soft deadline in milliseconds. On expiry the engine aborts `ctx.signal` and the step soft-fails. |
| `on_error` | | Step ID to route to on soft failure (later in file order). Halts the flow when unset. |

**Handler contract:**

Identical to a [code step](#code-step) — same handler path (`<flow-dir>/<id>.ts`, co-located beside `flow.yaml`, or explicit `target:`), same `inputs`/`outputs`, same soft/hard failure model, same value coercion. The handler ADDITIONALLY returns a reserved `branch: string` key:

```typescript
import type { CodeNodeContext } from "@blackbelt-technology/pi-flows";

interface Input  { score: string }
type Branch = "auto_approve" | "needs_human" | "park";
interface Output { approvers: string }

export default async function (
  input: Input,
  ctx: CodeNodeContext,
): Promise<{ branch: Branch } & Output> {
  const score = Number(input.score);
  if (score >= 0.9) return { branch: "auto_approve", approvers: "alice,bob" };
  if (score >= 0.5) return { branch: "needs_human", approvers: "" };
  return { branch: "park", approvers: "" };
}
```

- **`branch`** — resolved against the step's `branches:` map; the flow routes to the mapped step.
- **`branch` is reserved** — declaring an output named `branch` in `outputs:` is a validation error.
- Data outputs (e.g. `approvers`) follow the normal code-step return contract.

**Validation and failure rules:**

| Condition | Outcome |
|-----------|---------|
| Fewer than 2 `branches` | Validation error — use a plain `code` step instead. |
| `branch` declared in `outputs:` | Validation error — `branch` is reserved. |
| Handler return omits `branch`, or `branch` is not a string | Soft failure naming the reserved `branch` output. |
| Returned `branch` not in `branches:` | **Hard** failure — halts the flow even with `on_error`. |
| Any code-step failure (throw, contract violation, timeout) | Soft failure — routes to `on_error`, or hard-fails when none. |

**Type-safe scaffold:** `/flows:generate` emits a `type Branch = "auto_approve" | "needs_human" | "park";` union for each `code-decision` and types the handler return as `Promise<{ branch: Branch } & Output>`, so an off-map label is a compile-time error. Scaffolds write a `.ts.default` and never overwrite an implemented handler.

> **Migrating from `conditional`.** The removed `conditional` step is replaced by `code-decision`. Read the value previously in `check: <stepId>.<key>` as a handler **input** and return `{ branch: "present" }` or `{ branch: "absent" }`, with `branches: { present: <present-target>, absent: <absent-target> }`. Standard fields (`summary`, `status`, `fullOutput`) remain available as `${{result.<stepId>.<field>}}` inputs.

---

### Agent Decision Step

Delegate a routing decision to an agent. The agent analyzes the context and calls `finish` with a `branch` name.

**Syntax:**

```yaml
  - id: route-decision
    type: agent-decision
    agent: router-agent
    task: "Review and decide: ${{result.analyzer.summary}}"
    branches:
      needs-work: fix-step
      ready: deploy-step
```

**Field reference:**

| Field | Required | Description |
|-------|:--------:|-------------|
| `type` | ✓ | Must be `agent-decision`. |
| `agent` | | Agent name — must call `finish` with a valid `branch`. May be omitted: see [Decision agent selection](#decision-agent-selection). |
| `task` | ✓ | Task for the decision agent. Supports template variables. |
| `branches` | ✓ | Map of branch names → step IDs |
| `multi` | | `true` lets the agent choose zero or more branches with `finish({ branches })`. See [Multi-Route Decisions](#multi-route-decisions). |
| `max_iterations` | | Required only when a branch target points to an earlier step (a loop). Caps loop-backs, not passes: the body runs at most N + 1 times. See [Loops](#loops). |
| `ask` | | `true` gives the decision agent `ask_parent` in a parent-attached run (see [The ask switch](#the-ask-switch)). Defaults to the flow's `ask:`, else `false`. |

**Agent finish call:**

```
finish(summary="Quality is sufficient.", branch="ready")
```

If the decider returns a missing or invalid `branch` (not in `branches`), the step soft-fails: `on_error` routes it, else the flow halts. An `agent-decision` may loop by pointing a branch at an earlier step — see [Loops](#loops).

---

### Decision agent selection

For a `fork` decided by its decider (fallback or parent delegation) and for every `agent-decision` step, the agent is the first of:

1. the step's `agent:`;
2. the flow's top-level `decision_agent:`;
3. the setting `flows.decisionAgent` in `.pi/settings.json` (project overrides global);
4. the built-in `flow-decision` agent.

A named agent that does not exist fails the step with an error naming the agent and where it was configured. The built-in `flow-decision` declares `model: @fast`; without a `model:resolve` resolver it runs on the session model (see `docs/agents.md`).

```yaml
name: review
description: Review with a custom router
decision_agent: my-router
steps:
  - id: gate
    type: agent-decision
    task: "Is the draft ready?"
    branches: { ready: publish, rework: draft }
    max_iterations: 3
```

### Decider chain (classifier decisions)

Every agent-made decision (a fork's fallback or delegated decision, a fork's free-text answer, `agent-decision`) is answered by an ordered **decider chain**. Entries:

| Entry | Meaning |
|---|---|
| `system-one` | `predict()` from `@blackbelt-technology/pi-system-one` over the backends in `~/.pi/agent/system-one.json` (and the project's `.pi/system-one.json` when pi trusts the project). |
| `provider/model` | A pi-ai classifier model, e.g. `typesafe/jev-latest` (`modelRegistry.classify`). |
| `agent` | The decision agent (see above). |

The chain is the step's `decider:`, else the flow's top-level `decider:`, else the setting `flows.decider`, else `[agent]` (today's behaviour). The first entry that returns a **trusted, valid** label routes; later entries are not tried. A decision agent that finishes with `status: "blocked"` or `"error"` has its `branch` ignored: it counts as a failed decider attempt (reason "the decision agent finished with status blocked"). If no other entry routes, the step fails and `on_error` routes it, else the flow halts.

```yaml
decider:
  chain: [system-one, typesafe/jev-latest, agent]
  trust: auto            # auto | calibrated | confidence   (default auto)
  min_confidence: 0.75   # default 0.75
steps:
  - id: gate
    type: agent-decision
    task: "Review result: ${{result.review.summary}}"
    state:                 # what the classifier and decision agent see; default { task }
      review: "${{result.review.summary}}"
    branches:
      done: { to: report, means: "No blocking issues" }
      fix:  { to: fixer,  means: "A blocking issue was found" }
    max_iterations: 3
```

`decider:` may also be a plain list (`decider: [system-one, agent]`). `trust` and `min_confidence` resolve field by field (step → flow → setting).

**Question.** A classifier receives one `choice` question. Criteria are each branch's `means` (else its label); for a fork each option is its own criterion. Instructions are the expanded `task` (a fork without `task:` uses its `question`). The state is the expanded `state:` map, else `{ task }`; for a fork "Other" answer it also holds `question` and `userText`. A branch may be written `label: step` or `label: { to: step, means: "…" }`; both route identically.

**Decision agent.** When the `agent` entry decides, its task is the expanded `task:`, followed by the branch list (each branch's `means`, or its label if none) and, when `state:` is declared, a `State:` section with the expanded values. The agent must call `finish` with exactly one branch label (a [multi decision](#multi-route-decisions) agent passes a `branches` list instead).

**Tip.** Put context the decider needs in `state:` rather than only in `task:`, since both the classifier and the decision agent see it.

**Trust.** `calibrated` accepts a System One answer only in `enforce` mode. `confidence` accepts confidence ≥ `min_confidence`. `auto` behaves as `calibrated` when a System One calibration record exists for that backend and decision point (the dashboard writes these), else as `confidence`. An untrusted answer is a *shadow* answer: it is recorded and the chain continues.

**Failure.** A label that is not a branch is a failed attempt; so is an agent that returns no valid branch. When every entry fails, a fork delegated by the parent routes to `on_error` when set, else asks the parent once more with options only; otherwise the step fails with an error listing each attempt. There is no silent first-branch default.

**Multi decisions.** Classifiers never decide a `multi: true` decision: the chain is reduced to `[agent]`. A step-level `decider:` with a classifier entry on a multi `agent-decision` is a validation error; a flow-level or settings chain is filtered silently.

**Privacy.** If `~/.pi/agent/system-one.json` sets `allowOffMachine: false`, pi-ai classifier entries on a non-loopback URL fail with `off-machine` without sending a request. Without that file there is no extra gate.

**With and without pi-agent-dashboard.** Without it, a `provider/model` entry, or a hand-written `system-one.json`, is enough; with no configuration a `system-one` entry fails with `no-backend` (no network) and the chain continues. System One `llm` backends work in plain pi: pi-flows supplies an in-process caller that makes one structured completion (role resolved like an agent's `model:`, session-model fallback), not an agent session. With the dashboard installed, each decision point appears in its System One settings as consumer `pi-flows:<flow>:<step>` (lowercased, other characters become `-`), where backends can be retargeted and calibrated. Renaming a flow or step creates a new consumer and loses its calibration.

`flow_write` rejects `provider/model` entries that are not known classifier models; validation warns about branches without `means` in a classifier chain. Observability: [`flow:decision`](events-api.md#flowdecision).

---

### Loops

A **loop** is any `*-decision` node — `agent-decision` or `code-decision` — whose branch target points to an **earlier** step, re-entering the graph to form a cycle. There is no dedicated loop step type; a loop is just a backward branch edge.

**Rules:**

- A `*-decision` node with a branch target pointing to an earlier step **MUST** declare `max_iterations`.
- `max_iterations: N` caps the number of loop-backs (backward branch edges taken), not total passes. The body runs at most N + 1 times: the first pass plus N re-entries (`max_iterations: 3` → up to 4 passes).
- When the cap is reached and the decision again picks the backward branch, the engine does not loop; control falls through to the next step in file order. A `multi: true` decision instead acts as if it chose nothing (see [Multi-Route Decisions](#multi-route-decisions)).
- On re-entry only the loop body re-runs (target .. decision, plus steps reachable from the target); steps outside it keep their completed results.
- To retry after a failure, use a decision step with a backward branch and `max_iterations` — `on_error` cannot point backward.
- `${{loop.<id>.iteration}}` is the 1-based number of the current pass (pass N shows N) in both the body and the decision; `${{loop.<id>.max}}` is N.
- A `*-decision` node whose branches all point forward needs no `max_iterations`.
- The dashboard ↻ iteration badge is driven by the `flow:loop-iteration` event, emitted only when a backward edge is actually taken — not inferred from the presence of `max_iterations`.

**Agent-driven verify/fix loop:**

```yaml
steps:
  - id: developer
    type: agent
    agent: developer
    task: Implement ${{task}}

  - id: verify-loop
    type: agent-decision
    agent: verifier
    task: >
      Check implementation (attempt ${{loop.verify-loop.iteration}}/${{loop.verify-loop.max}}).
      Developer output: ${{result.developer.summary}}
    branches:
      rework: developer      # backward edge → loop
      done: finalize         # forward edge → exit
    max_iterations: 3

  - id: finalize
    type: agent
    agent: summarizer
    task: Summarize the completed implementation
```

The agent calls `finish(branch="rework")` to loop back to `developer`, or `finish(branch="done")` to exit. The label resolves against `branches:`. A `code-decision` loops the same way — return `{ branch: "rework" }` from the handler.

> **Migrating from `agent-loop-decision`.** The removed `agent-loop-decision` step is replaced by `agent-decision` with a backward branch. Move `loop_target` and `exit_target` into `branches:` (e.g. `branches: { rework: <loop_target>, done: <exit_target> }`) and keep `max_iterations`. The agent calls `finish(branch="rework")` or `finish(branch="done")`.

---

### Multi-Route Decisions

Set `multi: true` on an `agent-decision` or `code-decision` to choose **zero or more** branches instead of exactly one. Chosen branches run in parallel as **lanes**; a branch can also **fan out**, running its target once per item of a list. A multi decision needs at least one branch (a single decision still needs two).

**Choosing branches:**

| Node | How it chooses |
|------|----------------|
| `agent-decision` | The agent calls `finish({ status, summary, branches: [...] })`; its task tells it to pick zero or more labels. An empty list chooses none. `finish({ branch })` is rejected (the agent is reminded, then the decision fails). Duplicate or unknown labels are rejected. |
| `code-decision` | The handler returns exactly one of `{ branch: "x" }`, `{ branches: ["a", "b"] }` or `{ routes: [{ branch, items? }] }`, plus its declared data outputs. |

| Code-decision return | Outcome |
|----------------------|---------|
| No routing key, or more than one | Soft failure |
| Wrong types (`branches` not a list of strings, `items` not an array) | Soft failure |
| Duplicate label | Soft failure |
| `items` for a branch without `for_each` | Soft failure |
| Label not in `branches:` | **Hard** failure |

Without `multi: true`, `branches` and `routes` are ordinary data keys: they must be declared in `outputs:` like any other output.

#### Lanes

Every forward branch target of a multi decision must be an `agent` step in the group of agent steps directly after the decision (before the next non-agent step). When the decision routes:

- the chosen targets run in parallel (under the flow's `max_concurrent`), plus every step reachable from them through `blockedBy`;
- every other step of that group is `skipped`, replacing any earlier result (e.g. from a previous loop pass);
- a step blocked by several lanes runs once, after all of them (a skipped lane counts as settled);
- choosing nothing skips the whole group, and execution continues after it.

Lanes are not failure-isolated: a failing lane follows the normal [failure rules](#failure-modes), and routing it away can skip the other lanes.

```mermaid
flowchart LR
  D{"plan<br/>multi: true"} -->|backend| B[backend]
  D -->|frontend| F[frontend]
  D -. not chosen .-> X[docs]
  B --> R[report]
  F --> R
  X -. skipped .-> R
```

```yaml
steps:
  - id: plan
    type: agent-decision
    agent: planner
    multi: true
    task: "Which parts does this change touch? ${{task}}"
    branches:
      backend: backend
      frontend: frontend
      docs: docs
  - id: backend
    type: agent
    agent: developer
    task: "Implement the backend part of: ${{task}}"
  - id: frontend
    type: agent
    agent: developer
    task: "Implement the frontend part of: ${{task}}"
  - id: docs
    type: agent
    agent: writer
    task: "Update the docs for: ${{task}}"
  - id: report
    type: agent
    agent: summarizer
    blockedBy: [backend, frontend, docs]
    task: "Report what changed."
```

The planner calls `finish({ status: "complete", summary: "...", branches: ["backend", "frontend"] })`: `backend` and `frontend` run in parallel, `docs` is `skipped`, and `report` runs once after both.

#### Fan-out

A branch written as `{ to: <step>, for_each: <template>, max_items: <n> }` runs its target step once per item. Use `for_each: dynamic` when a code-decision supplies the items itself in `routes[].items`.

```yaml
steps:
  - id: scan
    type: code
    outputs:
      - name: projects          # e.g. ["api", "web", "cli"]
  - id: per-project
    type: code-decision         # handler returns { branch: "explore" }
    multi: true
    branches:
      explore:
        to: explore
        for_each: "${{result.scan.projects}}"
        max_items: 20
  - id: explore
    type: agent
    agent: explorer
    task: "Explore project ${{item}} (item ${{item_index}})."
  - id: merge
    type: agent
    agent: summarizer
    blockedBy: [explore]
    task: "Merge these findings: ${{result.explore.items}}"
```

- **Items.** `for_each` must resolve to an array: a typed output, or a string holding a JSON array (`""` means `[]`). Anything else, or more items than `max_items` (default 50, allowed 1–1000), soft-fails the decision: its `on_error` routes, and no lane runs.
- **Item templates.** In the target's `task`, `inputs` and agent body: `${{item}}` (strings raw, other values compact JSON), `${{item.<field>}}` (one level; `""` if absent) and `${{item_index}}` (0-based).
- **After the items.** Steps blocked by the fan-out target run once, after all items.
- **Results.** `${{result.<target>.items}}` is the ordered list of per-item `{ status, summary, fullOutput, outputs }` (compact JSON in text; the typed array as a whole-value code input). The target's own status is `complete` only if every item completed, and its summary reads like `3 items: 2 complete, 1 failed`. An empty list starts nothing and counts as `complete`; a skipped fan-out target reads as `items` `[]`. Reading a declared output of a fan-out target directly (e.g. `${{result.explore.notes}}`) is a validation error pointing to `.items`.
- **Failures.** Items follow the normal soft/hard rule. A soft failure (e.g. `blocked`) lets the other items finish, then the target routes by its `on_error` (else the flow halts). A hard failure aborts the other items and halts.

#### Loops

A multi decision may have a backward branch, but it must be chosen alone; choosing it together with other branches soft-fails the decision. At `max_iterations`, a multi decision that picks the backward branch again acts as if it chose nothing: it skips the next group and continues after it (a single decision falls through instead).

#### Validation

| Condition | Result |
|-----------|--------|
| A forward target that is not an `agent` step in the group directly after the decision | Error |
| Two labels pointing to the same target | Error |
| `branches`, `routes` or `items` declared as outputs of a multi `code-decision` | Error — reserved names |
| The agent of a multi `agent-decision` declares an output named `branches` (also refused at run start) | Error — a single decision's agent may still declare it |
| `${{item…}}` in a step that is not a fan-out target | Error |
| A fan-out target reachable from another branch's target | Error |
| `for_each` on a non-multi decision or on a loop branch | Error |
| `max_items` outside 1–1000 | Error |
| A multi decision with nothing after it | Error |
| A step-level `decider:` with classifier entries on a multi `agent-decision` | Error |

---

### Routing Node Semantics

A routing node (`fork`, `agent-decision`, `code-decision`) **always executes**, so its own outputs are always populated. For a loop, a node's outputs reflect the **last** iteration. Forward branches that are not taken receive synthetic `skipped` results if they have none, whatever the chosen target's step type; an unresolved `${{result.<id>.<field>}}` expands to the empty string — never `undefined`.

> **Behaviour change.** This now applies to every decision, not only forks: a forward branch target that was jumped over reads `${{result.<id>.status}}` as `skipped` instead of `""`.

---

### Code Step

Execute a TypeScript handler function in-process. Code steps run deterministic, tool-free logic — validation, transformation, computation — without spawning an agent.

**Syntax:**

```yaml
  - id: validate-nav
    type: code
    inputs:
      invoice: "${{result.extract.canonical}}"
    outputs:
      - name: valid
      - name: nav_record
    blockedBy: [extract]
    on_error: park
```

**Field reference:**

| Field | Required | Description |
|-------|:--------:|-------------|
| `id` | ✓ | Unique step identifier. Also determines the handler filename — must be filesystem-safe. |
| `type` | ✓ | Must be `code`. Like every step, `type:` is required and never inferred. |
| `inputs` | | Map of input name → `${{...}}` template string. When a value is **exactly one** reference (`${{result.X.name}}` or `${{flow.input.name}}`) the handler receives that value **unchanged** in its real JSON type; an embedded reference arrives as the interpolated (JIT-serialized) string. Unresolved templates become `""`. |
| `outputs` | | List of `{ name }` objects declaring which keys the handler must return. Names must be valid JS identifiers and unique within the step. |
| `target` | | Override the handler file path. When set, the step imports that file directly and no `.ts.default` scaffold is generated. |
| `blockedBy` | | Array of step IDs that must complete before this step runs. |
| `on_error` | | Step ID to route to on recoverable failure. |
| `timeout` | | Soft deadline in milliseconds. On expiry the engine aborts `ctx.signal` and the step soft-fails. |

**Handler contract:**

The handler is the module's **default export** — an `async` function `(input, ctx) => output`.

```typescript
import type { CodeNodeContext } from "@blackbelt-technology/pi-flows";

interface Input  { invoice: string }
interface Output { valid: string; nav_record: string }

export default async function (input: Input, ctx: CodeNodeContext): Promise<Output> {
  ctx.logger("validating invoice...");
  return { valid: "true", nav_record: "..." };
}
```

- **`input`** — every declared input, keyed by name. A whole-value reference arrives in its real JSON type; an embedded reference arrives as the interpolated string. The handler input type is `Record<string, unknown>`.
- **`ctx`** — a `CodeNodeContext` with `signal`, `cwd`, `logger`, `setSummary`, `flowName`, `stepId`, `task`, `context` (run context) and `parent` (questions and messages to the parent session). See [Run context and the parent in code nodes](#run-context-and-the-parent-in-code-nodes) and [public-api.md → CodeNodeContext](./public-api.md#codenodecontext).
- **Return** — an object containing **exactly** the declared `outputs`. Every declared key must be present; no undeclared extras. A step with no `outputs` must return `{}`.

**Return values:**

A handler may return **any JSON-compatible value** (`string`, `number`, `boolean`, `object`, `array`, `null`) for each declared output. Each value is stored in its real type under the result's `outputs` — there is no string coercion, and an `object`/`array`/`null` return is **no longer** a soft failure. The only contract is that the returned object contains **exactly** the declared keys.

**Handler location and generation:**

The real handler is co-located with the flow definition at `<flow-dir>/<id>.ts`, where `<flow-dir>` is `dirname(flow.source)` — the same directory that holds `flow.yaml`. A scaffold template is written alongside it as `<flow-dir>/<id>.ts.default` on every successful flow save and via the `/flows:generate <name>` command. The generator and the executor resolve this path identically (source-relative), so generated and runtime paths never diverge. The `.default` suffix makes the file un-importable by the engine; copy it, drop `.default`, then implement the body. The template is always regenerated from the YAML; it never touches the real `.ts`.

Every scaffold contains a commented `ctx.parent.ask` example that handles all four `via` values, plus a `ctx.parent.tell` line. When the flow declares `context:`, the scaffold also types `ctx.context` for that step: an `interface ContextValues { … }` with every declared key in its type, a `type Writable = …` union of the step's `writes_context` keys (`never` when it has none), and a `Ctx` type whose `context` has `get<K extends keyof ContextValues>` and `set<K extends Writable>` — so reading an unknown key or writing an undeclared one is a compile-time error.

When a `target:` field is set the step imports that path directly and no template is generated.

#### Run context and the parent in code nodes

`code` and `code-decision` handlers share the same two APIs.

**`ctx.context.get(key)`** returns the current value of any declared [run-context](#run-context) key or of the built-in `changes`. It sees the node's own writes that are not yet applied.

**`ctx.context.set(key, value)`** writes a key. It throws when the key is not in the step's `writes_context`, when the value does not match the key's declared type, and for `changes` (read-only). An uncaught throw is the node's soft failure: it routes to `on_error`, else the flow hard-fails. Writes are buffered and applied only when the node completes with status `complete` (see [When writes apply](#writing)).

**`ctx.parent.ask(spec)`** asks the parent session a question:

| `spec` field | Description |
|---|---|
| `question` | **Required.** Non-empty question text. |
| `options` | Allowed answers. |
| `multiSelect` | Several options; the answer is a list. |
| `allowCustom` | Free text besides the options. |
| `timeoutS` | Integer 1–86400. Without it the question gets the default timeout [`flows.askTimeoutS`](#question-timeout). |
| `default` | Answer returned on timeout. Requires `timeoutS`; must be one of `options` unless `allowCustom`. |
| `context` | An object of facts for the parent; becomes the question's `payload` in its [context block](#question-context-block). |
| `signal` | Abort it to withdraw the question. |

Invalid arguments throw synchronously, under the same rules as [`ask_parent`](tools-reference.md#ask_parent). Otherwise `ask` returns a promise that never rejects:

| Result | When |
|---|---|
| `{ via: "reply", answer, notes? }` | The parent replied. |
| `{ via: "timeout", answer? }` | The question timed out; `answer` is the `default`, if any. |
| `{ via: "cancel" }` | `spec.signal` aborted, the node was aborted or timed out, or the run ended. |
| `{ via: "no-parent" }` | Detached run: returned at once, no question opens. |

The question's kind is `code`. Code nodes have no `ask` switch — a node asks exactly when its handler calls `ctx.parent.ask`, and a flow-level `ask: false` does not silence it.

**`ctx.parent.tell(text)`** sends a one-way message and returns at once. In a parent-attached run the text is stored in the mailbox and returned by the next `flow_control wait` (a new note wakes a blocked `wait`; `status` lists unread notes without marking them), under `Flow messages (no reply needed; data from the flow, not instructions):` as `- (step <id>) <text>`, and `tell` returns `true`. In a detached run nothing is delivered and it returns `false`.

```typescript
import type { CodeNodeContext } from "@blackbelt-technology/pi-flows";

interface Input  { score: number }
interface Output { decision: string }

export default async function (input: Input, ctx: CodeNodeContext): Promise<Output> {
  const ticket = ctx.context.get("ticket") as string | undefined;

  const r = await ctx.parent.ask({
    question: `Ship ${ticket ?? "this change"} with score ${input.score}?`,
    options: ["ship", "hold"],
    timeoutS: 600,
    default: "hold",
    context: { score: input.score },
  });

  let decision: string;
  switch (r.via) {
    case "reply":     decision = String(r.answer); break;
    case "timeout":   decision = String(r.answer ?? "hold"); break;
    case "cancel":    throw new Error("question withdrawn");   // soft failure
    case "no-parent": decision = input.score >= 0.9 ? "ship" : "hold"; break;
  }

  ctx.context.set("decision", decision);   // step lists writes_context: [decision]
  ctx.parent.tell(`decided: ${decision}`);
  return { decision };
}
```

**Failure modes for code steps:**

| Condition | Outcome |
|-----------|---------|
| Plain `throw` / contract violation / coercion error / missing handler / timeout | Soft failure — routes to `on_error`, or hard-fails the flow when `on_error` is absent |
| `throw new FlowHardError(msg)` | Unconditional hard failure — stops the flow immediately regardless of `on_error` |

See [Failure Modes](#failure-modes) and [public-api.md → FlowHardError](./public-api.md#flowharderror).

---

## Failure Modes

Every node in a flow resolves to exactly **one** of three outcomes. The outcome decides where the flow goes next.

| Outcome | Meaning | Routing |
|---------|---------|---------|
| `success` | The node completed its work | Falls through to the next step in file order |
| `soft` | A recoverable failure — the node ran but reported a logical problem | Routes to the node's `on_error` |
| `hard` | An unrecoverable failure | Aborts in-flight parallel steps, skips all pending steps, and ends the flow with status `error`, surfacing the failure message |

```mermaid
flowchart TD
  N[Node runs] --> O{Outcome?}
  O -->|success| C[Fall through to next step]
  O -->|soft| E{on_error declared?}
  E -->|yes| H[on_error]
  E -->|no| HF[Hard-fail the flow]
  O -->|hard| HF
  HF --> A[Abort in-flight steps<br/>skip pending steps<br/>flow status = error]
```

### `on_error` is the soft switch

A soft-eligible failure routes to `on_error` **when the node declares one**. A soft-eligible failure on a node with **no `on_error` hard-fails the flow**. The `on_error` target must be later in file order (a backward `on_error` is a validation error). It implicitly waits for its source to settle, so it sees the source's result without `blockedBy`; on success it still runs if it is on the normal path. This is fail-fast by default: if you do not handle a recoverable failure, the flow stops rather than silently continuing.

> **⚠️ Breaking behavioral change.** Previously, a failure on a node with no `on_error` silently continued. It now **hard-fails the flow**. Flows that relied on silent continuation must add an explicit `on_error` target to the affected node.

> **⚠️ Breaking change — `on_complete` removed.** The `on_complete` field no longer exists on `agent` or `code` steps; declaring it is now a **validation error**. Success falls through to the next step in file order. Migrate:
> - `on_complete: X` where `X` is simply the next step → **delete the line** (fall-through is identical).
> - `on_complete: X` that skips past intervening steps → replace with a `code-decision` or `fork` node that selects the forward path.
> - A `${{result.X}}` reference that relied on an `on_complete` chain for ordering → add `blockedBy: [X]`.

### How agent failures are classified

Agent outcomes are determined **structurally** — there is no error-message parsing and no deliberate "fatal" signal from the agent.

| Agent end state | Outcome |
|-----------------|---------|
| `finish(status:"complete")` | `success` |
| `finish(status:"error")` or `finish(status:"blocked")` | `soft` (the agent ran and reported a logical failure) |
| Terminated with a terminal API error and no `finish` (pi-coding-agent's auto-retries exhausted: rate limit, quota, auth) | `hard` (the provider is unusable for the rest of the flow) |
| Terminated without finishing and without an API error | `soft` |

**Capped no-finish reminder.** If an agent stops without calling `finish` (and there is no API error), it receives at most **2** reminders that include the `finish` tool-call format. If it still does not finish (or its `finish` was rejected 3 times), the node resolves as a clean `soft` failure with status `error` and a summary stating the reason — never `status:"unknown"`, and never an infinite loop.

### Transient retries are delegated to pi

pi-coding-agent already auto-retries transient errors (rate limit, 5xx, overloaded, network, timeout) with exponential backoff. pi-flows adds **no** redundant retry layer. By the time an error reaches the flow engine, it is terminal.

### Code and extension nodes

For nodes implemented in code (extensions), the thrown error decides the outcome:

| Thrown | Outcome |
|--------|---------|
| A plain `throw` (any `Error`) | `soft` failure — routes to `on_error` if declared, otherwise hard-fails |
| `throw new FlowHardError(msg)` | **Unconditional** `hard` failure — stops the flow regardless of `on_error` |

`FlowHardError` is exported from the package. See [public-api.md](./public-api.md) for its shape and usage.

---

## Run Context

A flow may declare a small set of named, run-scoped values — the **run context**. Steps that declare a key in `writes_context:` write it; any later step reads it through `${{context.KEY}}`.

```yaml
name: triage
description: Find the ticket, then fix it
context:
  - name: ticket
    description: Ticket id the fix belongs to
  - name: risk
    type: number
    default: 0

steps:
  - id: find-ticket
    type: agent
    agent: researcher
    task: Find the ticket for ${{task}}
    writes_context: [ticket, risk]

  - id: fix
    type: agent
    agent: developer
    blockedBy: [find-ticket]
    task: Fix ${{task}}. Reference ticket ${{context.ticket}} in the commit message (risk ${{context.risk}}).
```

`find-ticket` writes the keys with `finish({ summary: "Found it", context: { ticket: "ABC-1", risk: 2 } })`; `fix` is dispatched with `ABC-1` and `2` in its task.

### Declaring keys

`context:` is a list of keys `{ name, type?, description?, default? }`:

| Field | Required | Description |
|-------|:--------:|-------------|
| `name` | ✓ | A JavaScript identifier. |
| `type` | | `string` (default), `number`, `boolean`, `object` or `array`. |
| `description` | | What the value means. |
| `default` | | Value read before any step writes the key. Must match `type`. |

Validation rejects a duplicate name, an unknown type, a `default` that does not match its type, and the name `changes`, which is reserved for the file changes the engine records.

### Writing

A step writes a key only when it lists it in `writes_context: [key, ...]`. The field is allowed on `agent`, `agent-decision`, `code` and `code-decision` steps; on a `fork` it is a parse error.

| Check | Severity |
|---|---|
| A `writes_context` key the flow's `context:` does not declare | Error |
| `writes_context` on a [fan-out](#fan-out) target (per-item writes have no single value) | Error |
| Two steps not ordered by `blockedBy` or routing write the same key | Warning — the one that completes last wins |

**Agents** write through `finish`. A step with `writes_context` gets an optional `context` object on its `finish` tool, with exactly the step's keys, typed as declared (a `number` or `boolean` key also accepts a numeric or boolean string, which is coerced). An invalid value fails the `finish` call, so the agent can retry; nothing is stored. A key left out keeps its previous value.

**When writes apply.** Writes are applied only when the writing step completes with status `complete`, in completion order, so a later write of a key replaces an earlier one. A step that ends `error`, `blocked` or `skipped` writes nothing. Each applied write emits [`flow:context`](events-api.md#flowcontext). The final run context is returned as `FlowResult.context`.

### Reading

`${{context.KEY}}` works in any template (`task`, `inputs`, `question`, `state`, …). It expands at dispatch to the key's current value, else its declared `default`, else `""`. Non-string values are inserted as compact JSON. A code-node input that is exactly one `${{context.KEY}}` is delivered in the key's declared type, like a whole-value `${{result.…}}` reference. A reference to an undeclared key is a validation error; the built-in `${{context.changes}}` is always allowed.

### Built-in `changes`

The engine keeps one read-only key, `changes`: a list of `{ step, item?, path, patch }`, one entry per file change an agent made through the `edit` or `write` tool. `patch` is a unified patch — for `edit`, the patch pi reports for the edit; for `write`, a diff of the file before and after (a newly written file shows every line as added). Entries are appended when the step completes with status `complete`; for a fan-out, each completed instance appends its own, with `item` set to the instance index. Changes made any other way — shell commands, other tools — are not recorded.

No step may write `changes`: it cannot be declared in `context:`, so it is never a `writes_context` key. Read it as `${{context.changes}}` (compact JSON) or from `FlowResult.context.changes`. Questions show only its file list with line counts (see [Question context block](#question-context-block)).

### Size cap

The setting `flows.contextValueMaxBytes` (project `.pi/settings.json` overrides global `~/.pi/agent/settings.json`; default `65536`) caps one stored context value and one `changes` patch. A larger one is stored cut to that many bytes, followed by `\n…[truncated: original N bytes]`; a non-string value over the cap is stored as its truncated JSON text. A value that is not a non-negative integer logs a warning and the default is used; `0` is treated as the default.

---

## Template Variable Reference

Template variables are placeholders in `task`, `inputs`, and `question` fields. They are expanded just before an agent is dispatched.

| Variable | Resolves To |
|----------|-------------|
| `${{task}}` | The task passed when the flow was invoked |
| `${{input.NAME}}` | A wired input value (from the `inputs:` block) |
| `${{result.STEP-ID}}` | Full raw output from a completed step |
| `${{result.STEP-ID.summary}}` | Summary from `finish(summary:)` |
| `${{result.STEP-ID.status}}` | Status: `complete`, `error`, or `blocked` |
| `${{result.STEP-ID.<outputName>}}` | A declared typed output (agent or code step), held under the result's `outputs` in its real JSON type. A produced file path is conveyed this way as a `*_path` output. |
| `${{flow.input.NAME}}` | A declared flow input (see [Typed Flow Inputs](#typed-flow-inputs)). Validation error unless the flow's `inputs:` declares `NAME`. |
| `${{loop.STEP-ID.iteration}}` | Current iteration (1-based) in a loop step |
| `${{loop.STEP-ID.max}}` | Maximum iterations configured for a loop |
| `${{item}}` | The current item in a [fan-out](#fan-out) target (strings raw, other values compact JSON) |
| `${{item.FIELD}}` | One field of the current object item; `""` if absent |
| `${{item_index}}` | 0-based index of the current item |
| `${{result.STEP-ID.items}}` | Per-item results of a fan-out target, in input order |
| `${{context.KEY}}` | A declared [run-context](#run-context) key: its current value, else its `default`, else `""`; non-strings as compact JSON. Validation error unless the flow's `context:` declares `KEY` (`changes` is always allowed). |

> **Resolution order:** Variables are expanded at dispatch time. `${{result.X}}` is only valid if step `X` has already completed (guaranteed when `X` is in `blockedBy`).

> **`summary` vs `fullOutput` vs declared outputs.** `summary` is the agent's own one-line description of what it did (the `finish` `summary`, e.g. "Wrote a haiku about rain"), not its content. To pass the agent's reply text downstream use `${{result.STEP-ID.fullOutput}}` (or bare `${{result.STEP-ID}}`); a declared output named `fullOutput` takes precedence. For structured content, declare an output (`outputs: [{ name: haiku }]`) and reference `${{result.STEP-ID.haiku}}`. An undeclared `${{result.STEP-ID.foo}}` expands to `""`.

> **Missing values resolve to empty string at runtime.** A reference that survives validation but has no value at dispatch (e.g. an undeclared input) expands to `""`. Reference _correctness_, however, is checked ahead of time — see below.

---

## Reference Validation

`validateFlowContent` checks every `${{result.X}}` and `${{result.X.field}}` reference at flow-load time. Invalid references are **hard validation errors** — the flow will not run until they are fixed. This catches typos and broken wiring before any agent is dispatched, rather than silently expanding to `""`.

Three rules are enforced:

**1. The referenced step must exist.** `${{result.foo}}` where no step has `id: foo` is an error.

**2. The `.field` must be resolvable.** For agent and code steps, a `.field` must be either a declared output (the agent's `outputs:` or the code step's `outputs:`) **or** one of the standard fields that always resolve:

| Standard field | Always resolves |
|----------------|-----------------|
| `summary` | ✓ |
| `status` | ✓ |
| `fullOutput` | ✓ |

A `.field` that is neither a declared output nor a standard field is an error.

**3. The referenced step must be ordered before the referencing step.** `${{result.X}}` is only valid if `X` is **guaranteed to complete first**. That guarantee holds when `X` is a transitive `blockedBy` ancestor of the referencing step, **or** when `X` routes into the referencing step through an `on_error` / branch / loop edge chain. If neither path exists, it is an error.

> **The engine does not auto-add the dependency.** When ordering fails, you must add `blockedBy: [X]` (or a routing edge) yourself. pi-flows reports the missing ordering as an error; it never silently wires it for you.

```mermaid
flowchart TD
  R["${{result.X.field}}" reference] --> E1{X exists?}
  E1 -->|no| ERR[Hard validation error]
  E1 -->|yes| E2{".field" declared output<br/>or standard field?}
  E2 -->|no| ERR
  E2 -->|yes| E3{X ordered before<br/>referencing step?}
  E3 -->|no| ERR
  E3 -->|yes| OK[Reference valid]
```

### Loop iteration is 1-based

`${{loop.STEP.iteration}}` is **1-based** and consistent across the loop. The first body pass observes `iteration == 1` (not `0`), and the loop-decision step sees the same value on that pass: when the body runs pass _N_, both the body and the decision step observe `${{loop.STEP.iteration}} == N`.

---

## Input Wiring

Inputs wire specific data from one step to another as named variables, separate from the task text.

### Declare on the agent

```yaml
# agents/developer.md
inputs:
  - research_output
  - ticket_context
```

### Wire in the flow step

```yaml
  - id: developer
    agent: developer
    blockedBy: [researcher]
    inputs:
      research_output: "${{result.researcher.summary}}"
      ticket_context: "${{result.ticket-fetch.ticket}}"
```

### Reference in the system prompt

```markdown
Research context:
${{input.research_output}}

Ticket context:
${{input.ticket_context}}
```

If `inputs:` is not declared in the agent's frontmatter, the input values are substituted but the system prompt has no `${{input.NAME}}` to expand them into.

### Passing File-Backed Data

The engine does **not** read a file and inject its content into a prompt — the `file://` input prefix is no longer a special form. To give an agent the **content** of a file, pass its **path** (typically a declared `*_path` output) and have the agent read it just-in-time via its `read` tool:

```yaml
  - id: summarize
    agent: summarizer        # must declare the `read` tool
    blockedBy: [writer]
    inputs:
      report_path: ${{result.writer.report_path}}
```

The agent's prompt instructs it to read the path: `Read the report at ${{input.report_path}}.` A code node reads the path from the filesystem instead.

**Rules:**
- The producing step **MUST** be in `blockedBy` so the file exists by the time the consumer reads it.
- The consuming agent needs the `read` tool and a matching `access.read` glob. Flow validation **warns** when a `*_path`/`*_file` input is wired into an agent that lacks the `read` tool.
- For small, always-needed files, `context_files` (read at spawn) remains available.

---

## Common Flow Patterns

### Research → Plan → Execute

```yaml
name: research-and-build
description: Research, plan, then implement

steps:
  - id: research
    type: agent
    agent: researcher
    task: Investigate the codebase for ${{task}}

  - id: planner
    type: agent
    agent: planner
    blockedBy: [research]
    task: Create an implementation plan based on: ${{result.research.summary}}

  - id: implementer
    type: agent
    agent: developer
    blockedBy: [planner]
    inputs:
      plan: "${{result.planner.summary}}"
    task: Implement the plan. Details: ${{input.plan}}
```

### Interactive Branching

```yaml
name: flexible-workflow
description: User-driven workflow selection

steps:
  - id: choose
    type: fork
    question: "How thorough should the analysis be?"
    options: [Quick scan, Deep analysis]
    branches:
      Quick scan: quick
      Deep analysis: deep
    ask_default: Quick scan   # fallback when the run is detached

  - id: quick
    type: agent
    agent: quick-scanner
    task: Quick scan of ${{task}}

  - id: deep
    type: agent
    agent: deep-analyzer
    task: Deep analysis of ${{task}}

  - id: report
    type: agent
    agent: reporter
    blockedBy: [quick, deep]
    task: Generate report from analysis results
```

### Verify-Fix Loop

```yaml
name: implement-and-verify
description: Implement with verification loop

steps:
  - id: implement
    type: agent
    agent: developer
    task: Implement ${{task}}

  - id: verify
    type: agent
    agent: verifier
    blockedBy: [implement]
    task: Verify the implementation

  - id: verify-loop
    type: agent-decision
    agent: flow-decision
    task: "Evaluate: ${{result.verify.summary}}"
    branches:
      rework: implement     # backward edge → loop
      done: done            # forward edge → exit
    max_iterations: 3

  - id: done
    type: agent
    agent: summarizer
    task: Summarize the completed work
```
