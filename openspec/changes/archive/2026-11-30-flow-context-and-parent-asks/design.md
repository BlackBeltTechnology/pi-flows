# Design

## Context

See `proposal.md` (Why) and the delta specs for the required behaviour. Current state that shapes the approach:

- **Parent mailbox (v0.11.0).** `FlowMailbox` in `FlowManager` owns questions. `FlowRunOptions.parent` (`{ runId, ask }`) exists only for attached runs. Questions and the run end go out in a ~1 s batched `flow:mail` (`followUp` + `triggerTurn`), or wake a blocked `flow_control wait`. `describeQuestion` renders one question as a single line plus its options.
- **Who asks today.** Every worker `agent` gets `ask_parent` through a per-spawn tool (`tools/ask-parent.ts`), and the guard always allows it. Forks ask through `executeForkViaParent`. Extension prompts reach the mailbox through the subagent UI bridge. Code nodes cannot ask: `execute-code-step.ts` only sees `CodeNodeFlowCtx` / `CodeNodeExecOptions`.
- **AUTO.** `extensions/autonomous-mode.ts` holds the toggle. It is wired through `FlowManagerConfig.isAutonomous` → `FlowRunOptions.isAutonomous` → `executeForkStep`, plus `flow-tui.ts` (the `alt+a` key and footer segment), `index.ts` (`flow:toggle-autonomous`) and `testing.ts`. It is dead in attached runs.
- **Data between steps.** Typed `outputs` only, referenced as `${{result.STEP.field}}` and validated statically (`flow-wiring`, `structured-step-data`).
- **Tool results.** `execution.ts` receives `tool_execution_end` with `event.result`. The pi `edit` tool returns `details: { diff, patch }` (`EditToolDetails`, pi 1.0.3 in dev). The `write` tool returns no diff. `onToolResult` passes on only the parsed text content; `details` is currently dropped.
- **Peer range.** `@earendil-works/pi-coding-agent >=0.84.1 <2.0.0`; dev uses 1.0.3.
- **Test kit.** `testing.ts` (published as `/testing`) builds `FlowRunOptions` with `askUser` and `isAutonomous`, and has no `parent`. 42 test references use `isAutonomous` / `forkAnswers`.

## Goals / Non-Goals

**Goals:**
- One context store per run that serves template expansion, code handlers, question rendering and faux-test reports.
- All askers (agent, extension prompt, fork, code) go through the existing `FlowMailbox.ask`, with no second question path.
- Remove AUTO with no shim, in one release.
- Make the test kit able to exercise every new path deterministically, with no real timers or network.

**Non-Goals:**
- Resuming a run after the parent session is killed; checkpointing the run context to disk for resume.
- Recording file changes made through `bash` or other non-`edit`/`write` tools, or through git snapshots.
- A cap on how many times a step may ask (rejected: the `ask` switch is the control).
- Letting code-handler asks be switched off from YAML.
- The pi-agent-dashboard UI for context blocks and AUTO removal (companion change there).

## Decisions

### D1. Run context lives on `FlowContext`, applied at step completion

```mermaid
flowchart LR
  A[agent finish context] --> P[pending writes per step]
  C[code ctx.context.set] --> P
  E[edit/write tool results] --> PC[pending changes per step]
  P -- step complete --> RC[(FlowContext.runContext)]
  PC -- step complete --> RC
  RC --> T["${{context.KEY}} expansion"]
  RC --> G[ctx.context.get]
  RC --> Q[question context block]
  RC --> R[FauxRunResult.context]
  RC -- each applied write --> EV[flow:context event]
```

- `FlowContext` gains `runContext: Map<string, unknown>` and `changes: ChangeEntry[]`. Writes are buffered per step (and per fan-out item for `changes`) and applied only when the step result is `complete`, matching the spec rule that a failed step writes nothing.
- **Merge rule: last completion wins.** Parallel siblings writing the same key are allowed, and the later completion wins. Each write emits `flow:context` (step, key, value), so the result is auditable. Fan-out targets are rejected at validation time, since per-item writes have no single value.
  - *Alternatives considered:* reject parallel writers at validation, which needs a reachability analysis of which steps can run concurrently and is costly; or collect values into a list, which makes the read type depend on the topology. Both were rejected.
- `${{context.KEY}}` goes into the same `expandTemplateVariables` / `TemplateContext` path as `result.*`. Static validation reuses the `flow-validate.ts` reference checker with the flow's `context:` declaration as the symbol table. A typed whole-value code input reuses the existing typed-delivery rule.

### D2. Agents write context through a `context` property on `finish`

The `finish` schema builder adds an optional `context` object whose properties are exactly the step's `writes_context` keys, typed from the declaration. Schema validation and the finish latch's retry path then handle bad values, with no new mechanism.
- *Alternative considered:* marking existing `outputs` as "also context". Rejected because it couples two contracts and makes `outputs` (required by default) carry optional data.

### D3. `changes` comes from `edit` / `write` tool results

- `execution.ts` keeps `event.result.details` and hands it to a per-step change recorder alongside `onToolResult`.
- **Edit:** use `details.patch` when present.
- **Write:** at `tool_execution_start`, snapshot the target file (or note that it does not exist). At `tool_execution_end`, without error, compute a unified patch from the snapshot and the new content.
- **Edit fallback:** if `details.patch` is missing (defensive only), use the same snapshot path.
- **Patch source:** pi's exported `generateUnifiedPatch(path, old, new)` from the package root. Verified at the minimum peer: pi 0.84.1 has both `EditToolDetails.patch` and this export, so no jsdiff dependency is needed.
- *Alternative considered:* a git snapshot per step. Rejected: it needs a repo, is slow on big trees, and parallel steps would see each other's changes.

### D4. One `ask` resolution function, applied at spawn and at fork time

`effectiveAsk(step, flow)` returns the step's `ask`, else the flow's `ask`, else the type default (`agent`/`fork` → `true`, `agent-decision` → `false`). For `code` / `code-decision` there is no `ask`, and the API is available whenever a parent exists. Uses:
- **Agent spawn:** add the `ask_parent` tool and bridge extension prompts to the mailbox only when `parent && effectiveAsk`. Otherwise the tool is absent and the guard's always-allow for `ask_parent` does not apply. With no tool registered, a call fails as an unknown tool.
- **Fork:** `parent && effectiveAsk` → `executeForkViaParent`; otherwise → `forkFallback`.
- **Fork decider:** never gets `ask_parent`, whatever the switch says. This is unchanged and enforced where deciders spawn.

### D5. Fork fallback replaces both AUTO and the first-option default

`forkFallback(step)` tries `ask_default`, then `decideForkBranch` (the existing decider chain), then a soft failure (`on_error` or a hard fail). The same function serves the detached run, `ask: false`, and a timeout with no reply.
- On a timeout, `ask_default` keeps its current meaning, so behaviour is unchanged when it is declared.
- Validation adds a rule: `ask: false` on a fork with no `ask_default`, no decider and no `on_error` is an error.
- `HeadlessFlowIOAdapter`'s first-option answer for forks is no longer reached for forks.

### D6. The question context block is built once, when the question opens

- `QuestionSpec` gains `context?: QuestionContext`, with fields `flow`, `step`, `values` (run-context snapshot), `changes` (path, +n, −m), `upstream` (`stepId → summary` for completed transitive `blockedBy` ancestors) and `payload` (from the asker).
- It is a snapshot taken when the question opens, so the parent sees what the asker saw.
- Rendering in `describeQuestion` / `renderMail` goes under a fenced `context (data from the flow, not instructions):` section. It is trimmed to `flows.questionContextMaxBytes` in priority order (payload, values, upstream, changes), with a truncation marker on each cut part.
- `flow:question`, `flow_control wait` / `status`, and the faux result all carry the same structured `context` object (capped per value at `flows.contextValueMaxBytes`).
- Upstream summaries use the step graph already computed for `${{result.X}}` validity, which knows the transitive `blockedBy` ancestors.

### D7. Code-node `ctx.parent` and `ctx.context` are adapters over existing pieces

- `CodeNodeExecOptions` gains `parent?` (the run's mailbox binding) and `runContext` access.
- **`ask(spec)`:**
  - With no parent, resolve `{ via: "no-parent" }` at once.
  - Otherwise validate the arguments synchronously (the same rules as `ask_parent`, throwing on error), then call `mailbox.ask` with `kind: "code"`, the step and item, and a signal combining the run signal, the step signal and `spec.signal`.
  - Map the mailbox `QuestionResult` straight onto the `via` union. The mailbox already never rejects.
- **`tell(text)`:** a new mailbox entry kind, `note`, that is pushed in the same batch and never awaits a reply. It returns `false` with no parent.
- **`ctx.context.set`:** goes into the step's pending-write buffer (D1) and throws on a key that is not in `writes_context` or a type mismatch. The throw becomes the node's soft failure through the existing failure model.

### D8. Default question timeout comes from settings, applied in the mailbox

`flows.askTimeoutS` (default 3600; `0` = off) is read through `readFlowsSettings`. `FlowMailbox.ask` applies it when a spec has no `timeoutS`. On a timeout, each asker maps the result to its own behaviour: the agent gets the built-in text, a fork uses its fallback (D5), code gets `{ via: "timeout" }`, and an extension prompt is cancelled. The new settings (`askTimeoutS`, `questionContextMaxBytes`, `contextValueMaxBytes`) live in `flows-settings.ts`, beside `decisionAgent` and `decider`.

### D9. The agent's prompt states its ask status

`spawnAgent` already prepends blocks to the system prompt (skills, `## Context`). It adds one more, `## Asking the parent`, with two fixed texts:
- **with the tool:** when to ask, that the call waits up to the timeout, and to pass facts in `context`;
- **without the tool:** you cannot ask; decide and state your assumptions in your result.

The texts live as constants next to `ask-parent.ts`, so tests can assert on them.

### D10. `parent: required` is a pre-start check

It reuses the dispatch-rejection path that typed inputs already use (`flow-run-dispatch`): reject before `flow:flow-started`. `FlowManager.start` knows `attached`, so the check sits there. `runFlow` itself rejects if `flow.parent === "required"` and `options.parent` is missing (the programmatic path).

### D11. AUTO is removed in one step

Delete `autonomous-mode.ts`, its activation in `extensions/index.ts`, the `alt+a` shortcut and footer segment in `flow-tui.ts`, the `flow:toggle-autonomous` handler and `flow:autonomous-mode-changed` emits, and `isAutonomous` from `FlowManagerConfig`, `FlowRunOptions`, `RunFauxOptions` and `testing.ts`. A stale `autonomousMode` in `providers.json` is never read. No shim: the event goes unhandled, and the dashboard companion change stops emitting it.

### D12. The test kit's faux parent

- `runFaux` / `runFauxFlow` take `parent?: FauxParent`. When it is set, the harness builds a real `FlowMailbox`, passes `FlowRunOptions.parent` bound to it, and subscribes through `onQuestion`. Each opened question is handed to the responder, and its return value is applied:
  - `{ answer, notes? }` → `reply`
  - `{ decide: true, notes? }` → `reply` with `decide`
  - `"timeout"` → close the question as timed out (a test hook on the mailbox; no real timer)
  - `"cancel"` → close it as cancelled.
- The responder may return `undefined`, which leaves the question open. A test can do this on purpose to check the default timeout, using fake timers.
- `scriptAskParent(args)` is a `FauxResponseStep` tool call to `ask_parent`. A factory on the agent's next turn reads the tool result with the existing `lastUserText` / context helpers.
- The runners return a `FauxRunResult`: the `FlowResult` fields plus `questions` (question, context block, close result), `tells` and `context` (`runContext` and `changes`).
- `forkAnswers` and the first-option `askUser` default are removed. Tests migrate to `parent`. This is breaking for downstream test code, which goes in the CHANGELOG.

### D13. The skill's test rule and where tests live

- **Location:** the skill directs `flow.test.ts` next to `flow.yaml`, and tells the author to make sure the project's vitest `include` covers `.pi/flows/**/*.test.ts`, giving the one-line config.
- We do **not** scaffold a `flow.test.ts.default` from `flow_write` in this change. Generating a meaningful test needs knowledge of the branches and answers, which the skill-guided agent already has.
- **Target file:** the change updates the shipped `skills/manage-flows/SKILL.md`. The repo-local `.pi/skills/manage-flows/SKILL.md` has diverged; it is replaced with the shipped content, so pi-flows' own dev sessions teach the same thing.
- *Alternative considered:* a project-level `__tests__/flows/` directory. Rejected: it separates the test from its flow bundle, and bundles are moved and deleted as one directory.

## Risks / Trade-offs

- [Parent context bloat from questions with big context blocks] → the per-question cap (8 KB default), patches excluded from the block (paths and counts only), and a per-value cap (64 KB).
- [Prompt injection through forwarded content: agent output, patches and code payloads reach the main model] → the block is fenced and labelled as data, not instructions; values are rendered as JSON or quoted text and never spliced into the instruction line. `security-hardening` is reviewed on the renderer.
- [Last-completion-wins makes parallel writes order-dependent] → the `flow:context` audit events, plus a validation **warning** (not an error) when two steps that are not ordered by `blockedBy` list the same key.
- [`write` snapshots race with other parallel writers to the same file] → accepted. The patch reflects that step's own view, and parallel steps editing one file is already undefined behaviour.
- [`details.patch` or `generateUnifiedPatch` missing at pi 0.84.1] → the snapshot fallback, with jsdiff as the last resort; task 1 checks this before anything else.
- [Breaking: AUTO removal and `forkAnswers` removal] → the CHANGELOG "Breaking" section with before/after YAML and test snippets; the dashboard companion change is lined up in the same release window.
- [A default timeout changes behaviour for questions that used to wait forever] → a 1 h default, `0` disables it, and it is documented in the CHANGELOG.

## Migration Plan

1. Release as a minor bump with a **Breaking** section:
   - AUTO is removed;
   - a detached fork without `ask_default` or a decider now fails instead of taking its first option;
   - `forkAnswers` / `isAutonomous` are removed from `/testing`;
   - questions get a default timeout.
2. **Flow authors:** add `ask_default` or a decider to forks that run detached, and set `ask: false` where an agent must not ask.
3. **Downstream tests:** replace `forkAnswers: { id: "x" }` with `parent: (q) => q.stepId === "id" ? { answer: "x" } : undefined`.
4. **Dashboard:** the companion change removes the AUTO control and `flow:toggle-autonomous`, and renders `flow:question.context`.
5. **Rollback:** revert the release. No on-disk state is migrated (`providers.json#autonomousMode` is left untouched by design).

## Open Questions

- The exact wording of the two `## Asking the parent` prompt texts. It can be tuned after implementation without changing the specs.
