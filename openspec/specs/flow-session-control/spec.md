# flow-session-control Specification

## Purpose
Lets the parent session's model drive a flow like an orchestrator: start it, read its questions, notes and outcome when it chooses (`wait` or `status`; nothing is ever pushed into the session), answer questions and cancel.

## Requirements

### Requirement: The parent starts a flow with `flow_run`
The main session SHALL have a `flow_run` tool taking `flow` and optional `task` and `inputs`. It SHALL start a parent-attached run through the shared dispatch path and return the `runId` once started, or an error result with the decline reason (unknown flow, already running, gate, invalid inputs). A missing `task` for a `task_required` flow SHALL be rejected as an invalid tool argument before dispatch.

#### Scenario: Start a flow
- **WHEN** the parent calls `flow_run({flow: "batch:apply", task: "plan.json"})` and no flow is running
- **THEN** the tool SHALL return the new run's `runId` while the flow runs in the background

#### Scenario: Already running
- **WHEN** the parent calls `flow_run` while a run is active
- **THEN** the tool SHALL return an error result with the engine's "already running" reason and SHALL NOT return the active run's id

#### Scenario: Task required
- **WHEN** the parent calls `flow_run` without `task` for a flow with `task_required: true`
- **THEN** the tool SHALL return an invalid-argument error result and no dispatch SHALL happen

#### Scenario: Invalid inputs
- **WHEN** the parent calls `flow_run` with inputs that fail the flow's input schema
- **THEN** the tool SHALL return an error result with the input diagnostic and no run SHALL start

### Requirement: The parent answers with `flow_control reply`
`flow_control {action: "reply"}` SHALL accept one answer (`question_id`, `answer` as text or list, optional `notes`, optional `decide`) or several (`replies: [...]`), and report per question `answered`, `invalid` (with the reason and valid options) or `not_pending`. Each accepted answer SHALL resume its asker.

#### Scenario: Answer two questions at once
- **WHEN** the parent replies `{replies: [{question_id: "<q1>", answer: "yes"}, {question_id: "<q2>", answer: "no"}]}`
- **THEN** both askers SHALL resume and both outcomes SHALL be `answered`

#### Scenario: Unknown question
- **WHEN** the parent replies to a closed or unknown `question_id`
- **THEN** that outcome SHALL be `not_pending`

### Requirement: The parent checks and cancels with `flow_control status` and `cancel`
`status` SHALL return the active parent-attached run's id, flow, per-node status and open questions with no side effect; node status SHALL come from the read-only run-state seam. `cancel` SHALL cancel that run, which SHALL end `aborted` with its questions closed. Every `flow_control` action SHALL act only on a parent-attached run and SHALL report that there is none when the active run is detached. `flow_control` itself is not the read-only seam.

#### Scenario: Status lists open questions
- **WHEN** a run has one open question and the parent calls `status`
- **THEN** the result SHALL list that question and the run's node statuses, and a later `wait` SHALL still return that question

#### Scenario: Cancel
- **WHEN** the parent calls `flow_control {action: "cancel"}`
- **THEN** the run SHALL end `aborted` and its open questions SHALL be closed

#### Scenario: Detached run is out of reach
- **WHEN** a host automation's detached run is active and the parent calls `flow_control {action: "cancel"}`
- **THEN** the tool SHALL report that no parent-attached run is active and the run SHALL keep going

### Requirement: Question lifecycle events are emitted and persisted
The engine SHALL emit `flow:question` when a question opens (runId, `question_id`, step, agent, item, kind, question, options, and the effective timeout: `timeoutS` including the `flows.askTimeoutS` default and `expiresAt` in epoch ms, both omitted when the question has no timeout) and `flow:answer` when it closes (`via`: `reply`, `timeout` or `cancel`, plus `answer`, `notes` and `decide` when present — on timeout `answer` is the question's default), persisted in order with the run's other flow events. A run's questions SHALL close before its `flow:complete`; orphan reconciliation SHALL close questions left open.

#### Scenario: Answered question
- **WHEN** a question opens and the parent replies
- **THEN** `flow:question` then `flow:answer` with `via: "reply"` SHALL be emitted with the same `question_id` and runId, and `flow:answer` SHALL carry the answer and notes

#### Scenario: Timed-out question
- **WHEN** a question times out
- **THEN** `flow:answer` with `via: "timeout"` SHALL be emitted, carrying the question's default as `answer` when it has one

#### Scenario: Effective timeout on the event
- **WHEN** a question without its own `timeout_s` opens and `flows.askTimeoutS` is 3600
- **THEN** `flow:question` SHALL carry `timeoutS: 3600` and an `expiresAt` about 3600 s after it opened

#### Scenario: Closed before completion
- **WHEN** a run ends with a question still open
- **THEN** its `flow:answer` with `via: "cancel"` SHALL be persisted before the run's `flow:complete`

#### Scenario: Persisted for resume
- **WHEN** a session whose run asked a question is resumed
- **THEN** the persisted flow events SHALL include that `flow:question` and its `flow:answer`

#### Scenario: Interrupted run
- **WHEN** a run is interrupted by session close with a question open and the session resumes
- **THEN** reconciliation SHALL persist a `flow:answer` with `via: "cancel"` for it before the run's terminal record

### Requirement: `flow_control status` is a read-only snapshot
`flow_control {action: "status"}` SHALL list the active attached run, its node statuses, its open questions and its notes not yet returned by `wait`. With no active run it SHALL report the last run's outcome when one is recorded. It SHALL NOT mark anything as seen by `wait`.

#### Scenario: Status shows notes
- **WHEN** a code node called `tell("halfway")` and the parent calls `status`
- **THEN** the result SHALL contain "halfway", and a following `wait` SHALL still return that note

#### Scenario: Status after the run ended
- **WHEN** the attached run ended with status `error` and the parent calls `status`
- **THEN** the result SHALL contain the run's status and summary

### Requirement: The parent reads the mailbox with `flow_control wait`
`flow_control {action: "wait"}` SHALL return at once with every open question no earlier `wait` returned, every `ctx.parent.tell` note no earlier `wait` returned, and the run outcome if not yet returned by `wait`; otherwise it SHALL block until such an item appears or `timeout_s` passes (default 300 s, max 600 s). It SHALL return the run's progress and SHALL stop waiting when its tool call is aborted.

#### Scenario: Wait returns on a question
- **WHEN** the parent waits and an agent opens a question
- **THEN** `wait` SHALL return that question

#### Scenario: Wait returns on a note
- **WHEN** the parent waits and a code node calls `tell("done 3/5")`
- **THEN** `wait` SHALL return that note

#### Scenario: Question opened before the wait
- **WHEN** a question opened while the parent was not waiting and the parent then calls `wait`
- **THEN** `wait` SHALL return that question at once

#### Scenario: Question already returned by wait
- **WHEN** a previous `wait` returned a still-open question and the parent waits again
- **THEN** `wait` SHALL keep blocking until a new question, a new note, the run end or the timeout

#### Scenario: Wait returns on run end
- **WHEN** the parent waits and the run completes
- **THEN** `wait` SHALL return the run's status and summary

#### Scenario: Nothing to wait for
- **WHEN** the parent waits with no active run and nothing unreported
- **THEN** `wait` SHALL return at once saying there is nothing to wait for

#### Scenario: Aborted wait
- **WHEN** the parent's `wait` tool call is aborted
- **THEN** `wait` SHALL return at once and the run SHALL keep going

### Requirement: People answer questions through `flow:reply`
The engine SHALL listen for the bus event `flow:reply` `{ question_id, answer?, notes?, decide?, requestId? }` and apply it exactly as `flow_control reply` does (same validation, same outcomes). It SHALL then emit `flow:reply-result` `{ question_id, outcome, reason?, options?, requestId? }` where `outcome` is `answered`, `invalid` or `not_pending`. The first reply to close a question SHALL win, whether from a person or the parent model. Nothing SHALL be sent into the parent session.

#### Scenario: Dashboard answers
- **WHEN** a question is open and `flow:reply` arrives with its `question_id` and a valid answer
- **THEN** the asker SHALL receive that answer, `flow:answer` with `via: "reply"` SHALL be emitted, and `flow:reply-result` SHALL report `answered`

#### Scenario: Invalid answer
- **WHEN** `flow:reply` carries an answer that is not one of the question's options
- **THEN** the question SHALL stay open and `flow:reply-result` SHALL report `invalid` with a reason and the options

#### Scenario: Already answered
- **WHEN** the model already replied and a person's `flow:reply` arrives for the same question
- **THEN** `flow:reply-result` SHALL report `not_pending` and the first answer SHALL stand

#### Scenario: Fork delegation
- **WHEN** `flow:reply` carries `decide: true` for a fork question offering delegation
- **THEN** the fork SHALL resolve through its decider

### Requirement: The engine never posts to the parent session on its own
The engine SHALL NOT send any message into the parent session automatically — not for an opened question, a `ctx.parent.tell` note or the run end. Questions, notes and the outcome SHALL stay stored until the parent reads them with `flow_control` or a person posts questions with `flow:ask-session`.

#### Scenario: Question opens
- **WHEN** an agent of an attached run opens a question and nobody triggers `flow:ask-session`
- **THEN** no message SHALL be sent to the parent session

#### Scenario: Run end and notes
- **WHEN** an attached run calls `ctx.parent.tell` and ends
- **THEN** no message SHALL be sent to the parent session

### Requirement: A person posts open questions to the session
The engine SHALL handle the bus event `flow:ask-session` `{ question_id?, requestId? }` and the command `/flows:ask-session [question_id]` the same way: post every open question, or only the named one, into the parent session as one visible `flow:ask` message each, rendered like `flow_control wait` output (id, step, agent, options, timeout, context, how to answer), delivered as `followUp` with `triggerTurn: true`. The event SHALL then emit `flow:ask-session-result` `{ posted, requestId? }` with the posted ids. The command SHALL notify the user when nothing was posted.

#### Scenario: Dashboard button
- **WHEN** two questions are open and `flow:ask-session` is emitted without `question_id`
- **THEN** two `flow:ask` messages SHALL be posted and `flow:ask-session-result` SHALL list both ids

#### Scenario: One question
- **WHEN** `flow:ask-session` names one of two open questions
- **THEN** only that question SHALL be posted

#### Scenario: Nothing open
- **WHEN** `flow:ask-session` names no open question
- **THEN** nothing SHALL be posted and `flow:ask-session-result` SHALL report `posted: []`

#### Scenario: Terminal command
- **WHEN** a person runs `/flows:ask-session` in the pi terminal while a question is open
- **THEN** the question SHALL be posted, a turn SHALL start if the session is idle, and the model SHALL be able to answer with `flow_control reply`
