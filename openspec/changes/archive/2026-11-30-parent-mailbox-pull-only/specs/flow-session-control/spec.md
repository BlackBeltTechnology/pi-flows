## REMOVED Requirements

### Requirement: Unseen questions and the run end are pushed to the parent
**Reason**: Pushing a `followUp` + `triggerTurn` message wakes an idle or stopped parent session and spends a model turn on every attached run.
**Migration**: The parent reads questions, notes and the run outcome with `flow_control status` or `flow_control wait`.

### Requirement: The parent waits with `flow_control wait`
**Reason**: Its scenarios assumed the push ("Pushed but unseen question"); replaced by "The parent reads the mailbox with `flow_control wait`", which also returns notes.
**Migration**: None for callers; `wait` keeps its arguments and returns notes in addition.

## ADDED Requirements

### Requirement: The engine never messages the parent session
For any run, attached or detached, the engine SHALL NOT send a message into the parent session for an opened question, a `ctx.parent.tell` note or the run end. Questions, notes and the outcome SHALL stay stored until the parent reads them through `flow_control`.

#### Scenario: Parent idle when a question opens
- **WHEN** the parent is idle and an agent of an attached run opens a question
- **THEN** no message SHALL be sent to the parent session and no turn SHALL start, and the question SHALL be listed by `flow_control status`

#### Scenario: Run end
- **WHEN** an attached run ends without asking anything
- **THEN** no message SHALL be sent to the parent session, and the next `flow_control wait` SHALL return the outcome

#### Scenario: Nobody queries
- **WHEN** an attached run's question is never read and its timeout passes
- **THEN** it SHALL close with `via: "timeout"` and the asker SHALL continue on its fallback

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
