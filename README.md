# pi-flows

[![CI](https://github.com/BlackBeltTechnology/pi-flows/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/BlackBeltTechnology/pi-flows/actions/workflows/ci.yml)

A pi-package that adds multi-agent workflow orchestration to pi. Design flows as YAML DAGs, run them with automatic parallel scheduling, and watch everything in a live TUI dashboard — while the main session stays fully interactive.

---

## Overview

Flows are **reusable workflow templates** that coordinate multiple AI agents through structured inputs and outputs. Each agent runs in an isolated session with scoped tools and filesystem access.

**Best practice usage:**
- **Research → Plan → Implement → Verify** cycles
- **Code review** pipelines with verify/fix loops
- **Documentation generation** with multi-domain research
- **Refactoring** with interactive branching

## Installation

```bash
pi install npm:pi-flows
```

Or from a local clone:

```bash
pi install /path/to/pi-flows
```

### Anthropic OAuth (Claude subscription) models

pi-flows does no Anthropic-specific prompt or wire handling. Flow agents get pi's default system prompt plus the agent prompt, and tools keep their plain pi names. When a Claude subscription needs the system prompt adjusted, the pi-agent-dashboard handles it: it registers an agent extension through `flow:register-agent-extension`, and that extension rewrites the prompt section in `before_agent_start`. pi-flows no longer loads `pi-anthropic-messages`.

## Quick Start

1. **Create an agent** (`.pi/flows/agents/reviewer.md`):

   ```markdown
   ---
   name: reviewer
   description: Reviews code for quality issues
   model: anthropic/claude-sonnet-4-5
   tools: read, grep, find
   inputs:
     - target_path
   ---
   Review the code for: ${{task}}
   Focus on: ${{input.target_path}}
   ```

2. **Create a flow** (`.pi/flows/flows/review/flow.yaml`):

   ```yaml
   name: review
   description: Research then review code
   task_required: true
   task_prompt: "What should I review?"

   steps:
     - id: research
       agent: project-context-reader
       task: Investigate the codebase for ${{task}}

     - id: review
       agent: reviewer
       blockedBy: [research]
       inputs:
         target_path: "${{result.research.summary}}"
       task: Review based on research findings
   ```

3. **Run it:**

   ```
   /review Fix the auth middleware
   ```

## Commands & Keybindings

| Command | Description |
|---------|-------------|
| `/flows` | List and manage flows (run, delete) |
| `/skill:manage-flows` | Load the flow/agent create-and-edit reference skill |
| `/flows:delete` | Delete a flow |
| `/flows:ask-session [question_id]` | Post open flow questions (or one) into this session as `flow:ask` messages for the model to answer |
| `alt+x` | Abort running flow / dismiss flow summary |
| `alt+o` | Inspect agents (enter dashboard/summary navigate mode) |
| `alt+t` | Toggle thinking in the agent-detail overlay |

Keybindings live in the `alt+<letter>` namespace to avoid colliding with pi's `ctrl+<letter>` defaults, and are rebindable via `~/.pi/agent/keybindings.json`.

Flows also register as slash commands based on directory path: `.pi/flows/flows/review/flow.yaml` → `/review`. Each flow is a self-contained directory — its `flow.yaml` plus any co-located code-node handlers (`<id>.ts`).

## Core Concepts

- **Agents** — Markdown files with YAML frontmatter (config) and body (system prompt). Run in isolated sessions with scoped tools and file access.
- **Flows** — YAML files defining a DAG of steps connected via `blockedBy`. The engine schedules independent steps in parallel, up to `max_concurrent`.
- **Template variables** — `${{task}}`, `${{result.step-id.summary}}`, `${{input.name}}` wire data between steps at dispatch time.
- **Models** — `model:` is optional: a literal model, an optional `@name` alias (resolved by an installed `model:resolve` resolver such as pi-agent-dashboard), an ordered list, or nothing. Unresolvable aliases fall back to the session model.
- **Settings** (`.pi/settings.json`, project overrides global) — `flows.modelFallback`: `"session"` (default) or `"error"`; `flows.decisionAgent`: agent used for decision steps without their own `agent:` (flow-level `decision_agent:` wins over it); `flows.decider`: default decider chain, e.g. `["system-one", "agent"]` (see `docs/flows.md`).
- **Edit flow** — Create and edit flows/agents conversationally in the main session using the `flow_agents` and `flow_write` tools. These tools are off by default; enable them per project (`/flows:edit-mode on`, or `flows.editFlow: true` in `.pi/settings.json`) or globally (`~/.pi/agent/settings.json`). The setting is re-read every turn and also controls whether the model sees the packaged `manage-flows` skill. pi-flows never writes into the repo unless you toggle edit mode explicitly. Load `/skill:manage-flows` for the format reference.

## Writing Agents

Agents are `.md` files in `.pi/flows/agents/` (project-local), `~/.pi/agent/flows/agents/` (user-level, all projects; flows go in `~/.pi/agent/flows/flows/`; project overrides user) or a package's `agents/` directory.

```markdown
---
name: backend-dev
description: Implements backend changes
model: anthropic/claude-sonnet-4-5
thinking: high
tools: read, write, edit, grep, bash
inputs:
  - research_context
outputs:
  - verdict
access:
  read: ["src/**"]
  write: ["src/main/**"]
  bash:
    deny: ["rm -rf"]
card:
  label: "Backend Dev"
  metric: developer
---
You are a backend developer. Task: ${{task}}
Context: ${{input.research_context}}
```

**Key fields:** `model` (role tier), `tools` (allowlist — guard blocks everything else), `inputs`/`outputs` (typed data flow), `access` (filesystem sandbox), `card` (TUI dashboard rendering).

## Writing Flows

### Step Types

Every step declares an explicit `type:` (the parser does not infer it). There are five: `agent`, `fork`, `agent-decision`, `code`, `code-decision`.

**Agent** — dispatch a named agent with a task:
```yaml
- id: impl
  type: agent
  agent: backend-dev
  blockedBy: [research]
  inputs:
    research_context: "${{result.research.summary}}"
```

**Fork** — ask the main session's model to choose (it may ask you, or delegate to the fork's decider):
```yaml
- id: choose
  type: fork
  question: "Which approach?"
  options: [Quick fix, Full refactor]
  branches:
    Quick fix: quick-step
    Full refactor: refactor-step
  agent: flow-decision    # decides when the parent delegates, or when no answer can come
  ask_default: Quick fix  # first fallback: detached runs, ask: false, or a timeout
```
With nobody to answer (a detached run, or `ask: false`) a fork uses its fallback: `ask_default`, else its decider, else `on_error` / failure — never a silent first option.

**Ask switch** — `ask: true | false` on `agent`, `agent-decision` and `fork` steps (flow-level `ask:` sets the default; `agent`/`fork` default `true`, `agent-decision` `false`). For agents it adds or removes the `ask_parent` tool, so an agent that must never block simply cannot ask. Code nodes have no switch: a handler asks when it calls `ctx.parent.ask`.

**Agent Decision** — an agent calls `finish({ branch })` to route; a branch pointing at an earlier step is a loop (bounded by `max_iterations`):
```yaml
- id: verify-loop
  type: agent-decision
  agent: flow-decision
  task: "Check iteration ${{loop.verify-loop.iteration}}/${{loop.verify-loop.max}}"
  branches:
    fix: fixer        # backward target → loops
    done: done        # forward target → exits
  max_iterations: 3   # required when a branch points backward
```

**Code** — run a deterministic TypeScript handler as a node (no LLM):
```yaml
- id: validate
  type: code
  inputs:
    invoice: "${{result.extract.canonical}}"
  outputs:
    - name: valid
  blockedBy: [extract]
```

**Code Decision** — a `code` node that routes on a returned `branch` (≥2 branches):
```yaml
- id: route
  type: code-decision
  inputs:
    valid: "${{result.validate.valid}}"
  branches:
    approve: finalize
    reject: notify
```

## Input Wiring

Steps pass data through `inputs` + template variables:

```yaml
- id: researcher
  agent: researcher
  task: Investigate ${{task}}

- id: developer
  agent: developer
  blockedBy: [researcher]
  inputs:
    context: "${{result.researcher.summary}}"
    spec_path: specs/api-spec.md    # pass a path; the agent reads it via its `read` tool
```

The agent's prompt references inputs as `${{input.context}}`. Typed outputs declared in agent frontmatter (`outputs:`) are accessible as `${{result.step-id.outputName}}` and are delivered to code-node handlers as their real JSON type when wired as a whole-value reference. File-backed data is passed as a path and read at runtime (give the consuming agent the `read` tool) — there is no `file://` content injection.

## TUI Dashboard

When flows run, a live dashboard appears with agent cards in a grid layout. Each card shows status, elapsed time, and domain-specific metrics (files modified, tests passed, etc.). Navigate with arrow keys, expand agent detail views, and see the full flow summary after completion.

Card types (`card.metric`): `developer`, `researcher`, `tester`, `verifier`, `writer`, `default` — or register custom renderers via `flow:register-card`.

## Integration with pi-agent-dashboard

pi-flows is the **engine**. The browser dashboard rendering of flow events lives in [`pi-agent-dashboard`](https://github.com/BlackBeltTechnology/pi-agent-dashboard) as a separate workspace plugin (`packages/flows-plugin/`). The two repos are intentionally split: pi-flows emits `flow:*` events; the dashboard reacts to them.

See [`docs/dashboard-integration.md`](docs/dashboard-integration.md) for the architecture diagram, the wire-protocol bridge, and how to add new flow events end-to-end.

## Built-in Agents

| Agent | Role | Description |
|-------|------|-------------|
| `flow-decision` | Router | Makes branch/loop decisions for fork and loop steps |
| `project-context-reader` | Researcher | Reads and summarizes project structure |

## Developer Docs

Detailed documentation in the `docs/` folder:

- [Flows Reference](docs/flows.md) — Complete step type reference with syntax and examples
- [Agents Reference](docs/agents.md) — Agent frontmatter schema, model tiers, card types
- [Flow Authoring](docs/flow-authoring.md) — Full format reference for agent and flow files
- [Architecture](docs/architecture.md) — Internal design: DAG execution, agent isolation, sub-extensions
- [Events API](docs/events-api.md) — Register custom cards, tools, and listen to flow events
- [Public API](docs/public-api.md) — Core TypeScript types and functions for programmatic use
- [Skills & Extensions](docs/skills-and-extensions.md) — Skill bundles and extension registration
- [Tools Reference](docs/tools-reference.md) — Built-in tools available to agents
- [Creating Packages](docs/creating-packages.md) — Build domain packages with custom agents and flows
- [Extending pi-flows](docs/extending-pi-flows.md) — Advanced customization
- [Dashboard Integration](docs/dashboard-integration.md) — How pi-flows and pi-agent-dashboard connect

## Releasing

Releases are automated via `.github/workflows/publish.yml`. Two paths:

**Workflow dispatch (recommended).** Open the GitHub Actions UI, run the `Release` workflow, type the version (e.g. `0.2.2`). The workflow bumps `package.json`, dates the matching `## [Unreleased]` (or undated `## [X.Y.Z]`) section in `CHANGELOG.md` to `## [vX.Y.Z] - <today>`, commits, tags, pushes, then publishes to npm with [provenance](https://docs.npmjs.com/generating-provenance-statements) via npm Trusted Publishing, and drafts a GitHub Release with the CHANGELOG body.

**Tag push.** Locally bump the version + CHANGELOG yourself, commit, tag `vX.Y.Z`, and `git push --follow-tags`. The same publish + release jobs fire.

Before the first release run, ensure:

1. The npm package `@blackbelt-technology/pi-flows` has a [Trusted Publisher](https://docs.npmjs.com/trusted-publishers) configured pointing at this repo + `publish.yml` + the `npm-publish` environment.
2. A GitHub repository environment named `npm-publish` exists (Settings → Environments). Add a required-reviewer rule there if you want a manual gate before every publish.

Prep your CHANGELOG entry under `## [Unreleased]` before triggering the workflow — the heading-dating step rewrites it in place.

See `docs/releasing.md` for the operator runbook.

## License

MIT
