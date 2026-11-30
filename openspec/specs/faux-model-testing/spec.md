# faux-model-testing Specification

## Purpose
TBD - created by syncing change add-faux-model-flow-tests. Update Purpose after archive.

## Requirements

### Requirement: Faux test harness

The test suite SHALL provide a reusable harness (`__tests__/faux-harness.ts`) that constructs a `pi-ai` faux provider, a `modelRegistry` stub backed by the faux models, and a `spawnAgent` invocation wired to that registry — without any network access or real credentials.

#### Scenario: Harness builds a runnable faux registry

- **WHEN** a test calls the harness to build a faux registry
- **THEN** the returned registry exposes `find` and `getAll` resolving to the faux model(s) and an `authStorage` whose resolver returns an empty auth object

#### Scenario: Harness drives the real spawnAgent loop

- **WHEN** a test invokes the harness spawn helper with an agent config and a scripted finish response
- **THEN** `spawnAgent` runs the real `createAgentSession` loop using the faux model resolved via `resolvedModelId`, and returns an `AgentResult`

### Requirement: Scripted-response model

The harness SHALL let a test queue deterministic provider responses — fixed assistant messages (text, thinking, or tool-call blocks) and turn-dependent factory functions — that the faux provider returns one per stream call.

#### Scenario: Fixed finish response

- **WHEN** a test queues a schema-valid `finish` tool call as the only response
- **THEN** the agent loop dispatches it, the finish latch captures it, and the result reports success with the finish output

#### Scenario: Turn-dependent factory response

- **WHEN** a test queues a factory that branches on call count or model id
- **THEN** each stream call receives the response the factory produces for that turn

### Requirement: Agent-loop capability coverage

The faux suites SHALL exercise, through the real session loop, the agent-loop behaviors not covered by existing seam tests.

#### Scenario: Finish happy path

- **WHEN** the agent's only response is a schema-valid `finish`
- **THEN** the result status is success and the finish summary/files/artifacts are wired into the `AgentResult`

#### Scenario: Finish retry and first-correct-wins latch

- **WHEN** the agent first returns a malformed/error finish and then a valid finish
- **THEN** the stop-gate retry runs within the `MAX_FINISH_RETRIES` bound and the first correct finish is latched as the result

#### Scenario: Authorized tool dispatch through guard

- **WHEN** the agent calls a tool present in `agent.tools` and then finishes
- **THEN** the guard permits the tool call, it is recorded in `toolCalls`, and the run completes

#### Scenario: Unauthorized tool blocked by guard

- **WHEN** the agent calls a tool not present in `agent.tools`
- **THEN** the guard blocks the call and the agent does not execute the unauthorized tool

#### Scenario: Abort mid-stream

- **WHEN** a response streams slowly and the spawn `AbortSignal` is aborted before completion
- **THEN** the run resolves with an aborted outcome rather than a successful finish

#### Scenario: Soft failure on agent-reported error finish

- **WHEN** the agent calls `finish` with `status: "error"`
- **THEN** the run resolves to a `node-failure-model` **soft** outcome (`source: "agent_finish_error"`)

#### Scenario: Hard failure on exhausted provider error

- **WHEN** every agent turn carries `stopReason: "error"` and the stop-gate retries are exhausted with no finish
- **THEN** the run resolves to a `node-failure-model` **hard** outcome (`source: "api_error"`)

### Requirement: Multi-agent discriminator and flow coverage

The `runFlow` faux smoke tests SHALL distinguish concurrent agents via a scripted-response selector (faux model id or the dispatched task text), not by hard-coding queue order, and SHALL exercise at least multi-step output wiring and parallel fan-in scheduling.

#### Scenario: Per-agent response selection

- **WHEN** a flow runs multiple agents
- **THEN** the faux provider returns each agent's scripted response selected by a stable discriminator (model id or task content), not by fragile queue ordering

#### Scenario: Multi-step output wiring

- **WHEN** a two-step flow wires `${{result.<step>.<out>}}` from a finished upstream step (declared agent output) into a downstream step blocked by it
- **THEN** the downstream agent receives the resolved upstream output value

#### Scenario: Parallel fan-in scheduling

- **WHEN** two independent steps run concurrently and a third step is `blockedBy` both
- **THEN** all three steps complete and the fan-in step runs only after both upstream steps finish

### Requirement: Full-integration flow coverage

The harness SHALL provide a `runFauxFlow` helper that materializes `code` / `code-decision` handlers to temp files (wiring each step's `target:`), answers `fork` prompts, and surfaces step lifecycle callbacks — so a single large DAG can exercise agents, code nodes, decisions, and loops against one scripted faux model. At least one integration test SHALL drive a large flow combining parallel fan-in, input wiring, code-node typed outputs, code-decision routing, and an agent-decision loop.

Loop assertions SHALL use robust invariants (re-entry occurred, termination within `max_iterations`, exit branch reached) rather than exact iteration counts, because the `${{loop.<id>.iteration}}` counter timing is an engine-internal detail.

#### Scenario: Kitchen-sink pass path

- **WHEN** a large flow runs intake → parallel research fan-in → a `code` merge node → a `code-decision` gate routing `pass` → `build` → an `agent-decision` verify loop → `finalize`
- **THEN** fan-in inputs resolve, the code node's typed outputs wire downstream, the pass branch runs while the fail sibling is `skipped`, the loop re-enters the build step and terminates within `max_iterations`, and the forward exit branch completes

#### Scenario: Code-decision fail-branch exclusivity

- **WHEN** a `code-decision` handler returns a sub-threshold `branch`
- **THEN** the flow routes to that branch's target and the untaken sibling branch receives a `skipped` result

#### Scenario: Code handler materialization

- **WHEN** a flow step of type `code` or `code-decision` is given handler source via `runFauxFlow`'s `codeHandlers`
- **THEN** the source is written to a temp file, wired into the step's `target:`, executed by the real code-node executor, and its returned outputs become the step's typed results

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

### Requirement: Nested-pi-ai registration works across install layouts

The harness SHALL register the faux api into the exact `@earendil-works/pi-ai` module instance that `@earendil-works/pi-coding-agent` resolves streams through, when pi-flows is consumed as an **installed dependency** — not only in the dev-clone layout. Resolution SHALL anchor to pi-coding-agent's real install location (e.g. via `createRequire(...).resolve("@earendil-works/pi-coding-agent/package.json")`) and follow the dependency edge, rather than relying solely on an upward directory walk.

Resolution SHALL succeed under npm (deduped/hoisted), npm (version-pinned nested), and pnpm (symlink) layouts. When no `pi-ai/compat.js` instance can be located, the harness SHALL throw a clear error that names the resolution problem, rather than allowing the downstream "No API provider registered" failure to surface from deep inside a faux run.

#### Scenario: Hoisted layout registers into the shared instance

- **WHEN** pi-flows and pi-coding-agent are installed such that a single deduped `@earendil-works/pi-ai` copy is shared
- **THEN** the harness SHALL register the faux api into that shared instance and a faux run SHALL complete without "No API provider registered".

#### Scenario: Nested layout registers into pi-coding-agent's copy

- **WHEN** pi-coding-agent carries its own nested `@earendil-works/pi-ai` (version-pinned, not deduped)
- **THEN** the harness SHALL register into that nested `compat.js` — the same instance `createAgentSession` uses — and a faux run SHALL complete.

#### Scenario: Resolution failure is actionable

- **WHEN** no `pi-ai/compat.js` belonging to pi-coding-agent can be resolved
- **THEN** the harness SHALL throw an error that names the nested-pi-ai resolution problem before any faux stream is attempted.

### Requirement: Anthropic-messages agents use unprefixed tool names

The faux suites SHALL verify that an agent whose model has `api: "anthropic-messages"` registers, activates and reports its tools under plain pi names, with no `mcp__flows__` prefix.

#### Scenario: Anthropic-messages agent finishes with plain finish

- **WHEN** a faux model is configured with `api: "anthropic-messages"` and the agent calls `finish`
- **THEN** the finish is captured correctly and `spawnFaux` reports `finishToolName` as `finish`

#### Scenario: Prefixed finish is not recognised

- **WHEN** a faux model is configured with `api: "anthropic-messages"` and the script calls `mcp__flows__finish`
- **THEN** the agent SHALL NOT complete via that call (no tool with that name is registered)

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
