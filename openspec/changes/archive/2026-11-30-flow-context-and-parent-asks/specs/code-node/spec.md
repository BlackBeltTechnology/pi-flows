# Spec Delta

## MODIFIED Requirements

### Requirement: Code node execution context
The handler's second argument SHALL be a `CodeNodeContext` object containing `signal` (AbortSignal), `cwd` (the project root that contains `.pi`), `logger` (a function streaming a message to the step's card), `setSummary` (a function setting the step summary), `flowName`, `stepId`, `task` (the flow's overall task text), `context` (run-context `get` / `set`, see the `run-context` capability) and `parent` (`ask` / `tell`, see the `flow-parent-questions` capability). `parent` SHALL work the same for `code` and `code-decision` steps: the handler asks exactly when it calls `parent.ask`, and no flow `ask` default applies to it. `CodeNodeContext` and the `parent.ask` result type SHALL be exported from the package entrypoint.

#### Scenario: Context carries identity, cwd, and helpers
- **WHEN** a handler runs
- **THEN** `ctx.cwd` equals the project root, `ctx.stepId` equals the node id, `ctx.flowName` equals the running flow, and `ctx.logger`/`ctx.setSummary` are callable

#### Scenario: Logger output reaches the step card
- **WHEN** a handler calls `ctx.logger("checking record")`
- **THEN** that text is emitted on the same streaming channel used for agent assistant text, tagged to the node's step

#### Scenario: Context and parent are always present
- **WHEN** a handler runs in a detached run
- **THEN** `ctx.context.get` and `ctx.parent.ask` SHALL be callable, and `ctx.parent.ask` SHALL resolve `{ via: "no-parent" }`

#### Scenario: Code-decision handler asks
- **WHEN** a `code-decision` handler calls `ctx.parent.ask` in a parent-attached run
- **THEN** a question SHALL open

#### Scenario: Flow default does not silence code
- **WHEN** a flow declares `ask: false` and a code handler calls `ctx.parent.ask` in a parent-attached run
- **THEN** a question SHALL open

## ADDED Requirements

### Requirement: Code handler scaffolds show the context and parent API
The generated `<id>.ts.default` template of a code node SHALL type `ctx.context.get` / `set` with the flow's declared context keys and their types. It SHALL include a commented example of `await ctx.parent.ask(...)` that handles every `via` result.

#### Scenario: Typed context keys in the scaffold
- **WHEN** a flow declares `context: [{ name: risk, type: number }]` and a code node lists `writes_context: [risk]`
- **THEN** the node's generated template SHALL type `ctx.context.set("risk", …)` as taking a number
