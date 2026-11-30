# Spec Delta

## ADDED Requirements

### Requirement: The authoring skill requires a faux test for every flow
The shipped `manage-flows` skill (`skills/manage-flows/SKILL.md`) SHALL instruct that every flow created or changed with it gets a test written with `@blackbelt-technology/pi-flows/testing`, in the same task. The test SHALL be placed next to the flow as `flow.test.ts`, SHALL run with no network, and SHALL cover each branch of every fork and decision, the parent's answers where the flow can ask, and the run-context values the flow writes.

#### Scenario: New flow comes with a test
- **WHEN** an agent follows the skill to create a flow with a fork
- **THEN** the skill SHALL direct it to write `flow.test.ts` next to `flow.yaml`, using `runFauxFlow` with a scripted `parent` that covers each fork option

#### Scenario: Changed flow updates its test
- **WHEN** an agent follows the skill to add a branch to an existing flow
- **THEN** the skill SHALL direct it to extend the flow's test to cover that branch

### Requirement: The authoring skill teaches run context and parent asks
The `manage-flows` skill SHALL teach, with worked examples: declaring `context:` keys and `writes_context`; writing context from `finish` and from `ctx.context.set`; reading `${{context.KEY}}`; the `ask` switch on agent, agent-decision and fork steps; `ask_context:` on forks; `ctx.parent.ask` and `ctx.parent.tell` in code handlers, handling every `via` result; the fork fallback order; and `parent: required`.

#### Scenario: Code ask example
- **WHEN** a reader looks up how a code node asks the parent
- **THEN** the skill SHALL show a handler that awaits `ctx.parent.ask` with `context`, `timeoutS` and `default`, and handles `reply`, `timeout`, `cancel` and `no-parent`

#### Scenario: Ask switch example
- **WHEN** a reader looks up how to stop an agent from asking the parent
- **THEN** the skill SHALL show `ask: false` on the step and explain that the agent then has no `ask_parent` tool
