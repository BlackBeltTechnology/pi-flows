# Spec Delta

## ADDED Requirements

### Requirement: Faux runs can attach a scripted parent
`runFaux` and `runFauxFlow` SHALL accept a `parent` responder. With it, the run SHALL be parent-attached; without it, the run SHALL be detached. The responder SHALL be called once per opened question with that question (id, kind, step, item, text, options, context block) and SHALL return a reply (`{ answer, notes? }`), a delegation (`{ decide: true, notes? }`), `"timeout"` or `"cancel"`. It MAY be async.

#### Scenario: Parent answers a fork
- **WHEN** a test runs a flow with a fork and `parent: (q) => q.stepId === "ship?" ? { answer: "skip" } : undefined`
- **THEN** the fork SHALL take the `skip` branch

#### Scenario: Parent delegates to the decider
- **WHEN** the responder returns `{ decide: true, notes: "prefer safe" }` for a fork with a decider
- **THEN** the fork SHALL be resolved by its decider chain with those notes

#### Scenario: Forced timeout
- **WHEN** the responder returns `"timeout"` for a fork declaring `ask_default: "skip"`
- **THEN** the question SHALL close as timed out and the flow SHALL take `skip`, without waiting for real time to pass

#### Scenario: No parent given
- **WHEN** a test runs a flow without `parent`
- **THEN** the run SHALL be detached, and forks SHALL resolve through their fallback

### Requirement: Faux agents can script `ask_parent` calls
The harness SHALL export `scriptAskParent(args)`, a faux response step that calls `ask_parent` with the given arguments. The answer that the scripted parent returns SHALL be visible to the next scripted turn of that agent, so a test can branch on it.

#### Scenario: Agent asks, then finishes with the answer
- **WHEN** an agent's turns are `scriptAskParent({ question: "Use v2?" })`, then a factory that calls `finish` with the last tool result, and the parent answers `"yes"`
- **THEN** the agent's result SHALL carry `"yes"`

#### Scenario: Switch off
- **WHEN** the agent step declares `ask: false` and its first turn is `scriptAskParent(...)`
- **THEN** the call SHALL fail as an unknown tool and the parent responder SHALL NOT be called

### Requirement: Faux runs report questions, messages and run context
The value returned by `runFaux` and `runFauxFlow` SHALL include, besides the `FlowResult` fields: `questions` (every opened question, with its context block and how it closed), `tells` (every `ctx.parent.tell` text with its step), and `context` (the final run context, including `changes`).

#### Scenario: Assert the question's context
- **WHEN** a flow writes `ticket = "ABC-1"` and then a fork asks
- **THEN** the run's `questions` entry for that fork SHALL contain `ticket = "ABC-1"` in its context block

#### Scenario: Assert recorded changes
- **WHEN** a faux agent edits a file in the test's temp `cwd` through the real `edit` tool
- **THEN** `context.changes` SHALL contain an entry for that file with its patch

#### Scenario: Assert tells
- **WHEN** a code handler calls `ctx.parent.tell("3 migrations")` in an attached faux run
- **THEN** `tells` SHALL contain `"3 migrations"` with the handler's step id

## MODIFIED Requirements

### Requirement: Faux harness is a published, consumable module

The faux-model harness SHALL be shipped as `extensions/flow-engine/testing.ts` and SHALL be importable by an installed consumer through the `@blackbelt-technology/pi-flows/testing` subpath export. The in-repo test suites SHALL consume the same module (directly or via a thin `__tests__/faux-harness.ts` re-export) so that the published surface and the surface the suites exercise are identical.

The published surface SHALL expose, at minimum: `runFauxFlow`, `spawnFaux`, `runFaux`, `scriptFinish`, `scriptToolThenFinish`, `scriptAskParent`, `scriptError`, `scriptSlowText`, `makeAgent`, `lastUserText`, and `parseFlowYamlString`, plus the supporting types (`FinishArgs`, `FauxResponseStep`, `FauxParent`, `FauxQuestion`, `FauxRunResult`, `AgentConfig`, `FlowConfig`, `FlowResult`, `AgentResult`). It SHALL NOT expose an autonomous-mode option.

The published surface SHALL NOT export the engine entrypoints `runFlow` or `spawnAgent` directly; the faux runners SHALL wrap them internally, so the committed public API is the scripted-faux-testing semantics rather than the engine's internal signatures.

#### Scenario: Downstream import surfaces the runner and verbs

- **WHEN** a downstream package imports `{ runFauxFlow, scriptFinish, parseFlowYamlString }` from `@blackbelt-technology/pi-flows/testing`
- **THEN** all three SHALL be defined functions, and `runFauxFlow` SHALL drive the real `runFlow` DAG executor against a scripted faux provider exactly as the in-repo suites do.

#### Scenario: In-repo suites use the shipped module

- **WHEN** the existing `__tests__/faux-*.test.ts` suites run
- **THEN** they SHALL resolve the harness from the shipped `extensions/flow-engine/testing.ts` (directly or via a re-export shim) and SHALL pass unchanged.

#### Scenario: Parent testing helpers are exported

- **WHEN** a downstream package imports `{ scriptAskParent }` and the `FauxParent` type from `@blackbelt-technology/pi-flows/testing`
- **THEN** `scriptAskParent` SHALL be a defined function and `runFauxFlow` SHALL accept a `parent` responder of that type
