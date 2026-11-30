# Proposal

## Why

Two gaps in the parent mailbox (v0.11.0) turn out to be one gap. First, when a node asks the parent, the parent sees only the bare question, with nothing about what earlier nodes found, so it answers blind. Second, nodes have no way to hand data on to later nodes as defaults: every value has to be wired explicitly as `${{result.STEP.field}}`. Both need the same thing, a **run context**: declared metadata that any node writes, that later nodes read, and that travels with every question.

Parent access is also decided in the wrong place. Who starts the run decides whether it is attached, and then every worker and fork may ask. The author cannot say "this node never blocks" or "this fork just decides". Code nodes cannot ask at all. The global AUTO toggle (`alt+a`) has been dead in attached runs since v0.11.0, and in detached runs it only chooses between the decider and a silent first option.

## What Changes

- **Run context.** A flow declares named context keys (`context:` schema in `flow.yaml`). Agent nodes, code nodes and deciders write them. Later nodes read them as `${{context.KEY}}` (templates) or `ctx.context` (code). A written value is the default for later nodes, and a later write overrides it. References are validated at authoring time like typed outputs. Fan-out and parallel writes follow one merge rule.
- **Built-in change metadata.** The engine records, per node, which files it changed and the unified patch. The source is the `edit` / `write` tool results (`EditToolDetails.patch` from pi), and later nodes and questions can read it. No node has to compute a diff itself.
- **Questions carry context.** Every ask (`ask_parent`, extension prompts, fork, code) carries a size-capped context block: the declared run context, the summaries of upstream steps, and the asker's own optional `context` payload. The parent reads it next to the question in `flow:mail`.
- **Per-node parent access.** `agent`, `agent-decision` and `fork` steps get an ask switch, `ask: true | false`; a flow-level `ask:` sets the default. For agents the switch adds or removes the `ask_parent` tool, so an agent that should not keep asking simply has no tool to ask with. The agent's system prompt states whether it can ask, and when. A fork with `ask: false` resolves through its fallback. Code nodes have no switch: a code node asks exactly when its handler calls the ask API. Forks fall back in a fixed order when no answer can come: `ask_default`, then the decider, then `on_error` / failure. Questions get a default timeout, so an unanswered question can no longer park a run forever. A flow may declare `parent: required` to refuse to start detached.
- **Code nodes ask the parent.** `CodeNodeContext` gains `parent.ask(spec)`, an awaitable call with a timeout that never rejects and resolves to `{ via: "reply" | "timeout" | "cancel" | "no-parent" }`. It also gains `parent.tell(text)`, a one-way message delivered in the batched `flow:mail`.
- **BREAKING: AUTO removed completely, with no deprecation period.** The per-node `ask:` policy and its fallback replace it. Removed: the `alt+a` toggle and its footer badge, the `flow:toggle-autonomous` / `flow:autonomous-mode-changed` events, `extensions/autonomous-mode.ts` with `providers.json#autonomousMode`, and `isAutonomous` on `FlowManagerConfig` / `FlowRunOptions` / the testing harness. Detached behaviour comes from each node's fallback. The silent first-option fallback goes away.
- **Faux testing of parent asks.** `runFaux` / `runFauxFlow` accept a scripted `parent` responder (reply, delegate, timeout, cancel). `scriptAskParent` lets a faux agent call `ask_parent`. Runs report the questions with their context blocks, the `tell` messages, and the final run context including `changes`. Without `parent`, a faux run is detached.
- **manage-flows skill.** New sections cover declaring and writing run context, and asking the parent with context from agent, fork and code nodes, with worked examples. The skill also requires a faux test (`flow.test.ts` next to `flow.yaml`, using `@blackbelt-technology/pi-flows/testing`) for every flow it creates or changes, covering each branch and each parent answer.

## Capabilities

### New Capabilities
- `run-context`: the declared, run-scoped metadata that nodes write and read. Covers the schema, write paths (agent `finish`, code `ctx.context`, built-in change metadata), template and code reads, validation, the merge rule for parallel and fan-out writes, and size caps.

### Modified Capabilities
- `flow-parent-questions`: covers the agent and fork `ask` switch, the agent prompt explaining asking, `parent: required`, the context block on every question, code-node `ask` / `tell`, the fork fallback order, and the default question timeout. The autonomous-mode scenarios are replaced.
- `code-node`: `CodeNodeContext` gains `parent` (ask/tell) and `context` (read/write), and scaffolds show both.
- `decision-routing`: a fork's label comes from the parent, the decider or `ask_default`; there is no first-option default.
- `flow-keybindings`: the `alt+a` AUTO binding and its footer badge are removed.
- `flow-model-resolution`: the `autonomous-mode` module, its `providers.json` key and its events are removed.
- `faux-model-testing`: a scripted faux parent, `scriptAskParent`, and run reports (questions, tells, run context) on the published `testing` surface; the autonomous option is removed.
- `flow-authoring`: the shipped `manage-flows` skill teaches run context and parent asks, and requires a faux test for every flow.

## Impact

- **Code:** `extensions/flow-engine/flow-execution.ts` (fork, ask, context store), `flow-mailbox.ts` (`QuestionSpec.context`, rendering, default timeout), `execute-code-step.ts` (`ctx.parent`, `ctx.context`), `tools/` (`ask_parent`, `finish`), `flow-validate.ts` / parser (the `ask`, `context` fields and their validation), `autonomous-mode.ts`, `flow-tui.ts`, `index.ts` (AUTO removal), `testing.ts`.
- **APIs:** new `flow.yaml` fields (`context:`, `ask:`, fallback); `CodeNodeContext` additions; the `flow:question` payload gains `context`; AUTO events are removed. `FlowManagerConfig.isAutonomous` and `FlowRunOptions.isAutonomous` are removed.
- **Dependencies:** relies on pi's `EditToolDetails` (`diff`, `patch`) in tool results. The pi version that ships `patch` must be checked against the peer range.
- **Downstream:** pi-agent-dashboard emits `flow:toggle-autonomous` and renders the AUTO state, so it needs a matching change.
- **Docs:** `docs/flows.md`, `docs/flow-authoring.md`, `docs/events-api.md`, `docs/public-api.md`, `docs/tools-reference.md`, README (keybindings, AUTO), CHANGELOG, `.pi/skills/manage-flows/SKILL.md`.

## Discipline Skills

`doubt-driven-review` (a breaking public API removal, and a new cross-node data contract), `security-hardening` (questions forward model- and code-produced content, including patches, into the parent session), `performance-optimization` (context and patch size caps on every question).
