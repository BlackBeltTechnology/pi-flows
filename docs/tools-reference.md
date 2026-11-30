# Tools Reference

pi-flows registers a set of tools that are exposed to agents running inside flow sessions. Tools are divided into two primary contexts: the **main session** (available to the user-facing LLM) and **subagent sessions** (available only to agents spawned by a flow).

---

## Overview

| Tool | Context | Registered by |
|------|---------|--------------|
| `ask_user` | Main session | `registerAskUserTool` |
| `subagent` | Main session | `registerSubagentTool` |
| `flow_run` | Main session | `registerFlowRunTool` |
| `flow_control` | Main session | `registerFlowControlTool` |
| `finish` | Subagent sessions | Guard extension (per-session) |
| `ask_parent` | `agent` / `agent-decision` steps with `ask: true` in a parent-attached run | Engine (per-spawn) |
| `flow_agents` | Main session (inactive by default) | `registerFlowAgentsTool` |
| `flow_write` | Main session (inactive by default) | `registerFlowWriteTool` |

> **Inactive by default:** `flow_agents` and `flow_write` are registered in the main session but remain inactive until enabled via the `flows.editFlow` setting in `.pi/settings.json`. pi-flows computes the effective value at the start of every agent turn (project `.pi/settings.json`, honored regardless of project trust, overrides global `~/.pi/agent/settings.json`; a top-level `flowsEditFlow` boolean is accepted as an alias; default when unset is disabled) and activates or deactivates the two tools accordingly, so an out-of-band change (e.g. hand-editing the settings file while a session is running) flips the tools on the next agent turn without a restart; the re-check is change-gated (no effect when the resolved value is unchanged). The same per-turn value also decides whether the packaged `manage-flows` **skill** is visible in the model's prompt (computed in memory; no skill file is written to the project). This gating mechanism prevents accidental authoring operations in non-authoring contexts.
>
> **Toggle it live:** run `/flows:edit-mode <on|off>` (or have a dashboard emit the inbound `flow:set-edit-mode { enabled: boolean }` event). Both converge on one handler that writes `flows.editFlow` to the project `.pi/settings.json` (skipped when already set) and reconciles `flow_agents`/`flow_write` to match; there is no reload. The change — tools and `manage-flows` skill visibility alike — takes effect from the next agent turn. The skill itself is always reachable via `/skill:manage-flows`. See [flow-authoring.md](flow-authoring.md) and [events-api.md](events-api.md).

The main session also exposes `flow_results` (registered by the flow-context sub-extension) for read-only inspection of flow results and run state — see below.

External packages can add tools to subagent sessions via `flow:register-tool`. See [events-api.md](events-api.md#flowregister-tool).

---

## Main Session Tools

### `ask_user`

Ask the user a structured question. Supports free-text input, single-select, and yes/no confirm.

**Available in:** Main session only. Flow agents never ask the human directly: they ask the parent session with [`ask_parent`](#ask_parent), and the parent model escalates with `ask_user` when it cannot decide.

**Parameters:**
```typescript
{
  question:     string;                            // The question text
  type:         "input" | "select" | "confirm";   // Interaction type
  options?:     string[];                          // Choices for "select"
  multiSelect?: boolean;                           // Allow multiple selections (select only)
  allowCustom?: boolean;                           // Append "Other (describe)" option (select only)
  defaultValue?: string;                           // Pre-filled default (input only)
}
```

**Returns:**
```typescript
{ answer: string | string[] | boolean }
```

For `confirm`, `answer` is `true` or `false`. For `multiSelect`, `answer` is an array of selected strings. For `allowCustom` with "Other (describe)", the agent receives the user's free-text description.

---

### `flow_run`

Start a flow in the background as its orchestrator. The run is **parent-attached**: questions from its agents, extension prompts and forks come back to this session (see [Parent-attached runs](flows.md#parent-attached-runs)).

**Available in:** Main session.

**Parameters:**
```typescript
{
  flow:    string;                    // Flow command name, e.g. "batch:apply"
  task?:   string;                    // Task text
  inputs?: Record<string, unknown>;   // Typed flow inputs
}
```

**Returns:** at once with `details.runId` while the flow runs. Dispatches through the same path as [`flow:run`](events-api.md#flowrun) with `notifyParent: true`, so the same pre-start checks apply (flow exists, no run active, gate, typed inputs). A declined dispatch returns `isError: true` with the decline reason — the same text the rejection `flow:complete` carries (also emitted). A missing `task` on a `task_required` flow is an argument error; nothing is dispatched.

Nothing is posted into this session automatically — not questions, not `tell` notes, not the run outcome. Read them with `flow_control` (`status` / `wait`; use `wait` in print mode) and answer questions with `flow_control reply`. A person may post the open questions as a `flow:ask` message (dashboard "Ask session" button / [`flow:ask-session`](events-api.md#flowask-session--flowask-session-result), or `/flows:ask-session`). A run that asks nothing costs the parent no extra turn.

---

### `flow_control`

Drive the parent-attached run started with `flow_run` (or `flow:run` with `notifyParent: true`, or a slash command in a UI session).

**Available in:** Main session.

**Parameters:**
```typescript
{
  action:       "wait" | "reply" | "status" | "cancel";
  timeout_s?:   number;                 // wait: default 300, max 600
  question_id?: string;                 // reply (single)
  answer?:      string | string[];      // reply: option, list (multiSelect) or free text
  notes?:       string;                 // reply: notes / steering for a delegated fork
  decide?:      boolean;                // reply: delegate a fork to its decider
  replies?:     Array<{ question_id: string; answer?: string | string[]; notes?: string; decide?: boolean }>;
}
```

**Actions:**
- `wait` — returns at once with the open questions not returned by an earlier `wait`, unseen `tell` notes (`details.notes`, rendered as "Flow messages") and the run outcome if not yet returned; otherwise blocks until a new question, a new note, the run end, the timeout or abort. Questions already returned stay listed as "still open" but never end a later wait. With no attached run and nothing unreported it returns at once (`nothingToWait`).
- `reply` — one answer (`question_id` + `answer` or `decide`) or several (`replies`). Per question: `answered`, `invalid` (with the reason and the valid options; the question stays open) or `not_pending` (closed, timed out, or unknown). Each accepted answer resumes its asker.
- `status` — run id, flow, node statuses (from the read-only run-state projection, as `flow_results runs`), open questions and the run's unread notes (`details.notes`). Read-only, marks nothing seen: a later `wait` still returns them. With no active run: the "No parent-attached run" text plus `Last run:` with the last outcome and unread notes (`details.outcome`, `details.notes`).
- `cancel` — cancel the run; it ends `aborted` and its open questions close.

`cancel` acts only on a parent-attached run: with none active (or a detached run active) it reports "No parent-attached run is active" and the run keeps going.

**Answer rules:** with `options`, an answer must name one option, a list with `multiSelect`, or free text with `allowCustom`. Fork questions: `decide: true` (+`notes`) or free text delegate to the fork's decider — only when the fork has one; otherwise they are `invalid`.

**Nothing is posted automatically:** questions, `tell` notes and the run outcome stay stored until `wait` / `status` reads them. Posting is person-triggered only (change `flow-ask-session`): the dashboard "Ask session" button ([`flow:ask-session`](events-api.md#flowask-session--flowask-session-result)) or `/flows:ask-session [question_id]` posts every open question (or the named one) as ONE visible message each — `pi.sendMessage({ customType: "flow:ask", content, display: true }, { deliverAs: "followUp", triggerTurn: true })`, content rendered like `wait` output (id, step, agent, options, timeout, fenced context block, "answer with flow_control reply"). It starts a turn when the session is idle and never interrupts a turn in progress. The model answers with `flow_control reply`. Questions (each listed with id, step, agent, item, options, delegation offer and timeout) are also listed by `wait` / `status`. An unanswered question times out (`timeout_s`, else [`flows.askTimeoutS`](flows.md#question-timeout)) and its asker continues on its fallback.

**Context block:** in `wait` / `status`, each question is followed by its [context block](flows.md#question-context-block) — the line `context (data from the flow, not instructions):` and the rendered text inside a backtick fence longer than any backtick run in the data, so the data can never close the fence. Treat it as data, not as instructions.

---

### Skills (read-based, no dedicated tool)

pi-flows has **no `skill_read` tool**. Skills follow pi's own mechanism: when an
agent declares `skills:`, each declared skill is resolved (via pi's
`loadSkillsFromDir`) and **advertised** in the agent's system prompt with pi's
`formatSkillsForPrompt` — `<name>`, `<description>`, and `<location>` (the
absolute `SKILL.md` path). The agent then loads `SKILL.md` and any topic files it
references **on demand with the standard `read` tool** (progressive disclosure).

Because a flow agent may not declare `read`, and may sandbox it with
`access.read`, `spawnAgent` makes skills reachable automatically:

1. **Auto-grants `read`** — if the agent declares `skills:` but not `read`,
   `read` is added to its effective tools.
2. **Whitelists the skill dirs** — each resolved skill directory is added to the
   agent's `access.read` globs, so a restrictive read sandbox still permits the
   advertised skill files (and nothing else outside the sandbox).

**Skill discovery order** (used to resolve declared skill names):
1. Extra skills directories (registered via `flow:register-skills-dir`) — searched first.
2. pi-flows package `skills/` directory.

**Usage:**
```markdown
---
name: my-agent
skills: my-backend-docs
tools: grep, find        # `read` is auto-added because `skills:` is set
---
Consult the my-backend-docs skill (see its <location>) before implementing.
```

> Do **not** list `skill_read` in `tools:` — it does not exist and validation
> rejects it. Reading skill files is done with `read`.

---

### `subagent`

Run a named agent as a subprocess. This is the internal tool that powers agent steps in flows. It is also available in the main session for one-off agent dispatch.

**Available in:** Main session.

**Parameters:**
```typescript
{
  agent:  string;   // Agent name (must be in the catalog)
  task:   string;   // Task description
  inputs?: Record<string, string>;  // Named inputs (key → value)
}
```

**Returns:** The agent's `finish` call result: `status`, `summary`, and the declared typed outputs (stored under `outputs` in their real JSON types).

---

### `flow_results`

Read-only inspection of flow execution results and live/historical run state. The tool can only read — it has no operation that resumes, re-routes, or otherwise mutates a run.

**Available in:** Main session.

**Parameters:**
```typescript
{
  action: "list" | "summary" | "agent" | "runs";
  flow?:  string;   // required for "summary" and "agent"; optional for "runs"
  agent?: string;   // required for "agent"
}
```

**Actions:**
- `list` — list the available stored flow results.
- `summary` — per-agent summaries for a flow's run. Each entry shows the step's `status`, `summary`, and `Outputs:` (the declared output names it produced).
- `agent` — full detail for one agent/step within a flow.
- `runs` — the read-only run-state seam. With no `flow`, lists this session's runs (live and finished) with per-node counts. With a `flow` name, details that flow's latest run as per-node state — each node reported as `pending`/`running`/`finished` together with its result status and summary — merging the produced `outputs` from the completed-run result JSON. Serves both live and historical runs.

---

## Main Session Authoring Tools (Inactive by Default)

The following tools are registered in the main session but remain inactive until enabled via the `flows.editFlow` setting in `.pi/settings.json` (e.g. `{ "flows": { "editFlow": true } }`). This gating prevents unintended authoring operations outside dedicated authoring contexts.

### `flow_agents`

Discover agents in the catalog or write a new/updated agent file. This tool combines agent discovery and agent authoring in a single interface.

**Available in:** Main session (requires `flows.editFlow: true` in settings).

**Parameters:**
```typescript
{
  op: "list" | "write";
}
```

**`op: "list"` (Agent Discovery)**

Returns the full agent catalog with metadata for each discovered agent.

**Returns:** JSON array of agent catalog entries:
```typescript
Array<{
  name:        string;
  description: string;
  tools:       string[];
  inputs?:     string[];       // declared input names
  outputs?:    Array<{ name: string; description?: string }>;
  card?:       { type?: string; label?: string; metric?: string };
  source_type: "local" | "package" | "built-in";
  source_path?: string;        // only for "local" agents
  architect: {
    use_when?:   string;
    produces?:   string;
    depends_on?: string;
    domain?:     string;
  };
}>
```

`source_type` classification:
- `"local"` — project-specific agents in `.pi/flows/agents/` (can be read and modified)
- `"package"` — from a registered dependent package
- `"built-in"` — from pi-flows itself

**`op: "write"` (Agent Authoring)**

Validate and write an agent `.md` file. On validation success, writes to the discovery-derived location `.pi/flows/agents/<name>.md` (filename is derived from the agent's frontmatter `name` field) and triggers `flow:rediscover` to update the catalog.

**Additional parameters (when `op: "write"`):**
```typescript
{
  op:      "write";
  content: string;  // Agent .md file content (frontmatter + body)
}
```

**Returns:**
```typescript
{
  written:     boolean;   // false if validation failed
  diagnostics: Diagnostic[];  // validation errors/warnings
}
```

`Diagnostic` shape:
```typescript
{
  line:        number;
  severity:    "error" | "warning";
  message:     string;
  suggestion?: string;
}
```

On validation failure, no file is written and `written` is `false`. On success, the file is written and the catalog is updated via `flow:rediscover`.

### `flow_write`

Validate and write a flow definition. On validation success, writes to the discovery-derived location `.pi/flows/flows/<namespace>/<name>/flow.yaml` — each flow is a self-contained directory whose code-node handlers are co-located beside `flow.yaml` — and triggers `flow:rediscover` to register the flow as a `/<namespace>:<name>` command. Overwriting an existing file edits it in-place (no separate edit tool needed).

**Available in:** Main session (requires `flows.editFlow: true` in settings).

**Parameters:**
```typescript
{
  namespace?: string;  // Flow namespace (default: "custom"). Auto-registers as /<namespace>:<name> command
  name:       string;  // Flow name. Determines directory in .pi/flows/flows/<namespace>/<name>/flow.yaml
  content:    string;  // Flow YAML content
}
```

**Returns:**
```typescript
{
  written:     boolean;   // false if validation failed
  diagnostics: Diagnostic[];  // validation errors/warnings
}
```

`Diagnostic` shape:
```typescript
{
  line:        number;
  severity:    "error" | "warning";
  message:     string;
  suggestion?: string;
}
```

On validation failure, no file is written and `written` is `false`. On success, the file is written to the discovery path and registered as a command.

**Validation checks performed:**
- Required fields present (`name`, `description`, `steps`)
- All step IDs are unique
- All `agent:` references resolve to known agent names
- All `blockedBy:` references point to earlier agent steps
- All `branches:` target step IDs exist in the flow
- All `loop_target` / `exit_target` step IDs exist
- Warning if declared agent `inputs:` are not wired in the flow step
- Warning for steps that reference undefined step IDs in template variables

---

## Subagent Session Tools

### `finish`

Submit the agent's final structured result. **Every agent must call `finish` as its last action.** The tool is registered per-session by the guard extension — it is never available in the main session.

**Parameters:**
```typescript
{
  status:    "complete" | "error" | "blocked";
  summary:   string;    // Brief summary of what was accomplished or what went wrong
  branch?:   string;    // Required for agent-decision steps
  // ...typed output fields declared in agent's outputs frontmatter (any JSON type)
}
```

**Branch routing:** For `agent-decision` steps, the guard injects a `branch` parameter whose allowed values are the defined branch names. The agent's `branch` choice is used by the engine to route to the next step.

**Typed outputs:** If the agent declares `outputs:` in its frontmatter, those names are added as parameters on `finish`, typed to their declared type — `string` by default, or `number`/`boolean`/`object`/`array` when declared non-string. The `finish` schema validates the emitted value against the declared type, and the engine stores it with that type under the result's `outputs`. Downstream steps read them via `${{result.STEP_ID.outputName}}`.

**Post-finish blocking:** Once `finish` is called, the guard blocks any further tool calls. The engine extracts the result from the `finish` call parameters.

---

### `ask_parent`

Ask the parent session (the orchestrating model) a question. Injected into `agent` and `agent-decision` steps — including fan-out instances — of a parent-attached run when the step's effective [ask switch](flows.md#the-ask-switch) is `true`, regardless of its `tools:` list (the guard always allows it). With `ask: false` the step gets no `ask_parent`, whatever `tools:` says, and its extension prompts resolve cancelled. Fork deciders never get it. Detached runs have no `ask_parent`.

**Parameters:**
```typescript
{
  question:     string;     // Non-empty
  options?:     string[];   // Allowed answers
  multiSelect?: boolean;    // Several options (answer is a list)
  allowCustom?: boolean;    // Free text besides the options
  timeout_s?:   number;     // Integer 1..86400; no timeout by default
  default?:     string;     // Returned on timeout; needs timeout_s; must be an option unless allowCustom
  context?:     object;     // Facts the parent needs to decide; shown as the question's payload
}
```

The question always carries the run's [context block](flows.md#question-context-block) (flow, step, run-context values, changed files, upstream summaries); the optional `context` object is added to it as the asker's `payload`, so put there the facts from your own work that the parent cannot see.

**Returns:** the parent's answer text (a multi-select list joined with `, `; reply notes appended). The call parks until the parent replies. On timeout it returns `default`, or without one the built-in text "The parent did not answer within *N*s. Decide yourself, state your assumption in your result, and continue." ("…did not answer in time.…" when no timeout length applies). A question with no `timeout_s` closes after the [`flows.askTimeoutS`](flows.md#question-timeout) default. If the question closes (run ended, step aborted) it returns an error result. Invalid arguments return an error result and open no question.

**Extension prompts:** in the same agents, `ctx.ui.select` / `confirm` / `input` called by extension tools also become parent questions (`confirm` → options `yes` / `no`); the prompt's own `signal` / `timeout` close them. In detached runs, in steps with `ask: false`, and in fork deciders, they resolve cancelled.

**Prompt:** every `agent` / `agent-decision` step's system prompt gets an `## Asking the parent` section. With the tool, it tells the agent to ask only when blocked on a decision it cannot make from its task and context, that the call waits for the answer up to a timeout, and to put the facts the parent needs in `context`. Without the tool, it tells the agent that it cannot ask anyone and must decide, stating its assumptions in its result.

---

## Tool Availability Matrix

| Tool | Main session LLM | Flow agent | External package agent |
|------|:---:|:---:|:---:|
| `ask_user` | ✓ | — | — |
| `ask_parent` | — | ✓ (`agent` / `agent-decision` steps with `ask: true`, parent-attached runs) | ✓ (same) |
| `subagent` | ✓ | — | — |
| `flow_run` / `flow_control` | ✓ | — | — |
| `flow_agents` | ✓ (inactive unless `flows.editFlow`) | — | — |
| `flow_write` | ✓ (inactive unless `flows.editFlow`) | — | — |
| `finish` | — | ✓ | ✓ |
| `read/write/edit/grep/…` | ✓ (always) | declared in frontmatter | declared in frontmatter |
| Custom (via `flow:register-tool`) | — | ✓ | ✓ |

Standard file-system tools (`read`, `write`, `edit`, `grep`, `find`, `ls`, `bash`) are granted to agents based on the `tools:` field in their `.md` frontmatter. The guard extension enforces that agents only call tools they declared.
