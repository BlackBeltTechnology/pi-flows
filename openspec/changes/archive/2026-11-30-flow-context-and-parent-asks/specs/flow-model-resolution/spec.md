# Spec Delta

## ADDED Requirements

### Requirement: pi-flows SHALL NOT own the roles section of the providers file

The file `extensions/role-manager.ts` SHALL be removed. pi-flows SHALL NOT read, write, or otherwise interpret the `roles` section of `~/.pi/agent/providers.json`. The `flow:role-set`, `flow:role-get-all`, `flow:role-preset-load`, `flow:role-preset-save`, and `flow:role-preset-delete` event handlers SHALL be removed from pi-flows; ownership transfers to the pi-agent-dashboard companion change.

#### Scenario: role-manager.ts is removed

- **WHEN** the pi-flows package is built and tested
- **THEN** `extensions/role-manager.ts` SHALL not exist
- **AND** no module under `extensions/` SHALL contain a `require` or `import` of `role-manager`
- **AND** the npm-pack tarball SHALL NOT include any file named `role-manager.*`

### Requirement: pi-flows SHALL NOT have an autonomous mode
pi-flows SHALL NOT provide an autonomous (AUTO) mode. `extensions/autonomous-mode.ts` SHALL NOT exist, pi-flows SHALL NOT read or write `providers.json#autonomousMode`, and it SHALL neither handle `flow:toggle-autonomous` nor emit `flow:autonomous-mode-changed`. A pre-existing `autonomousMode` field in `providers.json` SHALL be left untouched and SHALL have no effect.

#### Scenario: Stale setting is ignored
- **GIVEN** `~/.pi/agent/providers.json` contains `autonomousMode: true`
- **WHEN** a detached run reaches a fork that declares `ask_default`
- **THEN** the fork SHALL take its `ask_default` branch, exactly as with the field absent, and the file SHALL be unchanged

#### Scenario: Toggle event has no handler
- **WHEN** a host emits `flow:toggle-autonomous`
- **THEN** pi-flows SHALL do nothing and SHALL NOT emit `flow:autonomous-mode-changed`

## REMOVED Requirements

### Requirement: pi-flows SHALL NOT own `~/.pi/agent/providers.json#roles`
**Reason**: It required preserving the autonomous-mode module, which is removed.
**Migration**: See "pi-flows SHALL NOT own the roles section of the providers file" and "pi-flows SHALL NOT have an autonomous mode".
