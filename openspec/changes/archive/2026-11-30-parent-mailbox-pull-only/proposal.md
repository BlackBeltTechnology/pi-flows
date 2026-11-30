## Why

A parent-attached run (0.12) pushes a `flow:mail` message into the parent session with `deliverAs: "followUp", triggerTurn: true` whenever a question opens, a code node calls `ctx.parent.tell`, or the run ends. That wakes an idle or stopped session and spends a model turn on every attached run, even one that never asked anything. The parent session must never be bothered: flow questions belong in a store the parent queries when it chooses.

## What Changes

- **BREAKING** Remove the push. pi-flows never sends a message into the parent session for questions, notes or the run end: no `flow:mail` custom message, no `followUp`, no `triggerTurn`, no 1 s batch timer. `MailboxHooks.push`, `PUSH_BATCH_MS` and the `batchMs` constructor argument of `FlowMailbox` are removed.
- Questions, `ctx.parent.tell` notes and the run outcome stay in the mailbox until the parent reads them with `flow_control`.
- `flow_control wait` also returns notes (and a new note wakes a blocked wait).
- `flow_control status` also lists unreported notes and, when no run is active, the last run's outcome. It is read-only: it marks nothing as seen.
- An unanswered question times out as before (`timeout_s`, else `flows.askTimeoutS`) and the asker continues on its fallback.
- The `flow_run` description and result text say questions wait in `flow_control` instead of "will reach you".
- Dashboard `flow:question` / `flow:answer` events are unchanged.

## Capabilities

### New Capabilities

### Modified Capabilities
- `flow-session-control`: the push requirement is removed; `wait` and `status` become the only way questions, notes and the outcome reach the parent.
- `flow-parent-questions`: `ctx.parent.tell` notes are stored and read through `flow_control`, not pushed.

## Impact

- `extensions/flow-engine/flow-mailbox.ts`, `flow-manager.ts`, `tools/flow-control.ts`, `tools/flow-run.ts`.
- Tests: `__tests__/flow-parent-mailbox.test.ts` and the tests that assert `flow:mail` pushes.
- Docs: `docs/tools-reference.md`, `docs/flows.md`, `docs/public-api.md`, `docs/events-api.md`, `docs/architecture.md`, `docs/dashboard-integration.md`, `docs/flow-authoring.md`, CHANGELOG.
- pi-agent-dashboard: an attached panel Run no longer costs the session a turn.
