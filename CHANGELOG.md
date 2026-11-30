# Changelog

All notable changes to pi-flows will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [v0.14.0] - 2026-11-30

### Added

- **Ask the session — person-triggered only** (`flow-ask-session`). Nothing is ever posted into the parent session automatically (questions, notes, run end). A person posts open questions on demand: bus event `flow:ask-session` `{ question_id?, requestId? }` (dashboard button) or `/flows:ask-session [question_id]` in the pi terminal TUI. Each open question (or the named one) becomes one visible `flow:ask` message (`followUp` + `triggerTurn`: starts a turn when idle, never interrupts); the model answers with `flow_control reply`. The event replies with `flow:ask-session-result` `{ posted, requestId? }`; the command notifies when nothing is open.
- **`flow:reply` bus event** `{ question_id, answer?, notes?, decide?, requestId? }` — a person (e.g. the dashboard card) answers directly, same validation as `flow_control reply`; the engine answers with `flow:reply-result` `{ question_id, outcome, reason?, options?, requestId? }`. First reply wins.
- `flow:question` carries the effective timeout (`timeoutS` incl. the `flows.askTimeoutS` default) and `expiresAt`; `flow:answer` carries `answer` (default on timeout), `notes`, `decide`. `onAnswer` gets the close result; `FlowManager.askSession(questionId?)`.

## [v0.13.0] - 2026-11-30

### Changed

- **BREAKING — the parent session is never bothered** (`parent-mailbox-pull-only`). An attached run no longer sends anything into the parent session: no `flow:mail` message, no `followUp`, no `triggerTurn` — not for questions, not for `ctx.parent.tell` notes, not at run end. A stopped or idle session is never woken and an attached run costs it no extra turn. Questions, notes and the outcome stay stored until the parent reads them with the one `flow_control` tool: `wait` now also returns notes (`details.notes`; a new note wakes it), and `status` is a read-only snapshot that also lists unread notes and, with no active run, the last run's outcome. Unread questions time out (`timeout_s`, else `flows.askTimeoutS`) and the flow continues on its fallback. `flow_run` text updated. Dashboard `flow:question` / `flow:answer` events are unchanged.

### Removed

- `MailboxHooks.push`, `PUSH_BATCH_MS` and the `batchMs` constructor argument of `FlowMailbox` (now `new FlowMailbox(hooks?, opts?)`). Added `FlowMailbox.unseenNotes()`, `FlowMailbox.lastOutcome` and `WaitResult.notes`.

**Migration:** a parent that relied on pushed `flow:mail` must poll: call `flow_control status` or block in `flow_control wait`.

## [v0.12.0] - 2026-11-30

### Added

- **Run context** (`flow-context-and-parent-asks`). A flow declares `context:` keys (`name`, `type`, `description`, `default`); steps list the keys they write in `writes_context`. Agents write with `finish({ context: { … } })`, code nodes with `ctx.context.set(key, value)`; writes apply when the step completes (later write wins; `flow:context` event per write). Later steps read `${{context.KEY}}` (current value, else default) or `ctx.context.get(key)`; a whole-value code input keeps its type. Validated statically. `FlowResult.context` carries the final values.
- **Built-in `changes`.** The engine records every file an agent changes through `edit` / `write` as `{ step, item?, path, patch }` in the read-only `changes` key (shell changes are not recorded). Values and patches are capped by `flows.contextValueMaxBytes` (default 65536).
- **Ask switch.** `ask: true | false` on `agent`, `agent-decision` and `fork` steps, with a flow-level `ask:` default (`agent`/`fork` default `true`, `agent-decision` `false`). Off → the agent gets no `ask_parent` tool and its extension prompts resolve cancelled; a fork resolves through its fallback. An `agent-decision` step with `ask: true` lets its decision agent ask the parent. Fork deciders never ask. Every agent's system prompt states whether it can ask.
- **Questions carry context.** Every parent question has a `context` block — run-context values, changed files (`+n -m`, no patches), summaries of completed upstream steps and the asker's payload (`ask_parent`'s new `context` argument, fork `ask_context:`, a code node's ask) — shown fenced as data in `flow:mail` / `flow_control`, capped by `flows.questionContextMaxBytes` (default 8192), and carried by `flow:question`.
- **Code nodes ask the parent.** `ctx.parent.ask(spec)` returns a promise that never rejects: `{ via: "reply" | "timeout" | "cancel" | "no-parent" }` (detached runs resolve `no-parent` at once); `ctx.parent.tell(text)` sends a one-way note in the batched `flow:mail`. Types `CodeAskSpec` / `CodeAskResult` are exported. Generated `<id>.ts.default` scaffolds type `ctx.context` from the flow's declared keys and show an ask example.
- **`parent: required`.** A flow that needs a parent declines a detached start before any step runs (rejection `flow:complete` for `flow:run`; an error for print-mode slash commands; `runFlow` throws).
- **Default question timeout.** A question without its own timeout closes after `flows.askTimeoutS` (default 3600; `0` disables).
- **Test kit: scripted parent.** `runFaux` / `runFauxFlow` accept `parent` (reply, `{ decide: true }`, `"timeout"`, `"cancel"`); runs return `FauxRunResult` with `questions` (incl. context block and how each closed), `tells` and `context`. New `scriptAskParent`. The responder receives the provider context as a third argument. New options `onContextWrite`, `contextValueMaxBytes`, `questionContextMaxBytes`.
- **manage-flows skill** teaches run context, the ask switch, `ask_context`, code asks and the fork fallback, and requires a faux `flow.test.ts` next to every created or changed flow.

### Changed

- **Breaking — AUTO mode removed.** No `alt+a` toggle, no AUTO footer badge, no `flow:toggle-autonomous` / `flow:autonomous-mode-changed`, no `isAutonomous` on `FlowManagerConfig` / `FlowRunOptions`, no `autonomousMode` in `providers.json` (a stale key is ignored). `flow:flow-started` no longer carries `autonomousMode`. The pi-agent-dashboard AUTO control stops working until its companion change ships.
- **Breaking — fork fallback.** A fork that gets no answer (detached run, `ask: false`, or a timeout) takes `ask_default`, else its decider chain, else fails (`on_error`, or a hard fail naming the fork). It never takes its first option silently. `ask_default` may now be declared without `ask_timeout_s`. `ask: false` on a fork with no `ask_default`, decider or `on_error` is a validation error. `flows.decisionAgent` alone does not make a fork decidable — set `flows.decider` (e.g. `["agent"]`) or give the fork an `agent:`.
- **Breaking — questions time out by default** after `flows.askTimeoutS` (3600 s): an agent then gets the built-in "decide yourself" text, a fork uses its fallback. Set `flows.askTimeoutS: 0` for the old wait-forever behaviour.
- **Breaking — test kit.** `isAutonomous`, `askUser` and `forkAnswers` are removed from `runFaux` / `runFauxFlow`; script fork answers with `parent`.

### Migration

A fork that may run detached (host automation, print mode, `runFlow`) needs a fallback:

```yaml
# before — detached runs silently took "staging"
- id: target
  type: fork
  question: Where to deploy?
  options: [staging, production]
  branches: { staging: deploy-staging, production: deploy-prod }

# after — say what happens when nobody answers
- id: target
  type: fork
  question: Where to deploy?
  options: [staging, production]
  ask_default: staging          # or: agent: flow-decision / decider: [...] / on_error: <step>
  branches: { staging: deploy-staging, production: deploy-prod }
```

An agent that must never block on the parent: add `ask: false` to its step (or `ask: false` at flow level).

Tests that answered forks or relied on autonomous decisions:

```ts
// before
await runFauxFlow({ flow, agents, responder, forkAnswers: { target: "production" } });
await runFaux({ flow, agents, responder, isAutonomous: () => true });

// after
await runFauxFlow({ flow, agents, responder, parent: (q) => (q.stepId === "target" ? { answer: "production" } : undefined) });
await runFaux({ flow, agents, responder }); // detached: forks use ask_default → decider → error
```

## [v0.11.0] - 2026-11-27

### Added

- **Flows ask the main session** (`add-flow-parent-mailbox`). A flow run started by the new `flow_run` tool, by `flow:run` with `notifyParent: true`, or by a slash command in a session with a UI is *parent-attached*: its questions go to the main session's model, which answers (escalating to the user with its own `ask_user` when it must).
  - Worker agents get `ask_parent` (park until answered; optional `timeout_s` + `default` steering text on timeout). Agent extension prompts (`ctx.ui.select/confirm/input`) and fork steps ask the same way; forks may delegate to their decider (`decide`) and declare `ask_timeout_s` / `ask_default`.
  - Several questions can be open at once (parallel steps, fan-out instances); new questions and the run end are pushed in one batched `flow:mail` message (`followUp` + `triggerTurn`).
  - `flow_control` (`wait` / `reply` / `status` / `cancel`) drives the run; `wait` returns on a new question or the run end.
  - Events `flow:question` / `flow:answer` (run-scoped, persisted as `flow_question` / `flow_answer`); resume reconciliation closes questions left open.

### Changed

- **Breaking — no human dialogs from flows.** The TUI/dashboard dialog adapter (`TuiFlowIOAdapter`, `AskUserQueue`) is removed. Attached runs ask the main model; detached runs (host automations without `notifyParent`, print-mode slash commands, programmatic `runFlow`) never ask: forks use the decider in autonomous mode, else the first option; extension prompts resolve cancelled. The autonomous toggle no longer affects attached runs.
- **Behaviour change — typed inputs are a pre-start check for `flow:run`.** Missing or mistyped inputs decline the dispatch (rejection `flow:complete`, no `flow:flow-started`), as the typed-flow-input contract already required.
- Lifecycle markers are deferred while the main session's model turn is in progress and appended at `agent_end`.
- `FlowManager.start` returns `{ runId }`; `FlowRunOptions` gains `parent`; `askUser` answers may be lists; `FlowObserver` gains `onQuestion` / `onAnswer`.

### Fixed

- Multi-select fork answers are no longer joined into one string by the flow manager (selected branches did not run).

## [v0.10.0] - 2026-11-04

### Added

- **Multi-route decisions** (`multi-route-decisions`). `multi: true` on an `agent-decision` or `code-decision` chooses zero or more branches: the decision agent calls `finish({ branches: [...] })`; a handler returns `{ branch }`, `{ branches }` or `{ routes: [{ branch, items? }] }`. The chosen targets (agent steps directly after the decision) run in parallel; the rest of that group is `skipped`; choosing nothing skips the group.
- **Fan-out.** A branch `{ to, for_each: "${{…}}" | dynamic, max_items }` runs its target once per item, with `${{item}}`, `${{item.<field>}}` and `${{item_index}}`. Later steps read `${{result.<target>.items}}` (per-item results in item order). A soft item failure lets the others finish, then routes by the target's `on_error`.
- `flow:decision` carries `labels`, `routes` and `routeError` for multi decisions; per-agent events of a fan-out instance carry `itemIndex` / `itemCount`; the TUI shows instances as `<stepId>[i]` cards.

### Changed

- **Behaviour change — untaken decision branches are `skipped`.** Every decision (not only forks) gives a forward branch target that was not taken a `skipped` result if it has none, so `${{result.<step>.status}}` of a jumped-over optional step reads `skipped` instead of `""`.
- **Behaviour change — reserved names.** On a multi decision, `branches`, `routes` and `items` are reserved outputs, and a multi decision's agent must not declare an output named `branches`. `${{item…}}` is valid only in a fan-out target.
- In a multi decision's group, unchosen steps are overwritten with `skipped` (stale results from an earlier loop pass do not survive); at `max_iterations` a multi decision acts as if it chose nothing instead of falling through.
- Observer callbacks `onToolCall` / `onToolResult` / `onAssistantText` / `onThinkingText` gain an optional trailing `item` argument; `onExtensionUIRequest` an optional `meta` argument.

## [v0.9.0] - 2026-11-03

### Added

- **Optional, resolver-agnostic `model:`** (`resolver-agnostic-model-refs`). `model:` accepts a single ref, an ordered list (`[@fast, anthropic/claude-haiku-4-5]`), or nothing. Unresolvable `@`-refs (no `model:resolve` resolver, or the resolver reports an error) are skipped; when nothing resolves — or `model:` is omitted — the agent runs on the dispatching session's model (snapshot at flow start) and the fallback is reported on `flow:agent-started` (`modelFallback`). Literal refs that do not exist still fail.
- Setting `flows.modelFallback: "session" | "error"` (default `session`).
- **System-wide decision agent**: step `agent:` → flow `decision_agent:` → setting `flows.decisionAgent` → built-in `flow-decision`. `agent-decision` steps may omit `agent:`.
- `flow_agents` write emits `model:resolve` per `@`-ref and reports resolver errors as advisory warnings.

- **Classifier decisions** (`classifier-decisions`). Decision points (autonomous `fork`, fork "Other", `agent-decision`) take an ordered `decider:` chain of `system-one`, a pi-ai classifier ref (`provider/model`) and `agent`; set per step, per flow, or via `flows.decider`. Default `[agent]` is unchanged. Trust policy (`trust: auto | calibrated | confidence`, `min_confidence`), untrusted answers are recorded as shadow. Branches may be written `label: { to, means }`; decision steps accept a `state:` map. System One decisions register as consumer `pi-flows:<flow>:<step>`, with an in-process `llm` caller. System One `allowOffMachine: false` also blocks hosted pi-ai classifiers. New `flow:decision` event (persisted as `flow_decision`).
- **New dependency:** `@blackbelt-technology/pi-system-one ^0.11.0` (no transitive dependencies; imported lazily).

### Changed

- **Behaviour change — `on_error` rules.** `on_error` must point at a later step (a backward or self `on_error` is a validation error; retry with a decision step loop). An `on_error` target waits for its source step, so it sees the source's result without `blockedBy`. `code-decision` now honours `on_error` for soft failures (missing/non-string branch, throw, timeout, contract violation); an unknown branch label still halts.
- **Declared outputs are required only on `status: "complete"`.** An agent can finish `error`/`blocked` without them, and its summary reaches the `on_error` target. Outputs may be typed `object`/`array`; `number`/`boolean` also accept their real type.
- **No more `status: "unknown"`.** An agent that never calls `finish` (or whose finish was rejected 3 times) ends `error` with the reason as summary.
- **Fork fixes:** a multiSelect fork runs each selected branch exactly once (it re-ran every branch); untaken branches are marked skipped whatever the target's step type.
- **Loops:** re-entering a loop keeps the results of steps outside the loop body (they were overwritten as skipped).
- A run started with an already-aborted signal ends `aborted` (was `success`).
- `${{flow.input.<name>}}` validates when the flow declares the input (was always an error; now an error only when undeclared). `$&`, `$$` and `$1` in a task are no longer treated as replacement patterns. Whole-value code inputs keep `null` and honour a declared `fullOutput`.
- **~260 new end-to-end faux tests** for forks, code steps, failures, templates and realistic multi-step flows.
- **A decision agent that finishes `blocked` or `error` has not decided.** Its `branch` is ignored and the attempt fails, so `on_error` routes (or the flow halts) instead of looping on a branch the agent itself said it could not choose.
- **`${{result.<id>.fullOutput}}` works in agent task templates.** It expanded to an empty string; it now gives the agent's reply text (a declared output named `fullOutput` wins). `summary` stays the agent's description of its work.
- **Fork `allowCustom`:** a flow-level `decision_agent:` now routes "Other" answers and offers Auto-decide. Validation warns (no longer errors) when nothing in the flow routes them, since the `flows.decider` setting may.
- `flow:agent-started` `config` carries `modelRefs`, the whole `model:` list.
- Removed the stale `agent-docs/` mirror; `docs/` is the only reference.
- **Decision agents see `state:` and branch `means`.** The agent entry of a decision chain now gets the same inputs as a classifier: its task is followed by the branch list (with `means`) and the expanded `state:` map. Before, it saw only `task:` and decided blind.
- **Behaviour change:** decision steps no longer fall back silently to the first branch. An invalid or missing label is a failed attempt; when every decider entry fails an `agent-decision` or autonomous `fork` fails the step (hard) with an error listing each attempt, and an interactive fork asks the user again.
- The resolved `Model` object is passed straight to the agent session (no second registry lookup).
- Agent validation no longer knows role names; it only checks ref syntax and `:thinking` levels. `AgentConfig.model` is optional; new `AgentConfig.modelRefs`.
- Built-in agents (`flow-decision`, `project-context-reader`) now work without pi-agent-dashboard via the session-model fallback.

- **User-level flows and agents** (`user-flow-location`): discovered from `<agentDir>/flows/{flows,agents}/`; precedence project > user > package > built-in. `/flows` and `flow_agents list` show a `project | user | package | built-in` source label (`flow_agents` `source_type` `local` is now `project`). `flow_write` and `flow_agents write` accept `scope: "project" | "user"`. `/flows:delete` names the deleted path and refuses package/built-in flows.

## [v0.8.1] - 2026-10-30

### Changed

- **Edit-mode no longer writes into the project working tree** (`edit-mode` capability). Session start used to create or rewrite `<repo>/.pi/skills/manage-flows/SKILL.md` in every repo, which left `git status` dirty. Now:
  - Session start writes no file under the project.
  - The `manage-flows` skill ships in the package (`pi.skills`) and is always reachable via `/skill:manage-flows`.
  - Its visibility to the model is computed per turn, in memory, from the effective `flows.editFlow` value (project overrides global).
  - A project or global setting change flips both the `flow_agents`/`flow_write` tools and the skill's visibility on the next turn.
  - `/flows:edit-mode` and `flow:set-edit-mode` still write `flows.editFlow` to the project `.pi/settings.json`. They skip the write when the value is already set and no longer reload the session; both apply from the next turn.

  **Existing repos are left untouched.** If you have a leftover `.pi/skills/manage-flows/` directory, you can delete it: pi warns about the duplicate skill name, and its frontmatter is ignored for visibility. A leftover project `flows.editFlow: false` overrides the global value, so delete that key if you want the repo to follow the global setting. OpenSpec: stop-edit-mode-project-writes.

### Removed

- **pi-flows no longer loads `pi-anthropic-messages` into flow agents.** The `anthropic-messages-adapter` is gone, and pi-flows does no Anthropic-specific prompt or wire handling. Hosts that need it, such as the pi-agent-dashboard's system-prompt section rewrite for Claude subscriptions, register an agent extension through `flow:register-agent-extension`.

## [v0.8.0] - 2026-10-08

### Changed

- **BREAKING: flow agents no longer prefix tool names with `mcp__flows__`** (`subagent-spawn` capability). On Anthropic models, pi-flows registered custom tools, extension tools, `finish` and `ask_user` as `mcp__flows__<name>`, so tool-call events reported the prefixed name instead of the tool's real name. Tools now keep their plain names on every provider, and tool-call events report those names. pi-flows no longer renames tools for the wire; any renaming an endpoint requires must come from a provider extension loaded into the agent. `prefixToolName` and `CORE_TOOL_NAMES` are removed, and `spawnFaux` now always reports `finishToolName: "finish"`.

### Fixed

- **Tools that agent extensions register are now callable when the agent declares them** (`subagent-spawn` capability). Tools registered through `extraAgentExtensions` (`pi.registerTool`) were never activated, so calls failed with "Tool X not found". Declared ones are now activated; undeclared ones stay inactive.
- **Parallel tool calls in one turn keep their own results** (`subagent-spawn` capability). Tool results arrive in completion order but were written onto the last recorded call, so in tool-call events and `onToolResult` one tool's output could appear under another tool. Results are now matched by tool-call id.

### Added

- **`spawnFaux` passes through `extraCustomTools`, `extraAgentExtensions`, `onToolCall` and `onToolResult`** (testing subpath).

## [v0.7.1] - 2026-10-07

### Fixed

- **Agent steps now use the thinking level from the model ref** (`flow-model-resolution` capability). Agent steps resolved the model early (for the `onAgentStarted` display), kept only the model id, and passed the agent file's `thinking:` field alone to the session. Any level carried by the ref was lost: a role's `:level` from `model:resolve` (e.g. `@fast` -> `local/...:low`) or a literal `provider/model:high` suffix. pi then fell back to the `defaultThinkingLevel` setting, so with `defaultThinkingLevel: medium` every such agent ran at `medium`. The resolved level is now passed with the model id, so pi's `defaultThinkingLevel` and per-model levels apply only when neither the agent nor its model ref sets a level. Precedence is unchanged: `thinking:` frontmatter > ref level > pi defaults. `agent-decision` and fork-decision agents were not affected.

## [v0.7.0] - 2026-10-07

### Fixed

- **Flow agents can use providers registered at runtime (e.g. pi-agent-dashboard's `proxy`/`local`, or any `pi.registerProvider()` extension)** (`subagent-spawn` capability). On pi >=0.80.8 `createAgentSession` ignores the old `authStorage`/`modelRegistry` options, and pi-flows never passed `modelRuntime` in production. Every flow agent therefore got a fresh disk-only runtime, and agents on runtime-registered providers resolved correctly but failed on their first request with "No API key found". Flow agents now share the parent session's model runtime (providers + API keys), captured at `session_start` and passed to every agent session (agent steps, autonomous fork decisions, `agent-decision` steps including loops). The model is never inherited: each agent still names its own `model:`, and a missing or wrong model still fails. Without a parent session, pi's default runtime is used as before. OpenSpec: flow-agents-inherit-model-runtime.
- **Model resolution without the dashboard works on pi 1.x** (`flow-model-resolution` capability). The fallback used when no `model:resolve` handler answers read `pi.modelRegistry`, which the pi 1.x extension API does not have, so every literal `provider/model` or bare id failed with "Model registry unavailable". It now uses the session registry (`ctx.modelRegistry`) captured at `session_start`.

### Added

- **`max` thinking level** for both the `thinking:` frontmatter field and the `:max` model suffix.

### Changed

- **`flow:get-spawn-context`** now carries `modelRuntime`. `authStorage`, which was always `undefined` on pi 1.x, is removed. `FlowManagerConfig.getAuthStorage` is replaced by `getModelRuntime`, and `FlowRunOptions`/`SpawnOptions` drop `authStorage`. `registerFauxOnRuntime` is exported from the `testing` subpath.

## [v0.6.0] - 2026-10-05

### Changed

- **pi 1.x support: widened the pi peer ranges from `>=0.84.1 <1.0.0` to `>=0.84.1 <2.0.0`, and switched from `@sinclair/typebox` to `typebox`** (`package-manifest` capability). The `<1.0.0` cap made installs on pi 1.x hosts report an unmet peer dependency, although nothing pi-flows uses changed in pi 1.0.0–1.0.2. Every host the old range admitted is still admitted. pi has shipped TypeBox 1.x as `typebox` since 0.69.0; pi-flows' `@sinclair/typebox` imports only worked through pi's legacy root-only alias. The peer is now `typebox ^1.3.7` (satisfied by 0.84.1's 1.3.7 and 1.0.2's 1.3.27), and all imports (`Type`, and `Value` from `typebox/value` in tests) use `typebox`. `devDependencies` were bumped to `^1.0.2` so the build and the zero-network faux suite validate against the newest host line. No flow/agent authoring surface changes. OpenSpec: pi-1-compat.

## [v0.5.0] - 2026-09-20

### Changed

- **Widened the pinned pi peer ranges from `^0.84.1` to `>=0.84.1 <1.0.0`** (`package-manifest` capability). A caret on a `0.x` version narrows to a single minor line (`^0.84.1` == `>=0.84.1 <0.85.0`), which excluded hosts on the current pi 0.85.x/0.86.x lines and caused peer-dependency install failures. The three peers `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` now declare `>=0.84.1 <1.0.0`, keeping 0.84 hosts working while admitting every pre-1.0.0 host (0.85.1+, 0.86.x) and still excluding the 1.0.0 major. The matching `devDependencies` were bumped to `^0.86.1` so the zero-network faux suite and build validate against the newest supported host line (`@sinclair/typebox` unchanged). No flow/agent authoring surface changes. OpenSpec: widen-peer-dep-ranges.

## [v0.4.0] - 2026-08-14

### Changed

- **Aligned the subagent bootstrap to the current pi runtime, and bumped the pinned pi peer floor to `^0.84.1`** (`subagent-spawn` + `dashboard-event-emission` capabilities). The pinned pi peers advanced to a runtime that carries a breaking SDK change on the session-bootstrap path: `createAgentSession` replaced its `authStorage` + `modelRegistry` options with a single `modelRuntime`, the `AuthStorage` type is no longer exported, and a `ResourceLoader` must now implement `getSystemPromptSource()` and `getAppendSystemPromptSources()`. Building against the new runtime regressed the engine (typecheck errors; faux spawns failing to construct their session). `spawnAgent` now supplies a complete `ResourceLoader` (the in-memory-composed prompt reports no on-disk source) and provides model/auth through the `modelRuntime` option, and `@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`, and `@earendil-works/pi-tui` are pinned to `^0.84.1` in both `peerDependencies` and `devDependencies` (`@sinclair/typebox` unchanged). The faux-testing harness resolves session auth/streaming through a disk-/network-inert `ModelRuntime` carrying the scripted provider, so the zero-network suites stay green. No flow/agent authoring surface changes. OpenSpec: align-pi-runtime-to-0-84.

## [v0.3.6] - 2026-08-13

### Changed

- **Flow agents now use skills the pi way — advertise + `read`, no `skill_read` tool** (`agent-skills` capability). Previously an agent that declared `skills:` had the whole `SKILL.md` **body** injected into its prompt, while the `skill_read` tool was registered only on the **main session** and never wired into subagents — so a flow agent was told (by the docs and every example) to use `skill_read` but the tool did not exist in its session, and it could not open the topic files a `SKILL.md` references. Now each declared skill is resolved with pi's `loadSkillsFromDir` and **advertised** in the prompt with pi's `formatSkillsForPrompt` (name, description, and `<location>` — the absolute `SKILL.md` path); the agent reads `SKILL.md` and its topic files on demand with the ordinary `read` tool (pi's progressive-disclosure model). Because flow subagents — unlike pi's main session — may omit `read` or sandbox it, `spawnAgent` now **auto-grants `read`** when `skills:` is set and **whitelists each resolved skill directory** into the agent's `access.read` (widening the sandbox only to the skill dirs, nothing else). The shipped faux-testing harness gains an additive `spawnFaux({ skills })` passthrough. See [docs/tools-reference.md](docs/tools-reference.md) and [docs/agents.md](docs/agents.md). OpenSpec: read-skills-via-read-tool.

- **Read-access gating now works and explains itself** (`agent-skills` capability). The guard's `access.read` enforcement compared `params.file_path`, but the `read` tool's parameter is `path` — so any agent with an `access.read` sandbox had **every** read blocked (the gate never saw the real path). The guard now evaluates `path` (with `file_path` as a legacy fallback), and on the **first** read denial in a session the block reason lists the agent's allowed read paths (`Allowed read paths: …`) so it can self-correct; later denials stay terse.

### Removed

- **BREAKING: the `skill_read` tool was removed** (`agent-skills` capability). It is no longer registered on the main session, is not provided to subagents, and is no longer an accepted agent-frontmatter tool — declaring `skill_read` in `tools:` is now a validation **error**. Migrate by removing `skill_read` from any agent's `tools:`; declaring `skills:` auto-grants `read`, which reads `SKILL.md` and its topic files (advertised by location in the prompt). No bundled agents declared `skill_read`.

## [v0.3.5] - 2026-08-07

### Added

- **`flow:run` declines are observable, and every run carries an identity** (`flow-run-dispatch` + `dashboard-event-emission` + `flow-session-persistence` capabilities). A `flow:run` that does **not** start a flow (unknown flow / already-running / gate-blocked / a lost check-to-assign race) now emits a **terminal `flow:complete`** carrying `status: "rejected"`, a top-level `reason` (byte-identical to the slash-command messages, produced by a shared builder so parity holds by construction), `flowName`, and the same reason mirrored into `lastResult.result.summary`. This is renderable by a consumer that never saw `flow_started`, and it finalizes an event-dispatched automation run in seconds (via the existing `flow_complete` completion) instead of leaving it wedged until a stale-run reaper fires. `results` is omitted (so no spurious post-flow summary is written for a run that never started); a rejection carries no `runId`. Previously every decline returned silently.

  The single-run guard is now **atomic**. The duplicate `isRunning` guard on the `flow:run` handler is removed; `FlowManager.start()` marks the run active **before its first `await`** (a synchronous-prologue IIFE closes the check-to-assign window); and the now-reachable "already running" throw is surfaced as the same terminal rejection rather than an unhandled promise rejection — so two dispatches racing into one long-lived session can no longer start two concurrent runs in one process.

  Every run now carries an **identity on the live event stream**. `FlowManager.start()` mints the run id (exposed as `activeRunId`) and threads it to `onFlowStarted`; `EventEmitObserver` stamps it on every core lifecycle `flow:*` payload and onto `FlowResult.runId` — present in headless/RPC sessions, not only under a TUI. `FlowEventPersister` now records the **supplied** id instead of self-minting on `flow:flow-started`, so the persisted `flowRunId` equals the id on the live payloads; the orphan-reconciliation `persistTerminal(orphanId, …)` injection is preserved. `FlowResult` gains `runId?` and `reason?`, and its `status` union gains `"rejected"`; `FlowObserver.onFlowStarted` gains `runId` as its first parameter. OpenSpec: report-flow-run-rejection-and-run-identity.

## [v0.3.4] - 2026-07-15

### Added

- **`flows.editFlow` applies to a running session per turn** (`edit-mode` + `flow-authoring` capabilities). The setting is now re-read and the `flow_agents`/`flow_write` authoring tools reconciled at the start of each agent turn (`before_agent_start`), so an out-of-band change — e.g. hand-editing `.pi/settings.json` while a session is running — flips the tools on the session's **next agent turn without a restart**. The re-check is change-gated (a small extracted `makeEditFlowToolReconciler` in `extensions/flow-engine/edit-flow-reconcile.ts`), so unchanged turns do not rebuild the system prompt. Scope is **tools only**: the `manage-flows` skill's prompt-visibility still applies on the next session start / reload, because turn/event hooks receive the base `ExtensionContext`, which has no `reload()` (the skill stays reachable throughout via `/skill:manage-flows`). **The project-trust gate on `flows.editFlow` is removed** — the project `.pi/settings.json` value is now honored regardless of project trust (still overriding global; global still always honored). OpenSpec: apply-editflow-setting-live.

## [v0.3.2] - 2026-07-01

### Removed

- **BREAKING: the `on_complete` step field was removed** (`node-failure-model` + `decision-routing` + `flow-wiring` + `code-node` capabilities). `on_complete` was an unconditional forward-jump routing edge that duplicated `blockedBy` (ordering) and `fork`/`*-decision` (path selection), and — unlike decision branches — was covered by neither cycle guard (the validator's cycle check walks only `blockedBy`; the `max_iterations` backward-edge rule walks only decision `branches`). Combined with implicit fall-through it could form unbounded cross-segment loops. Now: a node that succeeds **falls through to the next step in file order** (no success routing); `on_error` (soft-failure routing) and decision `branches` are unchanged. Declaring `on_complete` is a validation **error** with an actionable migration message. Migrate by (1) deleting `on_complete: X` when X is simply the next step (fall-through is identical), (2) using a `fork`/`code-decision` to select a forward path when it skipped steps, and (3) adding `blockedBy: [X]` where a `${{result.X}}` reference relied on the `on_complete` chain for ordering. The `${{result.X}}` ordering-validity rule now accepts `blockedBy` ancestry, an `on_error` chain, or a decision/loop branch chain. No bundled flow YAMLs used `on_complete`. OpenSpec: remove-on-complete-routing.

### Added

- **Flow completion carries outcome metadata** (`flow-completion-signal` capability). The end-of-flow persistence message now embeds the flow's terminal `status` (`success` | `error` | `aborted`) and result summary — `[flow] <name> <status>: <summary>` — so a host/automation runner can display success/failure, not just that the run ended. `runFlow` now sets `FlowResult.status` to `"success"` on completion (and `"aborted"` on cancellation); the happy path previously left it undefined. This single completion message also opens pi's `hasAssistant` flush gate (persisting the buffered flow-event stream for `/resume`), so there is no separate marker.

  Supersedes the earlier unshipped `auto_end` + `ctx.shutdown()` design: **the `auto_end` flow key, the mode gate, and the `ctx.shutdown()` call are removed.** `ctx.shutdown()` is a no-op in headless/RPC mode (and the dashboard's RPC keeper holds the process open regardless), so pi-flows does not shut down sessions. Ending a dashboard automation run is the automation layer's responsibility, triggered off the run's `agent_end` — surfacing that for event-launched flow runs is dashboard-side work (a pi extension cannot emit the core `agent_end` event).

## [v0.3.1] - 2026-06-29

### Added

- **Public flow-testing API via the `@blackbelt-technology/pi-flows/testing` subpath export** (`faux-model-testing` + `package-manifest` capabilities). The faux-model harness — previously internal test scaffolding confined to `__tests__/` — is now a shipped, consumable module at `extensions/flow-engine/testing.ts`. Downstream flow packages can test their own flows in-repo against the **real** `runFlow` / `spawnAgent` engine with a scripted, zero-network faux provider: `import { runFauxFlow, spawnFaux, runFaux, scriptFinish, scriptToolThenFinish, scriptError, scriptSlowText, makeAgent, lastUserText, parseFlowYamlString } from "@blackbelt-technology/pi-flows/testing"`. The engine entrypoints `runFlow` / `spawnAgent` are intentionally NOT exported (the faux runners wrap them), so the committed public surface is the scripted-faux-testing semantics rather than internal engine signatures. The nested-`pi-ai` provider registration now anchors to pi-coding-agent's real install location (following the dependency edge) so it resolves correctly when pi-flows is an installed dependency under both npm (deduped + version-pinned-nested) and pnpm (symlink) layouts — not only the dev clone. The in-repo `__tests__/faux-harness.ts` is now a thin re-export of the shipped module, so the surface the suites exercise is identical to the published one. See [docs/testing.md](docs/testing.md). The consumer must run tests under a TypeScript-aware loader (e.g. vitest), same `.ts`-entry constraint as the root export.

## [v0.3.0] - 2026-06-29

### Changed

- **The flow/agent authoring skill was renamed `edit-flow` → `manage-flows`.** It always created *and* edited flows/agents, but the `edit-flow` label read as modify-only and confused users at invocation. The command is now `/skill:manage-flows`; the packaged skill lives at `skills/manage-flows/SKILL.md` and the project-local copy at `.pi/skills/manage-flows/SKILL.md`. The `flows.editFlow` setting and the `/flows:edit-mode` command are unchanged. (Unreleased rename — no migration; the previous name never shipped.)

### Removed

- **BREAKING: the result `artifacts` and `files` fields were removed** (`structured-step-data` capability) — from the step result contract, the `finish` tool schema, and the template surface. `${{result.X.artifacts}}` / `${{result.X.files}}` no longer resolve. The typed value channel between steps is **`outputs` only**. The `file://` input-injection mechanism was also removed: file-backed data is now passed as a **path** value and read at runtime (an agent via its `read` tool, a code node via the filesystem).
- **BREAKING: the `flow-ref` step type was removed.** Flows can no longer delegate to a sub-flow via `type: flow-ref`. The runtime path was fragile (paths resolved against the process CWD rather than the parent flow's directory, and any failure — missing file, parse error, sub-flow throw — was silently swallowed, producing no result and no diagnostic) and sub-flow nodes were never registered in the dashboard grid, so delegated work ran invisibly. Its only unique capability (glob fan-out over flow files) did not justify the maintenance and footgun cost; every other use overlapped existing primitives. A step declaring `type: flow-ref` is now rejected as an unknown step type. Migrate by inlining the sub-flow's steps into the parent flow, or invoke the flow directly.

### Changed

- **BREAKING: every flow step must declare an explicit `type:`** (`decision-routing` capability) — the YAML parser no longer infers a step's type from which fields are present. A step missing `type:` is rejected with an error naming the step id and listing the valid types (`agent`, `agent-decision`, `code`, `code-decision`, `fork`). This removes the silent-reclassification footgun (a typo'd discriminator or stray `branches:` no longer changes a step's type) and collapses the rule to one line: every step declares its `type:`. Flows authored before this change that relied on inference must add the `type:` line to each step.

### Added

- **Typed I/O between steps** (`structured-step-data` capability) — step `outputs` are stored as their real JSON types (string/number/boolean/object/array/null), never coerced to strings. A code-node input that is **exactly** a single `${{result.X.NAME}}` / `${{flow.input.NAME}}` reference is delivered to the handler **unchanged** (typed); an embedded reference (and any agent prompt/task interpolation) is just-in-time serialized to **compact JSON**. Code handlers may return any JSON type for their declared outputs (the prior object/array/null soft-failure rule is removed; the exact-declared-keys rule stands). Non-string declared **agent** outputs are validated by `finish` and stored with their declared type. The code-handler input type is `Record<string, unknown>`.
- **Typed flow inputs** (`typed-flow-input` capability) — a flow may declare an `inputs:` schema in its frontmatter (`NAME: { type: string|number|boolean|object|array, required?: true }`). A run started with a structured inputs object is validated against the schema (a missing `required` input or a type mismatch fails the run start); values are referenceable as `${{flow.input.NAME}}` with the same typed-delivery / JIT-serialization rules as result outputs. The single-`task` start path is unchanged.
- **`flow_results action:"runs"`** (`run-state-exposure` capability) — a read-only seam over the persisted flow-event stream: with no args it lists this session's runs (live/finished + per-node counts); with a `flow` name it details that flow's latest run as per-node state (`pending`/`running`/`finished` + result status/summary), merging produced `outputs` from the completed-run result JSON. Strictly read-only (cannot mutate a run). Authoring guard: a `*_path`/`*_file` input wired into an agent that lacks the `read` tool now emits a validation **warning**.
- **`code` step type** (`code-node` capability) — run deterministic TypeScript as a first-class DAG node, wired exactly like an agent. A code node's handler is the **default export** of a `.ts` module, invoked `(input, ctx)`: declared `inputs:` are delivered to the handler (a whole-value reference typed, an embedded reference JIT-serialized to compact JSON); the returned object must contain exactly the declared `outputs:` (any JSON-compatible type — stored typed, not stringified) and is merged into the result context as typed outputs. `ctx: CodeNodeContext` (exported from the package, alongside `CodeNodeHandler<I,O>`) carries `signal`, `cwd`, `logger`, `setSummary`, `flowName`, `stepId`, and `task`. Handlers run in-process (jiti dynamic import) with cooperative `AbortSignal`; an optional `timeout` is a soft deadline. Failure routing follows the node-failure-model: a plain `throw` (or a contract/coercion/missing-handler/timeout failure) is **soft**, `throw new FlowHardError(msg)` is **hard**.
- **Code-node handler generation** — on every successful `flow_write` (and via the new `/flows:generate <name>` command), pi-flows writes an inert `<id>.ts.default` reference template at `.pi/flows/handlers/<flow>/<id>.ts.default` with `Input`/`Output` interfaces derived from the node's `inputs`/`outputs` and a default-export stub. Copy it, drop `.default`, and implement the body. Templates are always regenerated and never touch the real `.ts`; nodes with a custom `target:` get no template. When a real handler exists, a non-fatal **drift warning** flags a mismatch between its `interface Input`/`Output` blocks and the YAML.
- **`code-decision` step type + unified routing** (`unify-decision-routing` capability) — a `code-decision` node runs a TypeScript handler exactly like a `code` node (same handler path, `inputs`/`outputs`, soft `timeout`, soft/hard failure model) and additionally routes on a reserved `branch` output resolved against a `branches:` map (`label → stepId`). `branch` is reserved (never a declared data output; declaring one named `branch` is a validation error); a missing `branch` is a **soft** failure, an off-map `branch` is a **hard** failure that halts the flow (consistent with `agent-decision`). A `*-decision` must declare ≥2 branches. `/flows:generate` emits a `type Branch = "…" | "…"` union and types the handler return as `Promise<{ branch: Branch } & Output>` so a wrong label is a compile-time error.
- **Loops are backward branch edges** — any `*-decision` (`agent-decision` or `code-decision`) branch whose target is an earlier step re-enters the node (a loop) and MUST declare `max_iterations`; the engine reuses the per-node loop counters and forces exit at the cap. `agent-decision` gains `max_iterations` (subsuming the removed `agent-loop-decision`). The dashboard ↻ iteration badge is driven by `flow:loop-iteration`, emitted only when a backward edge is actually taken (never inferred from the presence of `max_iterations`). `code-decision` lifecycle events are tagged `kind: "code-decision"`.
- **Unified node failure model** (`node-failure-model` capability) — every node now resolves to exactly one outcome: `success`, `soft`, or `hard`. `success` routes `on_complete`; a `soft` failure routes `on_error`; a `hard` failure aborts in-flight parallel steps, skips pending steps, and ends the flow with status `error` and the failure message surfaced in the flow result. Agent failures are classified **structurally** (no error-message parsing): `finish(complete)` → success, `finish(error|blocked)` → soft, no-finish **with** a terminal API error → hard, no-finish **without** an API error → soft. The no-finish nag is capped at 2 reminders, then a clean soft failure (no more `status:"unknown"`).
- **`FlowHardError`** — exported from the package entrypoint. Code/extension nodes signal an unconditional hard stop with `throw new FlowHardError(msg)`; a plain `throw` is soft. Also exports the `FailureOutcome` / `FailureInfo` types and the `classifyAgentOutcome` / `classifyThrownError` / `resolveRouteOutcome` helpers.
- pi-flows relies on pi-coding-agent's built-in transient-error retry and adds **no** redundant retry layer; an agent error reaching the engine is terminal.
- **Agent node contract enhancements** (`enhance-agent-node-contract`) — three additive agent frontmatter fields plus enforced outputs:
  - **`fork_session: true|false`** (default `false`) — opt-in to inherit the operator's main-session conversation data. When set, the spawned agent's session is forked from the operator's persisted session file via the SDK `SessionManager.forkFrom`; falls back to a fresh in-memory session when the main session is not persisted. Agent writes land in the fork, not the operator's live session.
  - **`context_files: [paths]`** — each path is read at spawn and injected into the agent's system prompt as a `## Context: <path>` preamble section. Missing/unreadable files are skipped (non-fatal). `AGENTS.md` is just one possible path.
  - **Output `type` / `pattern` constraints** — declared `outputs` entries accept optional `type: string|number|boolean` and `pattern: <regex>`. Values stay string-valued downstream; the constraints validate the string content (`number` → numeric string, `boolean` → `true`/`false`, `pattern` → regex match). Explicit `pattern` wins over `type`; an invalid regex degrades to an unconstrained required string.
  - First test coverage for agent parsing, finish-tool schema construction, output validation, context-file loading, and the fork/in-memory session decision.
- **Edit-mode toggle** (`add-edit-mode-toggle`) — a single switch couples the authoring tools and the `edit-flow` skill's prompt-visibility, applied live. New command **`/flows:edit-mode <on|off>`** and inbound dashboard event **`flow:set-edit-mode { enabled }`** converge on one handler that: writes `flows.editFlow` to the project `.pi/settings.json` (read-merge-write, never the global file); materializes/syncs a **project-local** skill copy at `.pi/skills/edit-flow/SKILL.md` (from the packaged template, never `node_modules`) with frontmatter `disable-model-invocation: !enabled`; reconciles `flow_agents`/`flow_write`; and triggers a live reload on the command path (`ctx.reload()`). On → AI sees the skill + has the tools; off → skill hidden from the prompt (still reachable via explicit `/skill:edit-flow`) + tools inactive. The project-local skill is also synced at every `session_start` (idempotent), so it is discoverable by default with frontmatter reflecting the current setting. The event path has no `reload()` (base `ExtensionContext`): tools update immediately, skill visibility applies next session.
- **Flow-wiring hardening** (`harden-flow-wiring`) — end-to-end test coverage for the template-expansion engine (all 10 variable forms, typed-output resolution for agent & code nodes, input wiring, edge cases) plus a finish-output retry contract test.
- **First-class node kind** (`surface-node-kind`) — a single `NodeKind` discriminator (`agent | fork | agent-decision | code | code-decision`, exported from the package) is now emitted by every node executor and carried end-to-end: through the `FlowManager` fan-out (which previously dropped it), on the `flow:agent-started` / `flow:agent-complete` payloads, and into the persisted `FlowEventRecord.data` — so live and replayed runs can pick a card renderer by node type, and a code node's `logger()` output is a program log by virtue of its card's kind. Code/code-decision started events also carry the resolved handler `target`. `FlowObserver.onAgentStarted`/`onAgentComplete` gain an optional `extra: { nodeKind?, target? }` argument (additive). No new `flow:*` event or `FLOW_EVENT_MAP` entry; the dashboard reducer reads `nodeKind` off `flow_agent_started` (cross-repo follow-up, lands independently, degrades to a generic card when absent).

### Changed

- **BREAKING (flow layout):** each flow is now a self-contained directory — `.pi/flows/flows/<namespace>/<name>/flow.yaml`, with its code-node handlers (`<id>.ts`, `<id>.ts.default`) **co-located in the same directory**. Handlers resolve relative to the flow's own directory (`dirname(flow.source)/<id>.ts`) in both the executor and the generator, so the scaffolded template path and the runtime path always match (fixes the prior drift where the generator wrote to `.pi/flows/flows/handlers/<frontmatter-name>/` while the runtime read `.pi/flows/handlers/<namespace>:<name>/`). Discovery derives the `/<namespace>:<name>` command from the directory structure; deleting a flow removes its whole directory (handlers can't be orphaned). The old flat `<name>.yaml` layout and the parallel `.pi/flows/handlers/` tree are **no longer read** (no fallback). Migrate: `mv <name>.yaml <name>/flow.yaml` and move that flow's handlers into the directory.
- **BREAKING (peer deps):** require `@earendil-works/pi-coding-agent`, `pi-tui`, `pi-ai` `^0.80.0` (was `^0.74.0`, which excluded the 0.80 runtime). Dropped the dead pi-ai `getModel` fallback (removed in 0.80; registry resolution unchanged).
- **BREAKING (keybindings):** all flow keybindings moved to the `alt+<letter>` namespace to stop colliding with pi-ai's `ctrl+<letter>` editor/app defaults (`ctrl+o` `app.tools.expand`, `ctrl+t` `app.thinking.toggle`, etc.): abort/dismiss `Ctrl+X` → **`alt+x`**, inspect (navigate mode) `Ctrl+O` → **`alt+o`**, toggle thinking in the agent-detail overlay `Ctrl+T` → **`alt+t`** (AUTO toggle was already `alt+a`). Abort and inspect now register through pi's keybinding manager (`flow.abort`, `flow.inspect`), so they are rebindable via `~/.pi/agent/keybindings.json` and inert outside flow UI. Modal navigation (arrows/Enter/Esc/Backspace) is unchanged.

- **BREAKING (behavioral):** a soft-eligible failure on a node with **no `on_error`** now **hard-fails the flow** (fail-fast) instead of silently continuing. Flows that relied on silent continuation must add an `on_error` target to the node to keep going.
- **BREAKING (validation):** template references are now validated **fail-loud at flow-load**. `${{result.X}}` / `${{result.X.field}}` is a hard error when `X` is an unknown step, when `.field` is neither a declared output (agent/code node) nor a standard field (`summary`/`status`/`fullOutput`), or when `X` is not ordered before the referencing step (via transitive `blockedBy` or `on_complete`/`on_error`/branch/loop routing). The engine does not auto-add the edge. Existing flows with typos or undeclared dependencies will now fail validation instead of silently expanding to empty strings.
- **Loop iteration counter is 1-based and consistent** — the loop body executing pass N and the loop-decision step now both observe `${{loop.STEP.iteration}} == N` (the first body pass sees `1`, not `0`).
- **Removed the dead `reads` step field** — it was parsed but never consumed. File-content injection is provided by the agent `context_files` frontmatter field.

### Removed

- **BREAKING:** the **`conditional`** step type is removed (superseded by `code-decision`). Migrate: replace `type: conditional` with `type: code-decision`, read the value previously in `check: <stepId>.<key>` as a handler **input**, and return `{ branch: "present" }` or `{ branch: "absent" }` with `branches: { present: <present-target>, absent: <absent-target> }`. Standard fields (`summary`/`status`/`fullOutput`) remain available as `${{result.<stepId>.<field>}}` inputs. The parser rejects `type: conditional` with this migration hint.
- **BREAKING:** the **`agent-loop-decision`** step type is removed (a loop is now a backward `*-decision` branch). Migrate: replace `type: agent-loop-decision` with `type: agent-decision`, move `loop_target`/`exit_target` into `branches:` (e.g. `branches: { rework: <loop_target>, done: <exit_target> }`), and keep `max_iterations`. The agent calls `finish(branch="rework")` or `finish(branch="done")`. The parser rejects `type: agent-loop-decision` with this migration hint.
- Corrected the `code-node` spec wording: a successful code node sets `files` to `[]` (a `ResultFile[]`), not `""`.
- **Declared agent outputs are now REQUIRED by default** (behavior change). The finish-tool schema makes each declared output a required, optionally pattern-/type-constrained string, so a non-conforming `finish` call is rejected by the SDK and re-prompted via the existing finish retry loop; the step fails after `MAX_FINISH_RETRIES`. Existing agents that declared outputs but sometimes omitted them will now be retried/failed (mitigated by the retry loop).

## [v0.2.4] - 2026-06-23

### Added

- **Flow-run session persistence** (`extensions/flow-engine/flow-persist.ts`) — the `EventEmitObserver` now durably records every flow-run lifecycle event into the pi session via `pi.appendEntry("flow-event", …)` (record shape `FlowEventRecord { seq, eventType, data, flowRunId }`, `eventType` = the mapped dashboard protocol name). Persistence is additive and best-effort. This is the engine half of reload survival; the dashboard replay half is delegated (see `openspec/changes/persist-flow-runs/DASHBOARD-DELEGATION-BRIEF.md`). Architect events are a scoped-out follow-up.
- **`flow:agent-error` event** — emitted for step-level agent failures (derived at the `FlowManager.onAgentComplete` fan-out when `result.success === false`), giving the dashboard `{kind:"error"}` timeline entry a producer. Added `onError` to the `FlowObserver` interface. Tool errors still travel via `flow:subagent-tool-result`.
- **Orphaned-flow reconciliation on resume** (`flow-orphan-reconciliation` capability) — a flow lives and dies with its parent process, so a hard kill left a non-terminal persisted stream that hung the dashboard card on "running" with a no-op Abort. On `session_start`, `findOrphanedRun()` now scans persisted `flow-event` entries; a run with no terminal `flow_complete` is reconciled by emitting `flow:complete` live and persisting a `flow_complete` tagged with the orphan's `flowRunId` (status `aborted`), with `seedSeq()` keeping the synthesized terminal ordered after mid-run events. `flow:abort` now reconciles when no flow is live instead of silently no-opping. No `pi-agent-dashboard` change required.
- **Flush-gate marker swallow fix** — `FlowEventPersister` markers now carry a complete zero `Usage` (incl. `cost`). Without it, on resume pi's `_findLastAssistantMessage()` returns the marker and the next user send threw in `calculateContextTokens(usage.totalTokens)`; the throw was swallowed by `emitError`, silently dropping the user's message.

## [v0.2.3] - 2026-06-05

### Changed

- **Release workflow hardening** (`.github/workflows/publish.yml`) — the `publish` job now verifies `package.json` matches the resolved tag and fails loud on drift, instead of trusting an unbumped tag. `prepare` remains the single source of truth for versioning.
- **`prepare` commit is skip-if-clean** — the `Commit, tag, and push` step no longer hard-fails when the tree is already at the target version (CHANGELOG already dated, no version delta). It skips the commit + branch-push and still tags + pushes the tag so `publish` proceeds.

## [v0.2.2] - 2026-06-05

### Added

- **CI workflow** (`.github/workflows/ci.yml`) — runs `lint + typecheck + test` on Node 20, 22, 24 for every push to `develop` and every pull request.
- **Release workflow** (`.github/workflows/publish.yml`) — three jobs (`prepare`, `publish`, `github-release`). Triggered by tag-push (`v*`) or `workflow_dispatch` with version input. Publishes to npm with `--provenance` via Trusted Publishing (OIDC), gated by the `npm-publish` GitHub environment. Drafts a GitHub Release with notes extracted from the matching CHANGELOG section.
- **`tsconfig.json`** at repo root — strict mode, `noEmit`, ES2022 / `bundler` resolution; powers the new `typecheck` script.
- **ESLint flat config** (`eslint.config.js`) — `@eslint/js` + `typescript-eslint` recommended, tuned for the existing codebase.
- **`docs/releasing.md`** + **`agent-docs/releasing.md`** — operator runbook for the release workflow (human + caveman mirror).
- **CI status badge** in `README.md`.

### Changed

- Fixed 19 pre-existing TypeScript errors surfaced by the new `typecheck` step — API drift against `@earendil-works/pi-coding-agent@^0.74.0`. Touches: tool registrations (`label` field), `AgentResult` error-path returns, `ExtensionUIContext` stub, `FlowStep.blockedBy` narrowing, and small call-site signatures. No runtime behaviour change.
- `package.json` — added `lint`, `typecheck` scripts; added `eslint`, `@eslint/js`, `typescript-eslint`, `typescript`, `@types/node` to `devDependencies`.
- `AGENTS.md` — expanded "Running, Testing, Deploying" table to cover `lint`, `typecheck`, `CI`, and the new release workflow.
- `.gitignore` — removed `package-lock.json` so the lockfile is committed (required by `npm ci` in CI).

## [0.2.0] - 2026-05-15

### Changed

- **Tracked upstream npm scope migration.** All three pi-namespace peers and matching devDependencies renamed from `@mariozechner/*` to `@earendil-works/*` and bumped from `^0.69.0` to `^0.74.0`:
  - `@mariozechner/pi-ai` → `@earendil-works/pi-ai`
  - `@mariozechner/pi-coding-agent` → `@earendil-works/pi-coding-agent`
  - `@mariozechner/pi-tui` → `@earendil-works/pi-tui`

  Upstream `pi-coding-agent` 0.74.0 moved the entire `pi-mono` workspace to the `@earendil-works/*` scope and relocated the repo to `earendil-works/pi-mono`. The old `@mariozechner/*` scope is frozen at 0.73.1. This is a **breaking change for consumers** — projects pinning the old scope must migrate their lockfiles.

### Compatibility notes (0.69 → 0.74)

Skipped releases include several breaking changes. Audit before consumption:
- **0.72** — `compat.reasoningEffortMap` replaced with model-level `thinkingLevelMap`. If a flow registers providers/models with `reasoningEffortMap`, migration required.
- **0.71** — built-in Google Gemini CLI and Antigravity providers removed.
- **0.69** — `session_replacement` invalidates captured `pi` / command `ctx` after `newSession()` / `fork()` / `switchSession()`; long-lived references must move into the `withSession` callback.
- **0.69** — TypeBox 1.x migration upstream; the legacy `@sinclair/typebox` 0.34.x alias still loads, no change required for pi-flows today.

## [0.1.1] — Unreleased

### Added

- **Additive emission of `flow:architect-error` alongside `flow:architect-init-error`.** All six init-error sites in `extensions/flow-workspace/index.ts` now emit a parallel `flow:architect-error` event with `{ phase: "init", reason, message }`. Surfaces architect init failures in the dashboard via the existing `FLOW_EVENT_MAP["flow:architect-error"]` mapping without renaming the TUI-internal event.
- **Additive emission of `flow:architect-cancelled` alongside `flow:architect-abort`.** The Ctrl+X abort in `extensions/flow-engine/flow-tui.ts` now also emits `flow:architect-cancelled` with `{ reason: "user-abort" }`. Surfaces user-initiated aborts in the dashboard via the existing `FLOW_EVENT_MAP["flow:architect-cancelled"]` mapping.
- **`flow:summary-started` event** emitted at the top of the `flow:complete` handler in `extensions/flow-summary/index.ts`. Dashboard observers can now render a "generating summary…" intermediate state. Matches the existing `flow:summary-ready` lifecycle event symmetrically.
- **`docs/dashboard-integration.md`** explaining the two-repo split: pi-flows owns the engine + events; pi-agent-dashboard's `packages/flows-plugin/` owns the React reaction. Documents why source relocation to pi-flows is not planned (the dashboard's primitive-registry pattern supersedes it). Linked from `README.md`.

### Changed

- **peerDependencies pinned away from `"*"`.** All four pi-namespace peers (`@mariozechner/pi-ai`, `@mariozechner/pi-coding-agent`, `@mariozechner/pi-tui`, `@sinclair/typebox`) and matching `devDependencies` now declare real semver caret ranges (`^0.69.0` and `^0.34.49` respectively, matching the versions in CI). The package is now publishable on npm without peer-range warnings; no install-graph change for existing users (caret of currently installed version satisfies itself).

### Notes

- OpenSpec change: `align-with-dashboard-plugins`.
- Cross-repo follow-up in `pi-agent-dashboard` documented as a delegation brief inside the change folder: removes the stale "pi-flows intentionally NOT bundled until license declared" comment in `packages/shared/src/recommended-extensions.ts` and adds `"pi-flows"` to `BUNDLED_EXTENSION_IDS` (pi-flows has MIT `LICENSE` since `fe5f119`).
