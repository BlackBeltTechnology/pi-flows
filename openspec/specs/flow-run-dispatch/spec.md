# flow-run-dispatch Specification

## Purpose
TBD - created by archiving change report-flow-run-rejection-and-run-identity. Update Purpose after archive.

## Requirements

### Requirement: `flow:run` is the single programmatic entry point for starting a flow

Every host-driven producer that starts a flow (REST dispatch, domain-package tools, dashboard automations) SHALL funnel through the `flow:run` event. The engine SHALL handle `flow:run` through one code path with a single set of pre-start checks. There SHALL NOT be a duplicate guard that short-circuits before the shared pre-start checks. The engine's own `flow_run` tool SHALL call that same code path directly, and the code path SHALL report its outcome to the caller: the started run's `runId`, or the decline reason, byte-identical to the reason on the terminal rejection `flow:complete`, which SHALL still be emitted. Slash commands keep their own start path and notification behaviour.

#### Scenario: All producers share one dispatch path

- **WHEN** any host raises `flow:run` with a flow name
- **THEN** the engine SHALL evaluate the same pre-start checks (flow exists, no run active, gate satisfied, typed inputs valid) before starting
- **AND** no earlier guard SHALL cause a `flow:run` to return before those checks run

#### Scenario: flow_run uses the same path

- **WHEN** `flow_run` is called while a run is active
- **THEN** it SHALL return the same reason text the rejection `flow:complete` carries, and that `flow:complete` SHALL be emitted

### Requirement: A declined `flow:run` emits a terminal, renderable outcome

When `flow:run` does not start a flow, the engine SHALL emit a **terminal `flow:complete`** event — the same channel a real run finalizes on — so the outcome is observable by a consumer that never saw a `flow_started`, and so a host automation runner that finalizes on the forwarded `flow_complete` finalizes the dispatch in seconds rather than wedging until a stale-run reaper fires.

The emitted payload SHALL carry, at stable top-level paths:
- `status: "rejected"` — a machine-readable outcome distinct from a run `"error"` (a run that started and failed);
- `reason: string` — the human-readable cause, **byte-identical** to the string the slash-command registration path emits via `flow:notify` for the same condition (unknown flow / already-running with the active flow name / the gate message);
- `flowName` — the dispatched name;
- `lastResult.result.summary` — the same `reason` string, so an automation runner's result summariser renders it unchanged.

The payload SHALL omit `results` (so the post-flow summary is not generated for a run that never started) and SHALL carry no run identity (no run existed). The message strings SHALL be produced by a single shared source used by both the command path and the dispatch path, so parity holds by construction.

#### Scenario: Unknown flow name

- **WHEN** `flow:run` names a flow that does not exist
- **THEN** the engine SHALL emit `flow:complete` with `status: "rejected"`, `reason` equal to the command path's "no longer exists" message, and `flowName` set to the dispatched name
- **AND** no flow SHALL start

#### Scenario: A flow is already running

- **WHEN** `flow:run` arrives while a flow is active
- **THEN** the engine SHALL emit `flow:complete` with `status: "rejected"` and `reason` equal to the command path's "already running (X)" message naming the active flow
- **AND** the in-flight run SHALL be unaffected and the new one SHALL NOT start

#### Scenario: Blocked by a registered gate

- **WHEN** `flow:run` targets a flow whose registered gate is not satisfied
- **THEN** the engine SHALL emit `flow:complete` with `status: "rejected"` and `reason` equal to the gate message
- **AND** no flow SHALL start

#### Scenario: Renderable without a prior flow_started

- **WHEN** a consumer that never observed `flow_started` receives the terminal rejection
- **THEN** it SHALL be able to render the outcome from `status === "rejected"` and `reason` alone

### Requirement: Concurrent dispatch cannot start two runs in one process

The check that a flow is already running and the marking of a run as active SHALL be atomic with respect to `flow:run` dispatch: the engine SHALL mark a run active before any `await` that precedes the assignment of the active-run record, so that a second `flow:run` arriving before the first `start()` resolves observes the run as active and is declined. Two `flow:run` events SHALL NOT produce two concurrent runs in one process. The now-reachable "already running" throw from the start routine SHALL be handled and surfaced as the same terminal rejection, never as an unhandled promise rejection.

#### Scenario: Two dispatches in the race window

- **WHEN** two `flow:run` events are dispatched back-to-back before the first `start()` resolves
- **THEN** exactly one run SHALL start
- **AND** the second SHALL be declined (its `start()` throwing "already running")
- **AND** no unhandled promise rejection SHALL be raised

### Requirement: The start path is behaviourally unchanged and still declines

A `flow:run` that starts a flow SHALL behave as before — the run identity carried on the flow's own lifecycle events is the only addition. The already-running case SHALL still **decline**; this requirement does not introduce queueing or deferred execution.

#### Scenario: Already-running still declines, does not queue

- **WHEN** `flow:run` arrives while a flow is active
- **THEN** the new dispatch SHALL be declined (a terminal rejection), not queued or deferred for later execution

### Requirement: Typed inputs are checked before a dispatched run starts
The shared dispatch path SHALL validate provided inputs against the flow's input schema before starting; a missing required input or a type mismatch SHALL decline the dispatch with the diagnostic as its reason, and no `flow:flow-started` SHALL be emitted.

#### Scenario: Missing required input via flow:run
- **WHEN** `flow:run` is raised for a flow with a required input that is not provided
- **THEN** a terminal rejection `flow:complete` SHALL carry the input diagnostic and no run SHALL start

### Requirement: `flow:run` accepts parent attachment
`flow:run` SHALL accept an optional `notifyParent` boolean. `notifyParent: true` SHALL make the run parent-attached; without it the run SHALL be detached. The field SHALL pass through the same single dispatch path and pre-start checks.

#### Scenario: Attached dispatch
- **WHEN** `flow:run` is raised with `notifyParent: true` and the run starts
- **THEN** the run SHALL be parent-attached

#### Scenario: Default is detached
- **WHEN** `flow:run` is raised without `notifyParent`
- **THEN** the run SHALL be detached
