## 1. Tests first

- [x] 1.1 Failing tests: an attached run that asks, tells and ends calls `pi.sendMessage` zero times; a question is listed by `flow_control status` without any push
- [x] 1.2 Failing tests: `wait` returns notes in order; a note wakes a blocked `wait`; `status` lists unseen notes without consuming them; `status` with no active run reports the last outcome
- [x] 1.3 Failing test: `flow_run` description and result text no longer promise pushed messages

## 2. Engine

- [x] 2.1 `flow-mailbox.ts`: remove `push` hook, batch timer, `PUSH_BATCH_MS`, `batchMs` arg, `pushed` flags; notes join `wait` (wake the waiter, `waitSeen`), reset on `startRun`; add a read-only snapshot for `status`
- [x] 2.2 `flow-manager.ts`: drop the `sendMessage` push hook
- [x] 2.3 `tools/flow-control.ts`: `wait` renders notes; `status` renders notes and the last outcome; description updated
- [x] 2.4 `tools/flow-run.ts`: description and result text say questions wait in `flow_control`
- [x] 2.5 Update existing tests that asserted the push

## 3. Docs and release

- [x] 3.1 Docs (via subagent): tools-reference, flows, public-api, events-api, architecture, dashboard-integration, flow-authoring; skill text if it mentions the push
- [x] 3.2 CHANGELOG `[Unreleased]` with Breaking + migration
- [x] 3.3 `AGENTS.md` rows for touched files
- [x] 3.4 Gate: lint, typecheck, test; archive with spec sync
