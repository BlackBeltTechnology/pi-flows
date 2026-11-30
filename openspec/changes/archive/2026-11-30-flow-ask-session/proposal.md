## Why

`flow-reply-event` posted every question into the parent session automatically. The parent session must never be prompted on its own: posting questions to the model is a person's decision — a button in the dashboard, a command in the pi terminal TUI.

## What Changes

- **No automatic posting.** The engine never sends anything into the parent session on its own (questions, notes, run end).
- New bus event `flow:ask-session` `{ question_id?, requestId? }` (dashboard button) and command `/flows:ask-session [question_id]` (TUI): post every open question — or the one named — into the session as one visible `flow:ask` message each (`followUp` + `triggerTurn`). The model answers with `flow_control reply`. The event answers with `flow:ask-session-result` `{ posted: [ids], requestId? }`; the command notifies when nothing is open.
- Unchanged: `flow:reply` (a person answers directly), the effective timeout on `flow:question`, the answer on `flow:answer`.

## Capabilities

### New Capabilities

### Modified Capabilities
- `flow-session-control`: questions are posted to the session only when a person asks for it.

## Impact

- `extensions/flow-engine/flow-mailbox.ts` (prompt hook removed), `flow-manager.ts` (`askSession`), `index.ts` (event + command), tool texts.
- Docs, CHANGELOG. pi-agent-dashboard: the card's "Ask session" button emits `flow:ask-session`.
