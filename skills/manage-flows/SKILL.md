---
name: manage-flows
description: Create and edit pi-flows flows and agents from the main session. Use when the user wants to create a new flow, add or change an agent, or edit an existing flow/agent. Covers agent frontmatter, flow YAML, step types (agent, fork, agent-decision, code, code-decision), run context, asking the parent (ask switch, fork fallback, ctx.parent.ask/tell), model references, the flow_agents/flow_write tools, code-handler generation, faux tests for every flow, write locations, editing an existing flow vs creating one, and fixing validation errors.
---

# Manage Flows

You are creating and editing **pi-flows** flows and agents directly in this session. Tools that do the writing (each validates before writing and returns diagnostics on failure):

- `flow_agents` — `op: "list"` returns the agent catalog; `op: "write"` validates and writes an agent `.md` to `.pi/flows/agents/<name>.md` (filename derived from the agent's frontmatter `name`).
- `flow_write` — `namespace` (default `custom`), `name`, `content`. Validates and writes a flow to `.pi/flows/flows/<namespace>/<name>/flow.yaml` (the flow's own directory), which auto-registers as the `/<namespace>:<name>` command.
- `read` — read a skill's `SKILL.md` and its topic files when you need framework reference while authoring (skills are advertised in the prompt with their location).

These tools derive their write locations from the discovery convention — there is **no raw `path`**. Writing to a name that already exists overwrites it (that is how you edit).

> The manage-flows tools are **off by default**. They are active only when `flows.editFlow: true` is set in `.pi/settings.json` (project, when trusted) or `~/.pi/agent/settings.json` (global), toggled live with `/flows:edit-mode <on|off>`. If `flow_agents`/`flow_write` are not available, tell the user to enable edit mode and (if needed) restart the session.

## Goal

Produce a **valid, robust, minimal** flow (plus any agents it needs) that the engine can run unattended: every step has an explicit `type`, every input is wired, every fallible step is handled, produced work is verified in a loop, and the outcome is reported. Author **iteratively against the validator** — the tools validate before writing and never write partial output, so never assume the first write succeeded.

## DO

- **DO** declare an explicit `type:` on every step — the parser does **not** infer it and rejects a step that omits it.
- **DO** wire `on_error` on any step that can recoverably fail — an unhandled `soft` failure escalates to a `hard` halt that kills the whole flow.
- **DO** verify produced work with a decision node that loops back to a fixer, bounded by `max_iterations` (see **Verify/fix loop**).
- **DO** prefer deterministic `code`/`code-decision` for mechanical checks (parse, validate, run tests/lint); reserve agents for judgment or generation.
- **DO** give each agent least-privilege `tools` and the narrowest `access` globs; one agent, one role.
- **DO** wire **and** reference every declared input (`${{input.NAME}}`); keep the agent body and the step `inputs:` in lockstep.
- **DO** edit in place when a flow/agent is named — read it first, then write back under the **same** namespace + name.
- **DO** write a faux test (`flow.test.ts` next to `flow.yaml`) for **every** flow you create or change, in the same task (see **Testing flows**).
- **DO** pass data on as run context (`context:` + `writes_context`) when many later steps need the same value, and give questions the facts the parent needs (`ask_context:`, `ask_parent`'s `context`, `ctx.parent.ask({ context })`).
- **DO** set `ask: false` on agents that must never block on the parent, and give every fork a fallback (`ask_default`, a decider, or `on_error`).

## DON'T

- **DON'T** leave a fallible step without `on_error` unless halting the flow is genuinely intended.
- **DON'T** trust a single pass — always add a verify step.
- **DON'T** repurpose infrastructure agents (`flow-decision`, `project-context-reader`) for unrelated work.
- **DON'T** create a new flow/command when editing an existing one, and don't rename it unless asked.
- **DON'T** assume a write succeeded — read each diagnostic's `message`/`suggestion`, fix, and re-write.

## How it works (execution model)

Understand the runtime before authoring — the YAML you write is a **DAG of steps**, not a script.

- **Segments & parallelism.** The engine splits steps into segments. A contiguous run of plain `agent` steps executes as a **parallel DAG**: on each wave it dispatches every step whose `blockedBy` is satisfied, up to `max_concurrent` (default 4). Every non-agent node (`fork`, `agent-decision`, `code`, `code-decision`) runs as a **sequential** step between those DAG segments. So independent agents run concurrently; decisions and code nodes are serialization points.
- **Agent isolation.** Each agent runs in its own session with only its declared `tools` + `finish`, its `access` globs, and its own resolved model. It cannot see other agents' state. It **must** call `finish(...)` to return a structured result; the engine retries a couple of times if it forgets, then records a soft failure.
- **Forward-only data flow.** There is no shared mutable state. A step reads upstream results through wired `inputs:` and `${{result.STEP.field}}` templates. A producer must run *before* a consumer (via `blockedBy` or routing) — the validator enforces this ordering.
- **Routing on outcome.** Every node resolves to `success` → fall through to the next step in file order, `soft` → `on_error`, or `hard` → halt the whole flow. Decision nodes additionally pick a `branch`; a branch target pointing at an **earlier** step is a loop (bounded by `max_iterations`). Order steps with `blockedBy`; select forward paths with a `fork`/`code-decision`.
- **Determinism boundary.** `agent` nodes are non-deterministic (an LLM decides); `code`/`code-decision` nodes are deterministic TypeScript. Put judgment in agents, mechanics in code.

## Editing an existing flow vs creating a new one

**If a specific flow is named with this invocation — a command like `/custom:my-flow`, a flow file path, or a flow `name` — you are EDITING that flow.** Locate it, `read` it, change it, and write it back with `flow_write` under the **same namespace and name**. Do **not** create a new flow or a new command, and do not rename it unless the user asks.

Only create a new flow when no existing flow is named. The same rule applies to agents: an existing agent name = edit that agent in place via `flow_agents` `op: "write"`.

## Workflow

1. Determine the target. If a flow/agent is named (see above), it is an **edit** — read the current file first. Otherwise clarify what the new flow should do; ask if unclear.
2. Call `flow_agents` with `op: "list"` to see existing agents and their `inputs`, `outputs`, `source_type`. Reuse `built-in`/`local` agents where they fit.
3. For each role not already covered, author a purpose-built agent with `flow_agents` `op: "write"`. Do not repurpose infrastructure agents (`flow-decision`, `project-context-reader`) for unrelated tasks.
4. Author the flow with `flow_write`. Wire every declared input. Fix any validation diagnostics and retry.
5. For any `code`/`code-decision` node, implement its handler (see **Code handlers**).
6. Write or extend the flow's faux test, `flow.test.ts` next to `flow.yaml`, and run it (see **Testing flows**). Cover every fork/decision branch, every parent answer the flow can get, and the run-context values it writes.
7. Tell the user the resulting command name (`/<namespace>:<name>`).

## Principles

Apply these when authoring — they are the difference between a flow that limps and one that is robust.

1. **Always wire `on_error` on fallible nodes.** A `soft` failure with **no** `on_error` escalates to a **hard** halt that kills the entire flow. If a step can recoverably fail, route `on_error:` to a handler, retry, or fallback step. Only let a node hard-halt when continuing is genuinely pointless.
2. **Validate work with loops — never trust a single pass.** After any step that produces code, edits, or artifacts, add a *verify* step followed by a decision node that loops back to a *fixer* until it passes or hits `max_iterations`. This is the core pattern (see **Verify/fix loop** below). Prefer a deterministic `code-decision` verifier (runs tests/lint, returns a branch) over an agent verifier when the check is mechanical.
3. **Prefer `code`/`code-decision` for anything mechanical.** Schema/JSON validation, presence checks, parsing, running a linter or test command, computing a verdict — these are cheaper, faster, and reproducible as TypeScript handlers. Reserve agents for tasks needing judgment or generation.
4. **Make contracts explicit and machine-readable.** Declare `outputs` with `type`/`pattern` (e.g. a `verdict` constrained to `^(pass|fail)$`) so a downstream decision node can branch on a guaranteed shape instead of parsing free text.
5. **Least privilege.** Give each agent only the `tools` it needs and the narrowest `access.read`/`access.write` globs; add `bash.deny` for destructive commands. The guard blocks everything you do not grant.
6. **One agent, one role.** Author a purpose-built agent per role; do not overload a single agent or repurpose infrastructure agents (`flow-decision`, `project-context-reader`) for unrelated work.
7. **Wire and reference every input.** An unwired declared input is a validation **error**; a wired input never referenced as `${{input.NAME}}` is a **warning** (the value is silently lost). Keep the agent body and the step `inputs:` in lockstep.
8. **Parallelize independent work.** Omit `blockedBy` between steps that have no real data/order dependency so they run concurrently (up to `max_concurrent`). Only chain steps when one genuinely consumes another's output.
9. **Write cooperative code handlers.** Respect `ctx.signal` (abort/timeout), set a `timeout:` on long handlers, call `ctx.setSummary()`/`ctx.logger()` for card visibility, and return **exactly** the declared outputs (any JSON type — stored typed). Reserve `throw new FlowHardError(msg)` for truly unrecoverable conditions; a plain `throw` is a recoverable soft failure.
10. **Author iteratively against the validator.** The tools validate *before* writing and return diagnostics on failure — they never write partial output. Write → read each diagnostic's `message`/`suggestion` → fix → re-write. Never assume the first write succeeded.

### Verify/fix loop (the canonical robustness pattern)

```yaml
steps:
  - id: implement
    type: agent
    agent: implementer
    task: Implement ${{task}}
    on_error: report          # recoverable failure routes out, not halt
    outputs:
      - name: changed_paths   # declared typed output
        type: array

  - id: verify
    type: code                # deterministic: run tests/lint, emit a verdict
    inputs:
      touched: ${{result.implement.changed_paths}}   # whole-value ref → handler gets the real array
    outputs:
      - name: verdict         # "pass" | "fail"
      - name: report
    blockedBy: [implement]

  - id: gate
    type: code-decision       # or agent-decision for a judgment call
    inputs:
      verdict: ${{result.verify.verdict}}
    branches:
      fix: implement          # backward target → loops to the fixer
      done: report            # forward target → exits
    max_iterations: 3         # REQUIRED for the backward edge; engine forces exit at the cap

  - id: report
    type: agent
    agent: reporter
    task: "Summarize outcome. Verifier said: ${{result.verify.report}}"
```

The loop body references `${{loop.gate.iteration}}` / `${{loop.gate.max}}` to tell the agent how many tries remain.

## Agent files (`.md`)

YAML frontmatter + Markdown body (the system prompt).

```markdown
---
name: code-reviewer
description: Reviews source code for quality and correctness
model: anthropic/claude-sonnet-4-5
thinking: medium
tools: read, grep, find
inputs:
  - research_context
outputs:
  - name: findings
    description: Categorized issues found
  - name: verdict
    description: "pass" or "fail"
    type: string
    pattern: "^(pass|fail)$"
access:
  read:
    - "src/**"
  write:
    - "src/**"
  bash:
    deny:
      - "rm -rf *"
fork_session: false
context_files:
  - "AGENTS.md"
card:
  label: "Reviewer"
  metric: "default"
architect:
  use_when: "User wants code reviewed for quality"
  produces: "A findings report and a pass/fail verdict"
  depends_on: "An implementer must have produced code"
  domain: "review"
---

# System Prompt

You are a code reviewer. Task: ${{task}}
Context: ${{input.research_context}}
```

| Field | Required | Notes |
|-------|----------|-------|
| `name` | Yes | Unique. Filename = `<name>.md`. Referenced as `agent: <name>` in steps. |
| `description` | Yes | One line. Shown in catalog. |
| `model` | No | Optional; session model when omitted. See **Model references**. |
| `tools` | Yes | Comma-separated. Guard blocks anything not listed. Standard: `read, write, edit, grep, find, ls, bash, ask_user`. Declaring `skills:` auto-grants `read`; never list `skill_read` (it does not exist). |
| `thinking` | No | `off`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`. Overrides any `:level` suffix in `model`. |
| `skills` | No | Comma-separated skill names injected into the prompt. |
| `inputs` | No | Names → `${{input.NAME}}` in the prompt. Flow step must wire each one. |
| `outputs` | No | Names (or `{name, description, type?, pattern?}`). Become `finish` parameters and `${{result.STEP.NAME}}` downstream. `type: string\|number\|boolean` and `pattern: <regex>` validate the emitted value, which is then **stored as the declared type** (e.g. `92`, not `"92"`); `pattern` wins over `type`. |
| `fork_session` | No | `true` forks the operator's main-session conversation into the agent (falls back to a fresh in-memory session when the main session is not persisted). Default `false`. |
| `context_files` | No | Paths read at spawn and injected as `## Context: <path>` preamble sections. Missing/unreadable files are skipped. `AGENTS.md` is just one possible path. |
| `interactive` | No | `true` allows mid-task UI prompts. Default `false`. |
| `output` | No | Output file hint (display only). |
| `access` | No | `read`/`write` glob allowlists; `bash.deny` command patterns. `*` = segment, `**` = any depth. |
| `card` | No | `label`, `metric` (`default`/`files`/`tests`/custom), `role`. |
| `architect` | No | `use_when`/`produces`/`depends_on`/`domain` metadata surfaced in `flow_agents` `op: list`. |

## Model references

`model:` is optional and takes one of these forms:

| Form | Example | When |
|------|---------|------|
| single literal | `model: anthropic/claude-haiku-4-5:high` (or bare `claude-haiku-4-5`) | A specific model is required; optional `:thinking` suffix sets the thinking level. A literal that does not exist is an error. |
| single `@name` | `model: @my-alias` | Optional alias resolved by an installed `model:resolve` resolver (e.g. pi-agent-dashboard roles). Without a resolver, or when it rejects the name, the agent falls back to the session model per `flows.modelFallback`. |
| ordered list | `model: [@my-alias, anthropic/claude-haiku-4-5]` | The first entry that resolves is used; unresolvable `@name` entries are skipped. |
| omitted | *(no `model:` line)* | The agent runs on the session model. |

`@name` needs a resolver; otherwise it falls back per `flows.modelFallback` (`"session"` default, `"error"` to fail instead). Do not assume any particular `@name` exists. A `thinking:` field always overrides any `:thinking` suffix in `model`.

## Flow files (`.yaml`)

```yaml
name: my-flow              # REQUIRED
description: What it does   # REQUIRED
max_concurrent: 3          # optional (default 4)
task_required: true        # optional — prompt for task if invoked with no args
task_prompt: "Task:"       # optional

steps:
  - id: research
    type: agent
    agent: code-reviewer
    task: Review ${{task}}
```

`name` is the frontmatter name; the command name comes from the on-disk location (`namespace`/`name` you pass to `flow_write`). Every step needs a unique `id` **and an explicit `type:`** — the parser does not infer type and rejects any step that omits it. Steps run as a DAG: order is driven by `blockedBy` plus decision/`on_error` routing; on success a step falls through to the next step in file order.

### Step types

There are five: **agent · fork · agent-decision · code · code-decision**. Presence checks and loops are expressed with the decision nodes below.

1. **agent** — dispatch an agent. `ask: false` removes its `ask_parent` tool (see **Asking the parent**).
   ```yaml
   - id: impl
     type: agent
     agent: implementer
     task: Implement ${{task}}
     blockedBy: [research]
     inputs:
       ctx: ${{result.research.summary}}
     on_error: handler        # optional — soft-failure routing
   ```
2. **fork** — the parent session's model picks a branch (attached run); with nobody to ask it uses its fallback.
   ```yaml
   - id: choose
     type: fork
     question: Which strategy?
     options: [Fast, Full]
     branches: { Fast: fast-impl, Full: full-impl }
     agent: flow-decision     # decider: parent delegation (`decide`), free text, fallback
     ask_default: Fast        # first fallback: detached run, ask: false, or no reply in time
     ask_context:             # facts shown to the parent with the question
       plan: ${{result.plan.summary}}
     allowCustom: false
     multiSelect: false
   ```
   Branch keys must match `options` exactly. Fallback order: `ask_default`, then the decider chain, then `on_error` / hard fail — never the first option.
3. **agent-decision** — agent calls `finish({ branch })` to choose. Declare ≥2 branches (`label → stepId`).
   ```yaml
   - id: should-fix
     type: agent-decision
     agent: flow-decision
     task: "Iter ${{loop.should-fix.iteration}}/${{loop.should-fix.max}}. ${{result.verify.summary}}"
     branches:
       fix: fixer            # backward target (an earlier step) → loops
       done: finalize         # forward target → selects the exit path
     max_iterations: 3        # REQUIRED when any branch points backward
   ```
   A branch whose target is an **earlier** step re-enters that step (a loop) and MUST declare `max_iterations`; the engine forces exit at the cap.
4. **code** — run a deterministic TypeScript handler as a node (wired exactly like an agent).
   ```yaml
   - id: validate
     type: code
     inputs:
       invoice: ${{result.extract.canonical}}
     outputs:                # handler must return EXACTLY these keys
       - name: valid
       - name: nav_record
     timeout: 30000          # optional soft deadline (ms)
     blockedBy: [extract]
     on_error: handler        # optional — soft-failure routing
     # target: path/to/handler.ts   # optional; default path is convention-based
   ```
   See **Code handlers**.
5. **code-decision** — a `code` node that also routes on a reserved `branch` output. Declare ≥2 branches.
   ```yaml
   - id: route
     type: code-decision
     inputs:
       valid: ${{result.validate.valid}}
     branches:               # label → stepId (≥2)
       approve: finalize
       reject: notify
     outputs: []             # optional extra DATA outputs; "branch" is reserved
   ```
   The handler returns `{ branch: "<label>", ...declaredOutputs }`. A missing `branch` is a **soft** failure; an off-map `branch` is a **hard** failure (halts the flow). Use this for presence/absence checks (inspect a field, return a branch) and for backward-edge loops (same `max_iterations` rule as `agent-decision`).

### Failure model (all nodes)

Every node resolves to `success`, `soft`, or `hard`. `success` falls through to the next step in file order; `soft` routes `on_error`; `hard` aborts in-flight steps, skips pending ones, and ends the flow with status `error`. For agents this is classified structurally: `finish(complete)` → success, `finish(error|blocked)` → soft, no-finish with a terminal API error → hard. For code: a plain `throw` (or contract/coercion/missing-handler/timeout failure) is **soft**; `throw new FlowHardError(msg)` is **hard**.

### Template variables

Expanded in `task`, `inputs` values, `question`, `state` and `ask_context`. References are validated: an unknown step, output or context key is an error.

- `${{task}}` — the user task.
- `${{input.NAME}}` — input wired into this step.
- `${{result.STEP_ID.status|summary|fullOutput|OUTPUTNAME}}` — `STEP_ID` is the step `id`, not the agent name. Standard fields: `status`, `summary`, `fullOutput`; everything else is a declared output.
- `${{flow.input.NAME}}` — a typed flow-level input (see **Typed data** below).
- `${{loop.STEP_ID.iteration|max}}` — loop counters (1-based iteration; `max` = the node's `max_iterations`).
- `${{context.KEY}}` — a declared run-context key (current value, else its `default`, else `""`), or the built-in `changes` (see **Run context**).

Wire data between steps via `inputs:` (producer declares `outputs`; the consuming step supplies values). A producer must run *before* a consumer (via `blockedBy` or routing).

### Typed data

- **Outputs are stored as real JSON types** (string/number/boolean/object/array/null) — not stringified.
- **Whole-value reference → typed delivery.** When a code-node input value is *exactly* `${{result.X.NAME}}` or `${{flow.input.NAME}}` (no surrounding text), the handler receives that value **unchanged** (object/array/etc.). Embedded in other text, it is interpolated as **compact JSON** (JIT serialization); the same JIT rule applies inside agent prompts/tasks. Strings pass through verbatim.
- **Typed flow inputs.** A flow may declare `inputs:` in its frontmatter — a map of `NAME: { type: string|number|boolean|object|array, required?: true }`. A run started with a structured inputs object is validated against it (missing `required` / wrong type fails the run); values are referenceable as `${{flow.input.NAME}}`.
- **File-backed data is passed as a path, not injected.** There is no `file://` injection. Pass a path (typically a `*_path` output) and have the consumer read it: an agent via its `read` tool (give it `read` + an `access.read` glob — a `*_path` input wired into an agent without `read` is a validation **warning**), a code node via the filesystem.

## Code handlers

A `code`/`code-decision` node runs the **default export** of a `.ts` module, invoked `(input, ctx)`:

- `input: Record<string, unknown>` — the step's declared `inputs`. A whole-value reference is delivered as its real type; an embedded reference is a JIT-serialized string (see **Typed data**).
- return — an object containing **exactly** the declared `outputs`, each holding any JSON-compatible value (string/number/boolean/object/array/null — stored typed, not stringified). A missing or undeclared key is a soft failure. A `code-decision` also returns `branch: "<label>"`.
- `ctx: CodeNodeContext` — `signal` (cooperative abort; respect it, and a `timeout:` aborts it), `cwd`, `logger(msg)` (program-log output, surfaced on the node's card), `setSummary(text)`, `flowName`, `stepId`, `task`, `context` (`get` / `set`, see **Run context**) and `parent` (`ask` / `tell`, see **Asking the parent**).
- failure: a plain `throw` (or a contract/coercion/timeout/missing-handler failure) is **soft** (routes `on_error`); `throw new FlowHardError(msg)` is **hard** (halts the flow). Import `FlowHardError` from `@blackbelt-technology/pi-flows`.

### Where the template generates

Each flow is a **self-contained directory** — `.pi/flows/flows/<namespace>/<name>/flow.yaml` — and its code handlers live in that **same directory**. For every **convention-based** `code`/`code-decision` node (no explicit `target:`), pi-flows writes an inert reference template next to `flow.yaml`:

```
.pi/flows/flows/<namespace>/<name>/<id>.ts.default
```

where `<id>` is the step `id`. It is **rewritten on every `flow_write`** (and via `/flows:generate <flow>`) to stay in sync with the node's `inputs`/`outputs`/`branches`. The real `<id>.ts` is **never** overwritten. A node with an explicit `target:` gets no template — the author owns that file. Handlers resolve relative to the flow's own directory (`dirname(flow.source)`), so the generated and runtime paths are always identical.

### How to write the handler

Copy the template, drop `.default`, implement the body (in the flow's own directory):

```
cd .pi/flows/flows/<namespace>/<name>
cp <id>.ts.default <id>.ts
```

The generated scaffold for a `code` node (inputs `{invoice}`, outputs `[valid, nav_record]`):

```ts
import type { CodeNodeContext } from "@blackbelt-technology/pi-flows";

interface Input { invoice: string }
interface Output { valid: string; nav_record: string }

export default async function (input: Input, ctx: CodeNodeContext): Promise<Output> {
  // TODO: implement code node "validate"
  // Ask the parent session (never rejects; a detached run resolves "no-parent" at once):
  // const r = await ctx.parent.ask({ question: "Proceed?", options: ["yes", "no"], timeoutS: 300, default: "no", context: { /* facts */ } });
  // ... (switch on r.via: "reply" | "timeout" | "cancel" | "no-parent"; ctx.parent.tell("note"))
  return { valid: "", nav_record: "" };
}
```

When the flow declares `context:`, the scaffold also types `ctx.context` (`interface ContextValues`, `type Writable`): `get` by key, `set` only the node's `writes_context` keys with their declared types.

For a `code-decision` node (inputs `{valid}`, branches `{approve, reject}`) the scaffold adds a typed `Branch` union so a wrong label is a compile error:

```ts
import type { CodeNodeContext } from "@blackbelt-technology/pi-flows";

type Branch = "approve" | "reject";
interface Input { valid: string }
interface Output {}

export default async function (input: Input, ctx: CodeNodeContext): Promise<{ branch: Branch } & Output> {
  // TODO: implement code node "route"
  return { branch: "approve" };
}
```

Keep the `interface Input`/`Output` blocks in sync with the YAML — if they drift from the declared `inputs`/`outputs`, `flow_write`/`/flows:generate` emit a non-fatal **drift warning** (runtime shape validation is the backstop). Handlers run in-process via dynamic import (jiti handles `.ts`).

## Run context

Declared, run-scoped values that any step writes and any later step reads as a default — instead of wiring the same `${{result.X.y}}` through every step.

```yaml
name: triage
description: find the ticket, then fix it
context:
  - name: ticket                 # type defaults to string
  - name: risk
    type: number                 # string | number | boolean | object | array
    default: 0
steps:
  - id: find
    type: agent
    agent: researcher
    task: Find the ticket for ${{task}}
    writes_context: [ticket, risk]
  - id: fix
    type: agent
    agent: developer
    blockedBy: [find]
    task: Fix ${{task}} for ticket ${{context.ticket}} (risk ${{context.risk}})
```

- **Write** — only keys listed in the step's `writes_context` (agent, agent-decision, code, code-decision; not forks, not fan-out targets). An agent writes with `finish({ summary, context: { ticket: "ABC-1" } })`; a code handler with `ctx.context.set("risk", 3)` (an undeclared key or wrong type throws → soft failure).
- **When** — writes apply only if the step completes (`complete`), in completion order: a later write replaces an earlier one. Two unordered writers of one key get a validation warning.
- **Read** — `${{context.KEY}}` anywhere a template is allowed; `ctx.context.get("KEY")` in code. A whole-value code input `"${{context.KEY}}"` arrives in its declared type.
- **`changes`** (built-in, read-only) — `{ step, item?, path, patch }` per file an agent changed through `edit`/`write` (shell changes are not recorded). Questions show only paths with `+n -m`.

## Asking the parent

A run started by `flow_run`, by `flow:run` with `notifyParent: true`, or by a slash command in a session with a UI is **attached**: its questions go to the main session's model (which may ask the user). Every other run is **detached** and never asks. `parent: required` at flow level refuses a detached start.

**Ask switch** — `ask: true | false` on `agent`, `agent-decision` and `fork` steps; a flow-level `ask:` sets the default (`agent`/`fork` default `true`, `agent-decision` `false`). Code nodes have no switch: they ask exactly when the handler calls `ctx.parent.ask`.

- **Agents** — `ask: true` adds the `ask_parent` tool (and routes extension prompts to the parent); `ask: false` removes it, so an agent that must never block simply cannot ask. Each agent's prompt says whether it can ask. Fork deciders never get `ask_parent`.
  ```yaml
  - id: implement
    type: agent
    agent: developer
    task: Implement ${{task}}
    ask: false                # never blocks on the parent; decides and states assumptions
  ```
- **Forks** — `ask: true` asks the parent (who may reply, or `decide` to delegate to the decider). No answer possible (detached, `ask: false`, or no reply before the timeout) → **fallback**: `ask_default`, else the decider chain, else `on_error` / hard fail. Validation rejects `ask: false` with no fallback.
- **Context with every question** — the parent sees a block with the run-context values, changed files, upstream step summaries and the asker's payload: fork `ask_context:` (templates), `ask_parent({ question, context: { … } })`, or `ctx.parent.ask({ context })`.
- **Timeouts** — a question without its own timeout closes after `flows.askTimeoutS` (default 3600 s).

**Code nodes** ask with an awaitable call that never rejects:

```ts
import type { CodeNodeContext } from "@blackbelt-technology/pi-flows";

export default async function (input: { diff: string }, ctx: CodeNodeContext): Promise<{ applied: boolean }> {
  ctx.parent.tell(`Schema diff: ${input.diff}`);            // one-way note (false when detached)
  const r = await ctx.parent.ask({
    question: "Apply the 3 pending migrations?",
    options: ["apply", "skip"],
    timeoutS: 300,
    default: "skip",
    context: { diff: input.diff },                          // shown to the parent
  });
  switch (r.via) {
    case "reply": return { applied: r.answer === "apply" };
    case "timeout": return { applied: r.answer === "apply" }; // r.answer is the default
    case "cancel": throw new Error("run stopped while asking");
    case "no-parent": return { applied: false };              // detached: decide here
  }
}
```

## Testing flows

**Every flow you create or change gets a faux test in the same task:** `flow.test.ts` next to its `flow.yaml`, written with `@blackbelt-technology/pi-flows/testing`. It runs the real engine against scripted model responses — no network, no credentials.

- Cover **every branch** of every fork and decision, **every parent answer** the flow can get (reply, `decide`, `"timeout"`), the detached fallback, and the **run-context values** it writes.
- `runFauxFlow({ flow, agents, responder, parent?, codeHandlers? })` — `responder(task, model, context)` returns each agent turn (`scriptFinish({ status, summary, branch?, context?, ...outputs })`, `scriptAskParent({ question })`); `parent(q)` answers questions (`{ answer }`, `{ decide: true }`, `"timeout"`, `"cancel"`); no `parent` = detached run.
- Assert on `run.results`, `run.questions` (with `context` and `closed`), `run.tells` and `run.context`.
- Vitest's default `include` picks up `.pi/flows/**/flow.test.ts`; if the project overrides `test.include`, add `".pi/flows/**/*.test.ts"`.

### Example test

```ts
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeAgent, parseFlowYamlString, runFauxFlow, scriptFinish } from "@blackbelt-technology/pi-flows/testing";

const flow = parseFlowYamlString(readFileSync(join(__dirname, "flow.yaml"), "utf8"), "flow.yaml");
const agents = ["reviewer", "fixer", "shipper"].map((name) => makeAgent({ name, model: "faux/faux-1" }));

// Every agent turn: the reviewer reports a finding and writes the ticket; the others just finish.
const responder = (task: string) =>
  /review/i.test(task)
    ? scriptFinish({ status: "complete", summary: "1 finding", context: { ticket: "ABC-1" } })
    : scriptFinish({ status: "complete", summary: "done" });

describe("review-ship flow", () => {
  it("the parent picks fix: the fixer runs, the question carries the review", async () => {
    const run = await runFauxFlow({ flow, agents, responder, parent: () => ({ answer: "fix" }) });
    expect(run.results.fix.status).toBe("complete");
    expect(run.results.ship.status).toBe("skipped");
    expect(run.questions[0].context?.values).toEqual({ ticket: "ABC-1" });
    expect(run.questions[0].context?.upstream).toEqual({ review: "1 finding" });
  });

  it("the parent picks ship", async () => {
    const run = await runFauxFlow({ flow, agents, responder, parent: () => ({ answer: "ship" }) });
    expect(run.results.ship.status).toBe("complete");
    expect(run.results.fix.status).toBe("skipped");
  });

  it("detached: the fork falls back to ask_default (fix)", async () => {
    const run = await runFauxFlow({ flow, agents, responder });
    expect(run.questions).toEqual([]);
    expect(run.results.fix.status).toBe("complete");
    expect(run.context.ticket).toBe("ABC-1");
  });
});
```

The flow it tests:

```yaml
name: review-ship
description: review, then the parent decides to fix or ship
context:
  - name: ticket
steps:
  - id: review
    type: agent
    agent: reviewer
    task: Review ${{task}}
    writes_context: [ticket]
  - id: decide
    type: fork
    blockedBy: [review]
    question: "Review of ticket ${{context.ticket}}: fix or ship?"
    options: [fix, ship]
    ask_default: fix
    ask_context:
      finding: ${{result.review.summary}}
    branches:
      fix: fix
      ship: ship
  - id: fix
    type: agent
    agent: fixer
    task: Fix ${{task}} (ticket ${{context.ticket}})
  - id: ship
    type: agent
    agent: shipper
    task: Ship ${{task}}
```

## Write locations (discovery)

| Content | Tool | Lands at |
|---------|------|----------|
| Agent | `flow_agents` `op: write` | `.pi/flows/agents/<name>.md` |
| Flow | `flow_write` | `.pi/flows/flows/<namespace>/<name>/flow.yaml` → `/<namespace>:<name>` |
| Code handler | (you / `/flows:generate`) | `.pi/flows/flows/<namespace>/<name>/<id>.ts` (same dir as `flow.yaml`) |

Each flow is a self-contained directory: `flow.yaml` plus its co-located handlers. Deleting a flow removes the whole directory. Project-local definitions (`.pi/flows/`) override package and built-in ones.

## Fixing validation errors

Both writing tools validate before writing. On failure they return `{ written: false, diagnostics: [...] }` and write nothing. Read each diagnostic's `message` and `suggestion`, fix the content, and call the tool again. Common cases:

- **Missing required field** (`name`, `description`, `tools` for agents — `model` is optional, session model when omitted; `name`, `description` for flows) → add it.
- **"Agent not in catalog"** → the flow references an agent that does not exist. Create it with `flow_agents` `op: write`, then retry `flow_write`.
- **Unwired declared input** → add the missing key to the step's `inputs:` block.
- **Bad reference / routing target** → every `blockedBy`, `branches` target, and `on_error` must point at an existing step `id`; fix the typo.
- **Decision node with <2 branches**, or a backward branch with no `max_iterations` → add the missing branch / `max_iterations`.
- **Reserved output `branch`** declared as a data output on a `code-decision` → remove it from `outputs` (it is the routing key).
- **Unknown tool in `tools:`** → use a valid tool name (see the standard list above) or an extension-registered tool name.
- **Invalid YAML** → fix indentation/quoting; re-validate.
- **Undeclared context key** in `writes_context` or `${{context.KEY}}` → declare it under the flow's `context:` (or fix the typo).
- **`ask: false` fork with no fallback** → add `ask_default`, an `agent:`/`decider:`, or `on_error`.
- **`ask` on a code node** → remove it; a code node asks only when its handler calls `ctx.parent.ask`.
