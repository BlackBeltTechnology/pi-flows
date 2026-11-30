## REMOVED Requirements

### Requirement: Only questions are posted to the parent session
**Reason**: The parent session must never be prompted automatically; posting is a person's decision.
**Migration**: Emit `flow:ask-session` (dashboard) or run `/flows:ask-session` (TUI) to post open questions; the model still answers with `flow_control reply`.

## ADDED Requirements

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
