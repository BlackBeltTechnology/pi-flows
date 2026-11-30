# run-context Specification

## Purpose
Gives a flow run one declared, run-scoped set of named values that any node can write and any later node reads as a default, and that travels with every question the run asks its parent.

## Requirements

### Requirement: A flow declares its context keys
A flow MAY declare a top-level `context:` list of keys, each with `name` (a valid JavaScript identifier), optional `type` (`string`, `number`, `boolean`, `object`, `array`; default `string`), optional `description` and optional `default`. Flow validation SHALL reject a duplicate name, an unknown type, a `default` that does not match the type, and a declared name equal to the reserved key `changes`.

#### Scenario: Valid declaration
- **WHEN** a flow declares `context: [{ name: ticket }, { name: risk, type: number, default: 0 }]`
- **THEN** the flow SHALL load and both keys SHALL be readable by its steps

#### Scenario: Reserved name
- **WHEN** a flow declares a context key named `changes`
- **THEN** validation SHALL report an error naming `changes` as reserved

#### Scenario: Default of the wrong type
- **WHEN** a key declares `type: number` and `default: "high"`
- **THEN** validation SHALL report an error naming the key

### Requirement: Steps declare the keys they write
A step SHALL write a context key only when it lists that key in its `writes_context:` field. Validation SHALL reject a `writes_context` entry that is not declared in the flow's `context:`, and `writes_context` on a fork, on a decider, or on a fan-out target.

#### Scenario: Undeclared key
- **WHEN** a step lists `writes_context: [tickt]` and the flow declares only `ticket`
- **THEN** validation SHALL report an error naming `tickt` and the step

#### Scenario: Fan-out target
- **WHEN** a fan-out target step lists `writes_context`
- **THEN** validation SHALL report an error, because per-item writes have no single value

### Requirement: Agent nodes write context through `finish`
An agent step with `writes_context` SHALL get an optional `context` object parameter on its `finish` tool, whose properties are exactly the listed keys typed as declared. Values SHALL be validated against the declared type. An invalid value SHALL be a failed `finish` call that the agent can retry, and SHALL NOT be stored.

#### Scenario: Agent writes a key
- **WHEN** an agent step with `writes_context: [ticket]` calls `finish({ summary: "...", context: { ticket: "ABC-1" } })`
- **THEN** the run context SHALL hold `ticket = "ABC-1"` once the step completes

#### Scenario: Agent omits a key
- **WHEN** the same agent calls `finish` without `context`
- **THEN** `ticket` SHALL keep its previous value

#### Scenario: Wrong type
- **WHEN** an agent writes `risk: "high"` to a key declared `type: number`
- **THEN** the `finish` call SHALL fail with an error naming `risk`, and the context SHALL be unchanged

### Requirement: Code nodes read and write context
A code handler SHALL receive `ctx.context` with `get(key)`, which returns the current value of any declared key or of `changes`, and `set(key, value)`, which is allowed only for keys in the node's `writes_context`. A `set` of a key that is not allowed, or of a value that does not match the declared type, SHALL throw and be a soft failure of the node.

#### Scenario: Code writes a key
- **WHEN** a code node with `writes_context: [risk]` calls `ctx.context.set("risk", 3)` and returns
- **THEN** later steps SHALL read `risk = 3`

#### Scenario: Code writes a key it did not declare
- **WHEN** the same node calls `ctx.context.set("ticket", "x")`
- **THEN** the call SHALL throw and the node SHALL soft-fail, routing to `on_error` when set

### Requirement: Writes become visible when the writing step completes
A step's context writes SHALL be applied to the run context when that step completes with status `complete`, in step completion order, so that a later write of a key replaces an earlier one. A step that ends `error`, `blocked` or `skipped` SHALL write nothing. Each applied write SHALL emit a `flow:context` event carrying the run id, step id, key and value.

#### Scenario: Later write wins
- **WHEN** step A writes `ticket = "A-1"` and a later step B writes `ticket = "B-2"`
- **THEN** steps dispatched after B completes SHALL read `"B-2"`

#### Scenario: Failed step
- **WHEN** a step calls `finish` with a context value and then ends with status `error`
- **THEN** the run context SHALL be unchanged

### Requirement: Later nodes read context as a default
A template SHALL reference a key as `${{context.KEY}}`. At dispatch it SHALL expand to the key's current value, else its declared `default`, else `""`. Validation SHALL reject a reference to a key the flow does not declare, other than `changes`. A whole-value code-node input that is exactly one `${{context.KEY}}` SHALL be delivered in its declared type.

#### Scenario: Value written upstream
- **WHEN** a step's task contains `${{context.ticket}}` and an earlier step wrote `"ABC-1"`
- **THEN** the task SHALL contain `ABC-1`

#### Scenario: Nothing written yet
- **WHEN** `risk` declares `default: 0` and no step has written it
- **THEN** `${{context.risk}}` SHALL expand to `0`

#### Scenario: Unknown key
- **WHEN** a template references `${{context.tickt}}`
- **THEN** validation SHALL report an error naming the key and the step

### Requirement: The engine records file changes as built-in context
The engine SHALL maintain a read-only context key `changes`: a list of `{ step, item?, path, patch }` entries, one per file change made by an agent through the `edit` or `write` tool, where `patch` is a unified patch of that change. Entries SHALL be appended when the step completes with status `complete`. Changes made by other means (for example shell commands) SHALL NOT be recorded. No node SHALL write `changes`.

#### Scenario: Edit recorded
- **WHEN** an agent step edits `src/a.ts` and completes
- **THEN** `changes` SHALL contain an entry with that step, `path: "src/a.ts"` and the unified patch of the edit

#### Scenario: New file written
- **WHEN** an agent writes a file that did not exist
- **THEN** its entry's patch SHALL show the whole file as added

#### Scenario: Shell change
- **WHEN** an agent changes a file only through a shell command
- **THEN** `changes` SHALL contain no entry for that file

### Requirement: Context values are size-capped
A single stored context value, and a single `changes` patch, SHALL be capped at a configurable size (setting `flows.contextValueMaxBytes`, default 65536). A larger value SHALL be stored truncated, with a marker stating the original size.

#### Scenario: Oversized patch
- **WHEN** an edit produces a 200 KB patch with the default cap
- **THEN** its `changes` entry SHALL hold the first 64 KB of the patch followed by a truncation marker that gives the original size
