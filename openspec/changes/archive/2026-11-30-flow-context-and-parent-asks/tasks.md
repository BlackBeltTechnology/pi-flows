# Tasks

Every implementation task is test-first: write the failing test from the spec scenario, see it fail, then implement. `docs/` edits are delegated to a general-purpose subagent (project rule). README, CHANGELOG and `skills/` are edited directly. Each group ends green on `npm run lint && npm run typecheck && npm test`.

## 1. Preflight

- [x] 1.1 Check that pi `0.84.1` (the minimum peer) has `EditToolDetails.patch` and exports `generateUnifiedPatch` (install it in a scratch dir and inspect `dist/core/tools/edit.d.ts` and `dist/index.d.ts`). Record the result in design.md D3, and decide between `generateUnifiedPatch` and a direct jsdiff dependency. Verify: D3 names one patch source, with no "verify" left in it.

## 2. Faux parent in the test kit

- [x] 2.1 Add a test-only hook to `FlowMailbox` that closes a question as timed out or cancelled without a real timer. Verify: a unit test closes an open question through it and sees `via: "timeout"` with the `default`.
- [x] 2.2 Add `parent?: FauxParent` to `runFaux` / `runFauxFlow`: a real `FlowMailbox` bound to `FlowRunOptions.parent`, a responder called per question, and reply / decide / `"timeout"` / `"cancel"` / `undefined` handling (design D12). Verify: new `__tests__/faux-parent.test.ts` covers the spec scenarios "Parent answers a fork", "Parent delegates to the decider", "Forced timeout" and "No parent given".
- [x] 2.3 Add `scriptAskParent(args)` and export it with the `FauxParent`, `FauxQuestion` and `FauxRunResult` types from `testing.ts`. Verify: a test drives "Agent asks, then finishes with the answer", and the `/testing` export test checks the new names.
- [x] 2.4 Make the runners return `FauxRunResult` with `questions` (context block left empty until group 8) and `tells` (empty until group 9). Verify: an existing faux suite still passes, and a new assertion reads `run.questions[0].stepId`.

## 3. Ask switch, fork fallback and AUTO removal

- [x] 3.1 Parse and validate `ask: true | false` on `agent` / `agent-decision` / `fork` and flow level. Reject non-booleans and `ask` on `code` / `code-decision`. Validate that an `ask: false` fork has `ask_default`, a decider or `on_error`. Verify: validation tests for "Invalid value", "Ask on a code step" and "Never-asking fork without a fallback".
- [x] 3.2 Implement `effectiveAsk(step, flow)` with the type defaults (design D4). Verify: unit tests for "Flow default applies", "Step overrides the flow default" and the `agent-decision` default `false`.
- [x] 3.3 Inject `ask_parent` and bridge extension prompts only when the run has a parent and `effectiveAsk` is true. Keep fork deciders excluded. Verify: faux tests for "Switch on", "Switch off" (`scriptAskParent` fails as an unknown tool and the responder is never called), "Decision step opts in" and "Fork deciders excluded".
- [x] 3.4 Implement `forkFallback` (`ask_default` → decider chain → `on_error` / hard fail) and route detached forks, `ask: false` forks and no-default timeouts through it. Remove the first-option default (design D5). Verify: faux tests for "Fork with ask false and a decider", "Detached fork with a default", "Nothing to fall back on" and decision-routing's "Detached fork without a fallback source".
- [x] 3.5 Remove AUTO: `autonomous-mode.ts` and its activation, the `alt+a` shortcut and footer segment, the `flow:toggle-autonomous` handler, the `flow:autonomous-mode-changed` emits, and `isAutonomous` on `FlowManagerConfig` / `FlowRunOptions` / the test kit. Verify: tests for "alt+a is free", "Toggle event has no handler" and "Stale setting is ignored", plus `rg -i autonom extensions` returning only unrelated wording.
- [x] 3.6 Migrate every `__tests__` use of `isAutonomous` / `forkAnswers` (42 references) to `parent` or to the fallback, and remove `forkAnswers` and the first-option `askUser` default from `runFauxFlow`. Verify: `rg 'isAutonomous|forkAnswers' __tests__ extensions` is empty and `npm test` passes.
- [x] 3.7 Docs for this group: update the README (keybindings table without AUTO; fork example without `alt+a`; the ask switch). Delegate to a subagent the updates to `docs/flows.md` (ask switch, fork fallback, no AUTO), `docs/events-api.md` (remove the AUTO events) and `docs/public-api.md` (remove `isAutonomous`). Add a CHANGELOG "Breaking" entry. Verify: `rg -i 'alt\+a|autonom' README.md docs` is empty apart from the changelog's history.

## 4. The agent's prompt explains asking

- [x] 4.1 Add the two `## Asking the parent` prompt texts as constants next to `tools/ask-parent.ts`, and prepend the right one at spawn (design D9). Verify: faux tests for "Agent with the tool" and "Agent without the tool" (including a detached run) assert the captured system prompt.
- [x] 4.2 Delegate to a subagent the `ask_parent` section of `docs/tools-reference.md`: the switch, the `context` parameter, and the prompt behaviour. Verify: the section names `ask: false` and `context`.

## 5. Default timeout and `parent: required`

- [x] 5.1 Add the `flows.askTimeoutS` setting (default 3600, `0` = off) to `flows-settings.ts`, and apply it in `FlowMailbox.ask` when a spec has no timeout. Map a timeout per asker (design D8). Verify: fake-timer tests for "Agent question without timeout", "Default timeout disabled" and the modified "Agent parks until the default timeout".
- [x] 5.2 Add `parent: required | optional` to the flow schema, with a pre-start rejection in `FlowManager.start` and in `runFlow` (design D10). Verify: tests for "Detached dispatch declined" (rejection `flow:complete`, no `flow:flow-started`) and "Attached start".
- [x] 5.3 Delegate to a subagent the documentation of `flows.askTimeoutS` and `parent: required` in `docs/flows.md` / `docs/flow-authoring.md`, and add a CHANGELOG entry for the default timeout. Verify: both keys appear in the docs with their defaults.

## 6. Run context: declare, write, read

- [x] 6.1 Parse and validate flow `context:` (names, types, defaults, reserved `changes`) and step `writes_context` (declared keys only; rejected on forks, deciders and fan-out targets). Add a warning when two steps not ordered by `blockedBy` write the same key. Verify: validation tests for "Reserved name", "Default of the wrong type", "Undeclared key" and "Fan-out target", plus the warning.
- [x] 6.2 Add `runContext` to `FlowContext`, with per-step pending writes applied only when the step completes, and a `flow:context` event per applied write (design D1). Verify: tests for "Later write wins" and "Failed step".
- [x] 6.3 Add the optional `context` object to the `finish` schema, built from `writes_context` with declared types (design D2). Verify: faux tests for "Agent writes a key", "Agent omits a key" and "Wrong type" (failed `finish`, retry, context unchanged).
- [x] 6.4 Expand `${{context.KEY}}` (current value, else default, else `""`), validate unknown keys, and deliver a whole-value code input in its declared type. Verify: tests for "Value written upstream", "Nothing written yet" and "Unknown key", plus a typed code-input test.
- [x] 6.5 Add `context` to `FauxRunResult`. Verify: a faux test asserts `run.context.ticket`.
- [x] 6.6 Delegate to a subagent the docs: `docs/flows.md` (template table row `${{context.KEY}}`; a new "Run context" section), `docs/flow-authoring.md` (the `context:` / `writes_context` reference) and `docs/events-api.md` (`flow:context`). Verify: the documented YAML example parses with `parseFlowYamlString` in a docs test.

## 7. Built-in `changes`

- [x] 7.1 Keep `event.result.details` in `execution.ts`, and record per-step (and per-item) changes. Edits use `details.patch`, or a snapshot when it is absent; writes snapshot at `tool_execution_start` and compute the patch at the end (design D3). Verify: faux tests in a temp `cwd` for "Edit recorded" and "New file written", and `run.context.changes`.
- [x] 7.2 Apply `changes` only when the step completes, make it read-only (it is never a `writes_context` target, and `ctx.context.set("changes")` throws), and leave out shell changes. Verify: tests for "Shell change" and the read-only rule.
- [x] 7.3 Add the `flows.contextValueMaxBytes` setting (default 65536), with truncation and a size marker on stored values and patches. Verify: a test for "Oversized patch".
- [x] 7.4 Delegate to a subagent the documentation of `changes`, its limits (edit/write only) and the cap in `docs/flows.md`. Verify: the limitation is stated.

## 8. Question context block

- [x] 8.1 Add `context` to `QuestionSpec` / `OpenQuestion`, built as a snapshot when the question opens: flow and step, run-context values, `changes` as path +n −m, upstream summaries from transitive `blockedBy` ancestors, and the asker's payload (design D6). Verify: faux tests for "Upstream work is visible" and "Changed files listed" through `run.questions[i].context`.
- [x] 8.2 Add the payload sources: `ask_parent` `context`, fork `ask_context:` (validated templates) and extension prompts (none). Verify: tests for "Fork attaches findings" and "Agent attaches a payload".
- [x] 8.3 Render the block in `describeQuestion` / `renderMail` as a fenced section labelled as data, with the `flows.questionContextMaxBytes` cap (default 8192) and trimming in priority order. Carry it in `flow:question` and in `flow_control wait` / `status`. Apply the `security-hardening` review to the renderer. Verify: tests for "Large upstream output", plus a test that a value containing instruction-like text stays inside the fenced data section.
- [x] 8.4 Delegate to a subagent the documentation of the context block in `docs/flows.md` (parent-attached runs), `docs/events-api.md` (`flow:question.context`) and `docs/tools-reference.md` (`flow_control` output). Verify: the documented mail sample matches a snapshot test of `renderMail`.

## 9. Code nodes: `ctx.parent` and `ctx.context`

- [x] 9.1 Add `ctx.context.get` / `set` to `CodeNodeContext`, writing to the pending buffer and throwing on undeclared keys or wrong types. Verify: faux tests for "Code writes a key" and "Code writes a key it did not declare" (soft failure to `on_error`).
- [x] 9.2 Add `ctx.parent.ask(spec)` over the mailbox (`kind: "code"`, combined signals, synchronous argument validation, `via` mapping), for `code` and `code-decision` alike (design D7). Verify: faux tests for "Parent answers", "Timeout with default", "No parent", "Handler withdraws its question", "Ask without awaiting at once", "Code-decision handler asks" and "Flow default does not silence code".
- [x] 9.3 Add `ctx.parent.tell(text)` as a mailbox `note` entry in the batched `flow:mail`, returning `false` with no parent, and add `tells` to `FauxRunResult`. Verify: tests for "Message batched", "Detached" and "Assert tells".
- [x] 9.4 Export `CodeNodeContext` and the ask result type from the package entrypoint. Update the `<id>.ts.default` scaffold generator to type the context keys and include a commented `ctx.parent.ask` example. Verify: the "Typed context keys in the scaffold" test, plus a typecheck of a generated scaffold.
- [x] 9.5 Delegate to a subagent the documentation of `ctx.context` / `ctx.parent` in `docs/flows.md` (code node section) and `docs/public-api.md`. Verify: the documented handler example compiles in a typecheck fixture.

## 10. manage-flows skill and tests for every flow

- [x] 10.1 Update the shipped `skills/manage-flows/SKILL.md`. Add worked examples for run context, the ask switch, `ask_context:`, code `ctx.parent.ask` / `tell` (every `via`), the fork fallback order and `parent: required`. Add the rule that every created or changed flow gets `flow.test.ts` next to `flow.yaml`, written with `@blackbelt-technology/pi-flows/testing` (scripted `parent`, every branch, the context writes), plus the vitest `include` line (design D13). Verify: every example YAML in the skill parses with `parseFlowYamlString` in a test.
- [x] 10.2 Add an example `flow.test.ts` to the skill that the suite actually runs (copied into a fixture flow dir under `__tests__/fixtures/`). Verify: the fixture test passes under `npm test`.
- [x] 10.3 Replace the diverged `.pi/skills/manage-flows/SKILL.md` with the shipped content. Verify: `diff skills/manage-flows/SKILL.md .pi/skills/manage-flows/SKILL.md` is empty.
- [x] 10.4 Delegate to a subagent the "Testing your flows" section of `docs/testing.md` (`parent`, `scriptAskParent`, `FauxRunResult`; migration from `forkAnswers`). Verify: its code samples typecheck in a fixture.

## 11. Integration

- [x] 11.1 Add a kitchen-sink faux flow that uses everything together: an agent writes context and edits a file, a code node asks with a payload and tells, a fork with `ask: true` gets a parent answer, an agent with `ask: false` decides alone, and a detached rerun resolves forks through the fallback. Verify: it passes, and `run.questions` / `run.tells` / `run.context` match the expected snapshot.
- [x] 11.2 Run the full gate and validate the change. Verify: `npm run lint && npm run typecheck && npm test` passes and `openspec validate flow-context-and-parent-asks --strict` is valid.
- [x] 11.3 Finish the CHANGELOG migration notes (design Migration Plan): before/after YAML for forks that run detached, and before/after test code for `forkAnswers` → `parent`. Verify: the notes cover every Breaking item in the proposal.

## Workflow follow-up

- Open the pi-agent-dashboard companion change: remove the AUTO control and `flow:toggle-autonomous`, and render `flow:question.context`.
- Archive this change after review, then confirm `openspec/specs/run-context/` exists and `flow-parent-questions` reflects the ask switch.
