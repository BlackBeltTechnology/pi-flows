## 1. Tests first
- [x] 1.1 Failing tests: `flow:reply` answers (asker gets it, `flow:answer` reply, `flow:reply-result` answered, nothing sent to the session); invalid; not_pending after model reply; fork `decide`
- [x] 1.2 Failing tests: `flow:question` effective `timeoutS` + `expiresAt` from the default; `flow:answer` carries answer/notes/decide and the default on timeout

## 2. Engine
- [x] 2.1 Mailbox: store effective `timeoutS` + `expiresAt` on the open question; pass the close result to `onAnswer`
- [x] 2.2 Observers (`flow-io`, `flow-manager`, `flow-tui`): `flow:answer` carries answer/notes/decide
- [x] 2.3 `index.ts`: `flow:reply` listener → `mailbox.reply` → `flow:reply-result`
- [x] 2.4 Mailbox `prompt` hook + `FlowManager` posts one `flow:ask` followUp per question (skipped when a wait is blocked); tool texts updated

## 3. Docs and release
- [x] 3.1 Docs (subagent): events-api, dashboard-integration, tools-reference
- [x] 3.2 CHANGELOG, AGENTS.md rows
- [x] 3.3 Gate, archive with spec sync
