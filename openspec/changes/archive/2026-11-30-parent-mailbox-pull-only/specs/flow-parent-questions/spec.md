## REMOVED Requirements

### Requirement: Code nodes send one-way messages to the parent
**Reason**: It delivered notes in a pushed, batched `flow:mail`; replaced by "Code nodes leave one-way notes for the parent".
**Migration**: `ctx.parent.tell` keeps its signature; the parent reads notes with `flow_control wait` or `status`.

## ADDED Requirements

### Requirement: Code nodes leave one-way notes for the parent
A code handler SHALL have `ctx.parent.tell(text)`, which opens no question and returns at once. In a parent-attached run, the text SHALL be stored in the mailbox, tagged with the run and step, and returned by the parent's next `flow_control wait` (and listed by `flow_control status`); the call SHALL return `true`. Nothing SHALL be sent into the parent session. Otherwise it SHALL store nothing and return `false`.

#### Scenario: Notes read in order
- **WHEN** a code node calls `tell` three times and the parent then calls `flow_control wait`
- **THEN** `wait` SHALL return the three texts in order, and no message SHALL have been sent to the parent session

#### Scenario: Detached
- **WHEN** a code node of a detached run calls `tell`
- **THEN** it SHALL return `false` and nothing SHALL be stored
