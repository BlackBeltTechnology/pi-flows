## REMOVED Requirements

### Requirement: The engine never messages the parent session
**Reason**: A question nobody reads closes on timeout — in the pi terminal TUI as much as in the dashboard. Questions are posted to the parent again; notes and the run end still are not.
**Migration**: None; the parent answers posted questions with `flow_control reply` as before.

## ADDED Requirements

### Requirement: Only questions are posted to the parent session
When a question opens in a parent-attached run and no `flow_control wait` is blocked, the engine SHALL post exactly one visible `flow:ask` message into the parent session containing the question, its `question_id`, step, agent, options, timeout, context block and how to answer (`flow_control reply`), delivered as `followUp` with `triggerTurn: true`: it SHALL start a turn when the parent is idle and SHALL NOT interrupt a turn in progress. The same SHALL hold in the terminal TUI, print mode and the dashboard. Questions SHALL NOT be batched. `ctx.parent.tell` notes and the run end SHALL NOT be posted; the parent reads them with `flow_control status` / `wait`.

#### Scenario: Idle TUI session gets the question
- **WHEN** a person starts a flow with a slash command in the pi terminal and an agent asks a question
- **THEN** one `flow:ask` message SHALL appear in the session, a turn SHALL start, and the model SHALL be able to answer with `flow_control reply`

#### Scenario: Two parallel questions
- **WHEN** two agents open questions at the same time
- **THEN** two `flow:ask` messages SHALL be posted, one per question

#### Scenario: A blocked wait takes it
- **WHEN** the parent is blocked in `flow_control wait` and a question opens
- **THEN** `wait` SHALL return the question and no `flow:ask` message SHALL be posted for it

#### Scenario: Run end and notes are silent
- **WHEN** an attached run calls `ctx.parent.tell` and ends without asking anything
- **THEN** nothing SHALL be posted to the parent session

#### Scenario: Nobody answers
- **WHEN** a posted question is not answered before its timeout
- **THEN** it SHALL close with `via: "timeout"` and the asker SHALL continue on its fallback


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

## MODIFIED Requirements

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
