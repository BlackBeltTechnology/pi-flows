# flow-parent-questions Specification

## Purpose
Lets flow agents, their extension prompts and fork steps get a decision from the parent session's model instead of a human dialog: the asker parks until the parent answers, several questions may be open at once, and an optional timeout returns a default steering text.

## Requirements

### Requirement: A run is parent-attached only when its starter can answer
A run SHALL be parent-attached when started by the `flow_run` tool, by `flow:run` with `notifyParent: true`, or by a slash command in a session with a UI (interactive or RPC). Every other run SHALL be detached and SHALL never open a question.

#### Scenario: flow_run
- **WHEN** the parent model starts a flow with `flow_run`, in any session mode
- **THEN** the run SHALL be parent-attached (in print/JSON mode the parent receives questions through `flow_control wait`, since no later turn may follow)

#### Scenario: Slash command in an interactive session
- **WHEN** a flow is started with its slash command in an interactive session
- **THEN** the run SHALL be parent-attached

#### Scenario: Slash command in print mode
- **WHEN** a flow is started with its slash command in print or JSON mode
- **THEN** the run SHALL be detached

#### Scenario: Host automation dispatch
- **WHEN** a host emits `flow:run` without `notifyParent`
- **THEN** the run SHALL be detached

### Requirement: Invalid `ask_parent` arguments return an error
`ask_parent` SHALL return an error result without opening a question when `question` is empty, `timeout_s` is not an integer from 1 to 86400, `default` is given without `timeout_s`, or `default` is not one of `options` while `options` are given and `allowCustom` is off.

#### Scenario: Default without timeout
- **WHEN** an agent calls `ask_parent({question: "x", default: "y"})`
- **THEN** the call SHALL return an error result and no question SHALL open

### Requirement: A timed-out question returns the default text
When `timeout_s` passes without a reply, the question SHALL close and the asker SHALL receive `default`, or without it a built-in text saying no answer came and the agent must decide and state its assumption. A later reply SHALL be rejected as not pending.

#### Scenario: Custom default on timeout
- **WHEN** an agent calls `ask_parent({question, timeout_s: 60, default: "Skip the migration"})` and no reply arrives within 60 s
- **THEN** the call SHALL return `"Skip the migration"` and the question SHALL be closed

#### Scenario: Built-in default on timeout
- **WHEN** an agent calls `ask_parent({question, timeout_s: 60})` and no reply arrives
- **THEN** the call SHALL return a text stating the parent did not answer and the agent must decide and state its assumption

#### Scenario: Late reply
- **WHEN** the parent replies after the question timed out
- **THEN** the reply SHALL be rejected as not pending

### Requirement: Several questions may be open at once
Questions from parallel steps, fan-out instances and extension prompts SHALL be open concurrently. Each SHALL have a `question_id` unique within the process and not derived from a counter, and SHALL record its run, step, agent and, for fan-out, item index. Each asker SHALL park and resume independently.

#### Scenario: Two parallel agents ask
- **WHEN** parallel steps `a` and `b` each call `ask_parent`
- **THEN** two questions SHALL be open with distinct ids, recording steps `a` and `b`
- **AND** replying to `b`'s question SHALL resume only `b`

#### Scenario: Fan-out instances ask
- **WHEN** instances 0 and 2 of a fan-out step each call `ask_parent`
- **THEN** each open question SHALL record its item index

### Requirement: Option questions validate the answer
A reply to an `ask_parent` or extension question with `options` SHALL be accepted only if it names one option, several with `multiSelect` (as a list), or free text with `allowCustom`. Fork replies follow the fork rules below. A rejected reply SHALL leave the question open and report the valid options.

#### Scenario: Invalid option
- **WHEN** a question has options `["a", "b"]` without `allowCustom` and the parent replies `"c"`
- **THEN** the reply SHALL be rejected listing `a` and `b`, and the question SHALL stay open

#### Scenario: Multi-select answer
- **WHEN** a question has options `["a", "b", "c"]` with `multiSelect` and the parent replies `["a", "c"]`
- **THEN** the asker SHALL receive both selections

### Requirement: Agent extension prompts become parent questions
In a parent-attached run, `ctx.ui.select`, `confirm` and `input` called by the extension tools of an `agent` or `agent-decision` step with effective `ask: true` SHALL open parent questions (the options; `yes`/`no`; free text) recording the step and item, and resolve with the reply. The prompt's own `signal` and `timeout` SHALL close the question. In a detached run, or with `ask: false`, they SHALL resolve as cancelled.

#### Scenario: Extension confirm
- **WHEN** an agent's extension tool calls `ctx.ui.confirm("Overwrite?")` in a parent-attached run and the parent replies `"yes"`
- **THEN** the confirm SHALL resolve `true`

#### Scenario: Extension prompt aborted
- **WHEN** an extension prompt's own signal aborts while its question is open
- **THEN** the question SHALL close with `via: "cancel"` and the prompt SHALL resolve as cancelled

### Requirement: The parent may delegate a fork to its decider
When a fork has a decider, its question SHALL offer delegation, and with `allowCustom` accept free text. A `decide` reply, or free text, SHALL resolve the fork through its decider chain steered by the notes or text. Without a decider, a fork reply SHALL name its option(s); `decide` and free text SHALL be rejected as invalid even with `allowCustom`.

#### Scenario: Delegation
- **WHEN** a fork with a decider asks and the parent replies `decide` with notes `"prefer the safe path"`
- **THEN** the fork SHALL be resolved by its decider with those notes

#### Scenario: Free text steers the decider
- **WHEN** an `allowCustom` fork with a decider asks and the parent replies `"only the docs changed"`
- **THEN** the decider SHALL resolve the fork with that text as guidance

#### Scenario: No decider
- **WHEN** a fork without a decider asks and the parent replies `decide`
- **THEN** the reply SHALL be rejected as invalid and the question SHALL stay open

### Requirement: An exhausted delegation routes to on_error or is re-asked once
If the delegated decider chain produces no valid branch, a fork with `on_error` SHALL route there as today; otherwise it SHALL open one new question stating why, offering only its options (no delegation, no free text).

#### Scenario: Decider exhausted without on_error
- **WHEN** a delegated decider of a fork without `on_error` yields no valid branch
- **THEN** a new question SHALL open for the same fork with the reason in its text, accepting only the fork's options

#### Scenario: Decider exhausted with on_error
- **WHEN** a delegated decider of a fork with `on_error: recover` yields no valid branch
- **THEN** the flow SHALL route to `recover` without a new question

### Requirement: Fork steps may declare a timeout and default
A fork MAY declare `ask_timeout_s` (integer 1–86400) and `ask_default` (an option, or a list of options for `multiSelect`). On timeout the fork SHALL take the `ask_default` branch(es). `ask_default` MAY be declared alone, as the fork's first fallback; `ask_timeout_s` SHALL require `ask_default`. Loading or validating a flow SHALL reject an out-of-range timeout, an `ask_default` that is not among the options, and `ask_timeout_s` without `ask_default`.

#### Scenario: Fork times out
- **WHEN** a fork with `ask_timeout_s: 120` and `ask_default: "skip"` gets no reply in 120 s
- **THEN** the flow SHALL take the `skip` branch

#### Scenario: Invalid default
- **WHEN** a flow file declares a fork with `ask_default: "maybe"` and options `["fix", "skip"]`
- **THEN** loading or validating the flow SHALL report an error

#### Scenario: Default without a timeout
- **WHEN** a fork declares `ask_default: "skip"` and no `ask_timeout_s`
- **THEN** the flow SHALL load, and `skip` SHALL be the fork's first fallback

### Requirement: Questions close when their asker can no longer continue
Every open question SHALL close, and later replies SHALL be rejected as not pending, when the run ends for any reason (success, error, hard-fail halt, cancel) or the asking step is aborted. A closed agent question SHALL stop the parked call; a closed fork question SHALL end the fork as cancelled without routing and without an unhandled rejection.

#### Scenario: Run cancelled while asking
- **WHEN** a run with two open questions is cancelled
- **THEN** both questions SHALL close and the run SHALL end `aborted`

#### Scenario: Hard-fail halt
- **WHEN** a step hard-fails while another step's question is open
- **THEN** the open question SHALL close and the run SHALL halt

#### Scenario: Fork question closed
- **WHEN** a fork's question is closed by a cancel
- **THEN** no branch of the fork SHALL run

### Requirement: Agent and fork steps have an ask switch
`agent`, `agent-decision` and `fork` steps SHALL accept `ask: true | false`. A flow MAY declare a top-level `ask:` as the default for these steps. Without either, `agent` and `fork` SHALL default to `true` and `agent-decision` to `false`. `ask: true` lets the step ask the parent in a parent-attached run; `ask: false` means the step never opens a question. Validation SHALL reject a non-boolean value, and `ask` on a `code` or `code-decision` step.

#### Scenario: Flow default applies
- **WHEN** a flow declares `ask: false` and one of its agent steps declares nothing
- **THEN** that step SHALL behave as `ask: false`

#### Scenario: Step overrides the flow default
- **WHEN** a flow declares `ask: false` and a fork declares `ask: true`
- **THEN** in a parent-attached run that fork SHALL ask the parent

#### Scenario: Ask on a code step
- **WHEN** a `code` step declares `ask: false`
- **THEN** validation SHALL report an error stating that a code node asks exactly when its handler calls `ctx.parent.ask`

#### Scenario: Invalid value
- **WHEN** an agent step declares `ask: sometimes`
- **THEN** validation SHALL report an error naming the step and stating that `ask` is `true` or `false`

### Requirement: The ask switch adds or removes the agent's `ask_parent` tool
In a parent-attached run, the agent of an `agent` or `agent-decision` step with effective `ask: true` SHALL get the `ask_parent` tool, and with `ask: false` SHALL NOT get it, whatever its `tools:` list says. With `ask: false`, the agent's extension prompts SHALL resolve as cancelled.

#### Scenario: Switch on
- **WHEN** an agent step with `ask: true` starts in a parent-attached run
- **THEN** the agent SHALL have `ask_parent`

#### Scenario: Switch off
- **WHEN** an agent step with `ask: false` starts in a parent-attached run
- **THEN** the agent SHALL NOT have `ask_parent`, and an extension tool's `ctx.ui.select` SHALL resolve as cancelled without opening a question

#### Scenario: Decision step opts in
- **WHEN** an `agent-decision` step declares `ask: true` in a parent-attached run
- **THEN** its decision agent SHALL have `ask_parent`

### Requirement: The agent's prompt explains whether it can ask
The system prompt of an `agent` or `agent-decision` step SHALL state whether the agent can ask the parent. With `ask_parent`, it SHALL explain: ask only when blocked on a decision it cannot make from its task and the run context; the call waits for the answer, up to a timeout; put the facts the parent needs in `context`. Without `ask_parent`, it SHALL say the agent cannot ask anyone and must decide, stating its assumptions in its result.

#### Scenario: Agent with the tool
- **WHEN** an agent step with `ask: true` starts in a parent-attached run
- **THEN** its system prompt SHALL describe `ask_parent` and when to use it

#### Scenario: Agent without the tool
- **WHEN** an agent step with `ask: false`, or any agent step of a detached run, starts
- **THEN** its system prompt SHALL state that it cannot ask and must decide and state its assumptions

### Requirement: A flow may require a parent
A flow MAY declare `parent: required` (default `optional`). A detached start of such a flow SHALL be declined before any step runs: `flow:run` SHALL emit a rejection `flow:complete` stating that the flow needs a parent, a print-mode slash command SHALL report that error, and programmatic `runFlow` SHALL reject. A parent-attached start SHALL run normally.

#### Scenario: Detached dispatch declined
- **WHEN** a host emits `flow:run` without `notifyParent` for a flow declaring `parent: required`
- **THEN** a rejection `flow:complete` SHALL be emitted and no `flow:flow-started` SHALL be emitted

#### Scenario: Attached start
- **WHEN** the parent model starts the same flow with `flow_run`
- **THEN** the run SHALL start

### Requirement: Forks resolve by a fixed fallback when no answer can come
A fork SHALL use its fallback when it cannot ask (the run is detached, or its effective `ask` is `false`), or when its question times out. The fallback SHALL be `ask_default` when declared, else the fork's decider chain when it has one, else a soft failure that routes to `on_error` when set and hard-fails the run otherwise. A fork SHALL never take its first option by default.

#### Scenario: Fork with ask false and a decider
- **WHEN** a parent-attached run reaches a fork with `ask: false`, no `ask_default`, and a decider
- **THEN** no question SHALL open and the decider chain SHALL pick the branch

#### Scenario: Detached fork with a default
- **WHEN** a detached run reaches a fork declaring `ask_default: "skip"`
- **THEN** the flow SHALL take the `skip` branch

#### Scenario: Nothing to fall back on
- **WHEN** a detached run reaches a fork with no `ask_default`, no decider and no `on_error`
- **THEN** the run SHALL hard-fail naming the fork, and no branch of the fork SHALL run

#### Scenario: Never-asking fork without a fallback
- **WHEN** a fork declares `ask: false` and has no `ask_default`, no decider and no `on_error`
- **THEN** validation SHALL report an error naming the fork

### Requirement: Every question carries a context block
Every question SHALL carry a context block, shown next to the question in the posted `flow:ask` message, in `flow_control wait` / `status` and in `flow:question`. It SHALL hold the flow and asking step, each declared run-context value, the `changes` file list (paths with added/removed line counts, no patches), the `summary` of each completed upstream step, and the asker's payload. It SHALL be labelled as data from the flow, not instructions.

#### Scenario: Upstream work is visible
- **WHEN** step `review` (upstream of fork `ship?`) completed with summary `"2 findings"`, the run context holds `ticket = "ABC-1"`, and `ship?` asks
- **THEN** the parent SHALL see `ticket = "ABC-1"` and `review: 2 findings` in that question's context block

#### Scenario: Changed files listed
- **WHEN** an upstream step edited `src/a.ts` (+5 −2) and a later step asks
- **THEN** the context block SHALL list `src/a.ts +5 -2` and SHALL NOT include the patch

### Requirement: Askers may attach a context payload
`ask_parent` and code-node asks SHALL accept an optional `context` object. A fork MAY declare `ask_context:`, a map of names to template strings expanded when the fork asks. The payload SHALL appear in the question's context block, under the asker's own section.

#### Scenario: Fork attaches findings
- **WHEN** a fork declares `ask_context: { findings: "${{result.review.findings}}" }` and asks
- **THEN** its context block SHALL contain `findings` with the expanded value

#### Scenario: Agent attaches a payload
- **WHEN** an agent calls `ask_parent({ question: "Rename?", context: { file: "src/a.ts" } })`
- **THEN** the question's context block SHALL contain `file: "src/a.ts"`

### Requirement: The context block is size-capped
A question's rendered context block SHALL be capped at a configurable size (setting `flows.questionContextMaxBytes`, default 8192). When over the cap, the asker's payload SHALL be kept first, then the run-context values, then upstream summaries, then the `changes` list. Each cut part SHALL end with a truncation marker.

#### Scenario: Large upstream output
- **WHEN** the run context holds a 50 KB value and a question opens
- **THEN** the rendered block SHALL be no larger than the cap, and the cut value SHALL end with a truncation marker

### Requirement: Questions have a default timeout
A question without its own timeout SHALL close after a configurable default (setting `flows.askTimeoutS`, default 3600; `0` disables it). On that timeout an agent SHALL receive the built-in no-answer text, a fork SHALL use its fallback, a code ask SHALL resolve `{ via: "timeout" }`, and an extension prompt SHALL resolve as cancelled.

#### Scenario: Agent question without timeout
- **WHEN** an agent calls `ask_parent` without `timeout_s` under the default setting and no reply arrives for an hour
- **THEN** the call SHALL return the built-in no-answer text and the question SHALL close

#### Scenario: Default timeout disabled
- **WHEN** `flows.askTimeoutS` is `0` and an agent asks without `timeout_s`
- **THEN** the question SHALL stay open until a reply, a cancel or the end of the run

### Requirement: Code nodes ask the parent
A code node asks exactly when its handler calls the ask API; code nodes have no `ask` switch. `code` and `code-decision` handlers SHALL have `ctx.parent.ask(spec)` (`question`; optional `options`, `multiSelect`, `allowCustom`, `timeoutS`, `default`, `context`, `signal`). It SHALL return a promise that never rejects, resolving to `{ via: "reply", answer, notes? }`, `{ via: "timeout", answer? }`, `{ via: "cancel" }` or `{ via: "no-parent" }`. Invalid arguments SHALL throw synchronously.

#### Scenario: Parent answers
- **WHEN** a code node in a parent-attached run awaits `ctx.parent.ask({ question: "Apply?", options: ["apply", "skip"] })` and the parent replies `"apply"`
- **THEN** the promise SHALL resolve `{ via: "reply", answer: "apply" }`

#### Scenario: Timeout with default
- **WHEN** the call passes `timeoutS: 60, default: "skip"` and no reply arrives within 60 s
- **THEN** the promise SHALL resolve `{ via: "timeout", answer: "skip" }`

#### Scenario: No parent
- **WHEN** the run is detached
- **THEN** the promise SHALL resolve `{ via: "no-parent" }` at once and no question SHALL open

#### Scenario: Handler withdraws its question
- **WHEN** the handler aborts the `signal` it passed while the question is open
- **THEN** the question SHALL close and the promise SHALL resolve `{ via: "cancel" }`

#### Scenario: Ask without awaiting at once
- **WHEN** a handler starts an ask, does other work, then awaits the promise
- **THEN** the question SHALL be open during that work and the later await SHALL yield its result

### Requirement: `ask_parent` opens a question and waits for the answer
The `ask_parent` tool SHALL take `question` and optional `options`, `multiSelect`, `allowCustom`, `timeout_s`, `default`, `context`. A call SHALL open a question and park the agent until it closes; the result SHALL be the answer text. Fork deciders SHALL never get `ask_parent`, whatever any `ask` switch says, because they often act on the parent's behalf and asking back would loop.

#### Scenario: Agent receives the parent's answer
- **WHEN** an agent calls `ask_parent({question: "Use v2 API?"})` and the parent replies `"yes, v2"`
- **THEN** the call SHALL return `"yes, v2"` and the agent SHALL continue its turn

#### Scenario: Available despite a tools allowlist
- **WHEN** an agent step with `ask: true` declares `tools: read, grep` in a parent-attached run
- **THEN** it SHALL be able to call `ask_parent`

#### Scenario: Detached run
- **WHEN** a run is detached
- **THEN** its agents SHALL NOT have `ask_parent`

#### Scenario: Fork deciders excluded
- **WHEN** a fork's decider chain runs in a parent-attached run (as the fork's fallback, or delegated by the parent)
- **THEN** its agent SHALL NOT have `ask_parent`, and its extension prompts SHALL resolve as cancelled

### Requirement: Forks ask the parent when their switch is on
A fork with effective `ask: true` in a parent-attached run SHALL ask the parent with its expanded question and options, honouring `multiSelect`. The answer SHALL select the branch(es); reply notes SHALL become the fork's notes; the fork answer SHALL be recorded as given (a list for multi-select).

#### Scenario: Parent picks a branch
- **WHEN** a fork with options `["fix", "skip"]` asks and the parent replies `"skip"` with notes `"flaky test"`
- **THEN** the flow SHALL take the `skip` branch and the fork's notes SHALL be `"flaky test"`

#### Scenario: Parent picks several branches
- **WHEN** a `multiSelect` fork asks and the parent replies `["fix", "skip"]`
- **THEN** both branches SHALL be taken

### Requirement: Detached runs open no questions
In a detached run no question SHALL open: forks SHALL resolve through their fallback, code-node asks SHALL resolve `{ via: "no-parent" }`, and extension prompts SHALL resolve as cancelled. In a session with a UI this replaces the former human dialogs.

#### Scenario: Detached fork
- **WHEN** a detached run reaches a fork
- **THEN** no question SHALL open and the fork SHALL resolve through its fallback

#### Scenario: Detached code ask
- **WHEN** a code node of a detached run calls `ctx.parent.ask`
- **THEN** the call SHALL resolve `{ via: "no-parent" }`

### Requirement: Code nodes leave one-way notes for the parent
A code handler SHALL have `ctx.parent.tell(text)`, which opens no question and returns at once. In a parent-attached run, the text SHALL be stored in the mailbox, tagged with the run and step, and returned by the parent's next `flow_control wait` (and listed by `flow_control status`); the call SHALL return `true`. Nothing SHALL be sent into the parent session. Otherwise it SHALL store nothing and return `false`.

#### Scenario: Notes read in order
- **WHEN** a code node calls `tell` three times and the parent then calls `flow_control wait`
- **THEN** `wait` SHALL return the three texts in order, and no message SHALL have been sent to the parent session

#### Scenario: Detached
- **WHEN** a code node of a detached run calls `tell`
- **THEN** it SHALL return `false` and nothing SHALL be stored
