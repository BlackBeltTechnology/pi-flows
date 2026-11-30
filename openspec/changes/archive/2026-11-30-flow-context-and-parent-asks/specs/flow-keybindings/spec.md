# Spec Delta

## ADDED Requirements

### Requirement: Hints and docs show only the live bindings
All footer/hint strings, the README keybindings table, and the `docs/`/`agent-docs/` keybinding references SHALL show the `alt+<letter>` keys, and SHALL NOT mention an AUTO toggle.

#### Scenario: Footer shows alt keys
- **WHEN** the dashboard or summary widget renders its hint footer
- **THEN** it shows `alt+o` / `alt+x` (and `alt+t` in the overlay), not `Ctrl+*`

#### Scenario: README documents the live keys
- **WHEN** a reader consults the README keybindings table
- **THEN** abort is listed as `alt+x` and inspect as `alt+o`, and no AUTO toggle is listed

## MODIFIED Requirements

### Requirement: All flow keybindings live in the `alt+<letter>` namespace
The flow TUI SHALL bind its interactive actions to `alt+<letter>` keys and SHALL NOT bind any `ctrl+<letter>` key, so flow bindings do not collide with pi-ai's `ctrl+<letter>` editor/app defaults.

The default scheme SHALL be:

| Action | Default key |
|---|---|
| Abort running flow / dismiss summary | `alt+x` |
| Inspect — enter dashboard/summary navigate mode | `alt+o` |
| Toggle thinking in the agent-detail overlay | `alt+t` |

There SHALL be no AUTO (autonomous mode) binding; `alt+a` SHALL NOT be bound by pi-flows.

#### Scenario: No ctrl-letter binding remains
- **WHEN** the flow extension is active in a TUI session
- **THEN** no flow action is triggered by `ctrl+o`, `ctrl+t`, or `ctrl+x`
- **AND** pi-ai's `app.tools.expand` (`ctrl+o`), `app.thinking.toggle` (`ctrl+t`), and editor bindings fire without any duplicate flow action

#### Scenario: alt keys drive the same actions as before
- **WHEN** the user presses `alt+x` while a flow is running
- **THEN** the flow aborts, exactly as the former `Ctrl+X` did

#### Scenario: alt+a is free
- **WHEN** the flow extension is active and the user presses `alt+a`
- **THEN** no flow action SHALL run and no AUTO footer segment SHALL be shown

### Requirement: Global flow triggers route through the keybinding manager
The abort and inspect triggers SHALL be registered via `pi.registerShortcut` with namespaced ids (`flow.abort` = `alt+x`, `flow.inspect` = `alt+o`), so they are customizable in `keybindings.json` and parsed consistently across terminals.

#### Scenario: Binding is user-rebindable
- **WHEN** a user maps `flow.abort` to a different key in `keybindings.json` and runs `/reload`
- **THEN** the new key aborts the flow and `alt+x` no longer does

## REMOVED Requirements

### Requirement: On-screen hints and docs reflect the live bindings
**Reason**: The AUTO toggle no longer exists, so its README scenario is obsolete.
**Migration**: See "Hints and docs show only the live bindings".
