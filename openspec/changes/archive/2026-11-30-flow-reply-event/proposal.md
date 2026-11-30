## Why

Since 0.13 an attached run posts nothing to the parent session, so in the pi terminal TUI (and the dashboard) a question nobody polls for is never read and closes on timeout. Every question is emitted to the dashboard as `flow:question`, but nothing lets a person answer it from there either: only the parent model's `flow_control reply` reaches the mailbox. A run a person started (panel Run, slash command) therefore has nobody answering its questions, and they close on timeout. The dashboard also cannot show a countdown (the default timeout is not on the event) or what was chosen (the answer is not on `flow:answer`).

## What Changes

- New bus event `flow:reply` `{ question_id, answer?, notes?, decide?, requestId? }`: applies the reply through the same mailbox path and validation as `flow_control reply`, then emits `flow:reply-result` `{ question_id, outcome, reason?, options?, requestId? }`. First reply wins (person or model); a later one gets `not_pending`.
- `flow:question` carries the effective timeout: `timeoutS` includes the `flows.askTimeoutS` default, plus `expiresAt` (epoch ms). Omitted when the question has no timeout.
- `flow:answer` carries what closed it: `answer` (reply, or the default on timeout), `notes`, `decide`.
- **Questions are posted to the parent session again** (questions only): each opened question becomes one visible `flow:ask` message (`followUp` + `triggerTurn`), so an idle session — terminal TUI, print mode or dashboard — answers it with `flow_control reply`. Skipped when a blocked `flow_control wait` takes the question. Notes and the run end stay unposted. Replaces 0.13's "never messages the parent session".
- No new tools or commands: the model answers with `flow_control`, people with `flow:reply`.

## Capabilities

### New Capabilities

### Modified Capabilities
- `flow-session-control`: people reply through `flow:reply`; question events carry the effective timeout and the answer.

## Impact

- `extensions/flow-engine/flow-mailbox.ts`, `flow-io.ts`, `flow-manager.ts`, `flow-tui.ts`, `index.ts`.
- Docs: `docs/events-api.md`, `docs/dashboard-integration.md`, `docs/tools-reference.md`. CHANGELOG.
- pi-agent-dashboard: the question card answers directly with `flow:reply`.
