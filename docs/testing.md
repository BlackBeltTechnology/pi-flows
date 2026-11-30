# Testing pi-flows with the Faux Model

> Contributor reference for the faux-model flow test infrastructure. The harness lives at [`__tests__/faux-harness.ts`](../__tests__/faux-harness.ts); the capability contract is [`openspec/specs/faux-model-testing/spec.md`](../openspec/specs/faux-model-testing/spec.md). For the execution model these tests exercise, see [architecture.md](./architecture.md).

## Purpose

The faux-model tests drive the **real** `spawnAgent` / `runFlow` code paths against a scripted, zero-network "faux" provider from `@earendil-works/pi-ai`. There is no LLM, no credentials, and no network — every provider response is something the test queued up front, so runs are fully deterministic.

This means the tests catch **engine and orchestration behaviour**:

- the tool guard (authorized vs. unauthorized tool dispatch),
- the finish latch and first-correct-wins semantics,
- the stop-gate retry bound,
- abort wiring (abort mid-stream),
- failure routing (soft `node-failure-model` on `status: "error"`, hard on exhausted provider errors),
- multi-step output wiring (`${{result.<step>.<out>}}`),
- parallel fan-in scheduling, code / code-decision routing, branch exclusivity,
- and agent-decision loops (backward edges + `max_iterations`).

They do **not** catch anything about real model judgment or prompt quality. The faux provider returns exactly what you script — it never reasons, never echoes, and never validates that a prompt is good. If you need to know whether a prompt produces sensible output, that is out of scope for these tests.

## The Faux Provider Model

```mermaid
graph LR
  Q["queued responses<br/>(setResponses)"] -->|shift one per call| S["stream()"]
  S --> M{response kind}
  M -->|fixed message| FM["assistant message<br/>(text / tool-call)"]
  M -->|factory fn| FF["(context, options,<br/>state, model) => message"]
```

You queue an ordered list of responses. **Each `stream()` call shifts exactly one** off the front. A queued response is either:

1. a **fixed assistant message** (text, thinking, or tool-call blocks), or
2. a **factory function** `(context, options, state, model) => message` that computes its response from the live call context.

There is **no built-in echo** — if a test wants to observe a value flowing through the system, it must script a response that explicitly includes that value (see the wiring example below).

## Harness API

All faux-provider knowledge is confined to `faux-harness.ts`. Suites speak only in the harness verbs below.

### Scripting verbs

| Verb | Signature | Produces |
|---|---|---|
| `scriptFinish` | `(args: FinishArgs, finishToolName = "finish")` | a single schema-valid `finish` tool call |
| `scriptToolThenFinish` | `(toolName, toolArgs, finishArgs: FinishArgs, finishToolName = "finish")` | a two-turn sequence: tool call, then finish |
| `scriptError` | `(message: string)` | a provider-level error response (`stopReason: "error"`) — drives soft-fail routing |
| `scriptSlowText` | `(text: string)` | a long text block that streams slowly (for abort-mid-stream tests) |
| `scriptAskParent` | `(args: { question, options?, multiSelect?, allowCustom?, timeout_s?, default?, context? })` | a turn calling `ask_parent` — needs a parent-attached run (pass `parent`); read the answer in the next turn through the responder's `context` argument |

### Helpers

| Helper | Signature | Purpose |
|---|---|---|
| `makeAgent` | `(partial: Partial<AgentConfig> = {})` | minimal `AgentConfig` with sensible defaults; override via `partial` |
| `makeFauxRegistry` | `(faux)` | a `modelRegistry` stub backed by the faux models |
| `registerFauxOnRuntime` | `(options)` | a real `ModelRuntime` with an in-memory-only faux provider |
| `lastUserText` | `(context)` | the text of the last user message in a faux stream context (used inside responders) |

### `FinishArgs`

```ts
interface FinishArgs {
  status: "complete" | "error" | "blocked";
  summary: string;
  branch?: string;            // decision branch — only under decisionBranches
  [key: string]: unknown;     // declared typed outputs (any JSON type)
}
```

For the happy path, the finish must be **schema-valid** — `status` and `summary` are required. Omitting them simulates a malformed finish that the guard rejects (used in the retry/latch test). Extra keys map to the agent's declared typed outputs.

### `spawnFaux` — single-agent loop

```ts
spawnFaux(options: SpawnFauxOptions): Promise<{ result; faux; finishToolName }>
```

Runs the real `spawnAgent` loop against a scripted faux provider, registering the faux api for the duration of the call and unregistering it afterwards (no leaked provider state).

`SpawnFauxOptions`:

| Field | Type | Notes |
|---|---|---|
| `agent` | `Partial<AgentConfig>` | merged over `makeAgent` defaults |
| `task` | `string` | defaults to `"do the thing"` |
| `responses` | `FauxResponseStep[]` | **required** — the queued responses |
| `signal` | `AbortSignal` | for abort-mid-stream tests |
| `modelApi` | `string` | faux model `api`; set `"anthropic-messages"` to exercise the Anthropic provider path (tool names stay unprefixed) |
| `modelId` | `string` | default `"faux-1"` |
| `tokensPerSecond` | `number` | streaming rate; low values make abort deterministic |
| `cwd` | `string` | defaults to `process.cwd()` |
| `extraCustomTools` | `any[]` | extra `ToolDefinition`s for the agent session |
| `extraAgentExtensions` | `ExtensionFactory[]` | extra agent extension factories |
| `onToolCall` / `onToolResult` | callbacks | observe tool calls/results as reported to callers |

The returned `finishToolName` is always `finish`, the tool name the agent uses to finish.

### `runFaux` — multi-agent DAG

```ts
runFaux(options: RunFauxOptions): Promise<FauxRunResult>
```

Runs the real `runFlow` DAG executor. One faux api/model backs every agent; a **responder** selects each turn's response by inspecting the dispatched task (never queue order).

`RunFauxOptions`: `flow`, `agents`, `responder: (taskText, model, context?) => FauxResponseStep`, `cwd?`, `maxTurns?` (default 24, covers retries), `signal?`, plus:

| Field | Type | Notes |
|---|---|---|
| `parent` | `FauxParent` | scripted parent session (see [The faux parent](#the-faux-parent)). Set → the run is parent-attached; unset → detached |
| `onContextWrite` | `(stepId, key, value) => void` | observe applied run-context writes |
| `contextValueMaxBytes` | `number` | `flows.contextValueMaxBytes` for the run (default 65536) |
| `questionContextMaxBytes` | `number` | `flows.questionContextMaxBytes` for the run (default 8192) |

The responder's third argument `context` is the provider context of the turn (its `messages`). After a `scriptAskParent` turn, the next turn sees the `ask_parent` result as the last message:

```ts
responder: (taskText, model, context) => {
  const last = context?.messages?.at(-1);
  return last?.role === "toolResult"
    ? scriptFinish({ status: "complete", summary: "asked" })
    : scriptAskParent({ question: "Rename the file?", options: ["yes", "no"], context: { file: "src/a.ts" } });
}
```

Both runners return a `FauxRunResult` — the `FlowResult` plus what the run asked, told and wrote:

```ts
type FauxRunResult = FlowResult & {
  questions: FauxQuestion[];                  // every question, with its context block and `closed`
  tells:     { stepId: string; text: string }[];  // ctx.parent.tell messages from code nodes
  context:   Record<string, unknown>;         // final run context (declared keys + `changes` once recorded)
};
```

### `runFauxFlow` — full integration

```ts
runFauxFlow(options: RunFauxFlowOptions): Promise<FauxRunResult>
```

Extends `runFaux` for large DAGs that mix agents with code nodes, forks, and loops. Adds:

| Field | Type | Notes |
|---|---|---|
| `codeHandlers` | `Record<stepId, string>` | source for `code` / `code-decision` steps; each is written to a temp `.mjs` file and wired into the step's `target:`. Source must `export default async function handler(input, ctx)` |
| `onAgentStarted` / `onAgentComplete` | callbacks | observe step lifecycle (e.g. tally loop re-entries) |
| `responder`, `parent`, `maxTurns`, … | inherited | `maxTurns` default here is 48 |

### The faux parent

```ts
type FauxParent = (q: FauxQuestion) => FauxParentReply | Promise<FauxParentReply>;

type FauxParentReply =
  | { answer: string | string[]; notes?: string }   // reply
  | { decide: true; notes?: string }                // delegate a fork to its decider
  | "timeout"                                       // close as timed out, with its default — no real waiting
  | "cancel"                                        // close as cancelled
  | undefined;                                      // leave the question open

type FauxQuestion = OpenQuestion & { closed?: QuestionResult };
```

The parent is called once per opened question — from forks, `ask_parent`, extension prompts and code nodes' `ctx.parent.ask`. A `FauxQuestion` is the open question (`question_id`, `runId`, `stepId`, `agent`, `item?`, `kind`, `question`, `options?`, `multiSelect?`, `allowCustom?`, `canDecide?`, `timeoutS?`, `default?`, `context?`) plus `closed?`, how it closed. With `parent` the run is parent-attached; without it the run is detached, so forks use their [fallback](flows.md#fork-fallback) (`ask_default` → decider → error) and code-node asks resolve `no-parent`.

> **Breaking: `isAutonomous`, `askUser` and `forkAnswers` are removed.** Script forks through `parent` instead:
>
> ```ts
> // before
> forkAnswers: { ship: "yes" }
> // after
> parent: (q) => (q.stepId === "ship" ? { answer: "yes" } : undefined)
> ```
>
> A test that relied on a detached fork taking its first option must now declare `ask_default` or a decider on the fork, or pass `parent`.

## Testing production wiring

The faux runners (`spawnFaux`, `runFaux`, and `runFauxFlow`) pass `modelRuntime` directly to the engine, so they cannot catch production wiring bugs between `session_start` and spawned sessions. For those tests, use `makeParentSession()`, `fakeExtensionHost()`, `writeFlowFixture()`, and `agentMd()` from [`__tests__/helpers/parent-session.ts`](../__tests__/helpers/parent-session.ts). These fixtures drive the real extension event path with a real `ModelRegistry` around an in-memory-only provider.

```ts
import { activate } from "../extensions/flow-engine/index.js";
import { scriptFinish } from "./faux-harness.js";
import { makeParentSession, fakeExtensionHost, writeFlowFixture, agentMd } from "./helpers/parent-session.js";
const parent = await makeParentSession();
parent.faux.setResponses([scriptFinish({ status: "complete", summary: "ok" })]);
const host = fakeExtensionHost();
activate(host.pi);
const dirs = writeFlowFixture({ "demo/one": flowYaml }, { worker: agentMd("worker", "rtprov/m1") });
await host.emit("flow:register-agents-dir", { dir: dirs.agentsDir });
await host.emit("flow:register-flows-dir", { dir: dirs.flowsDir });
await host.fire("session_start", parent.ctx);
const done = host.next("flow:complete");
await host.emit("flow:run", { flowName: "demo:one", task: "go" });
const result = await done;
```

## The Responder Pattern

For multi-agent flows, you do not queue responses one-per-step. Instead you supply a **responder** that selects a response by a **stable discriminator** — the dispatched task text (`lastUserText(context)`) or the resolving model id — never by queue order. The harness queues `maxTurns` copies of a factory that delegates to your responder, so order is irrelevant and concurrent/looping steps stay deterministic.

```ts
responder: (taskText, model) => {
  if (/INTAKE/.test(taskText))  return scriptFinish({ status: "complete", summary: "intake", topic: "WIDGETS" });
  if (/RESEARCH/.test(taskText)) return scriptFinish({ status: "complete", summary: "researched" });
  return scriptFinish({ status: "complete", summary: "default" });
}
```

Routing on content (not call count) is what makes parallel fan-in and loop re-entry tests robust.

## Two Gotchas

**1. The faux provider must be registered into pi-coding-agent's *nested* pi-ai.**
`@earendil-works/pi-coding-agent` bundles its own nested copy of `@earendil-works/pi-ai`, and the api-provider registry is module-scoped. The harness resolves that exact nested `pi-ai/compat.js` via a filesystem walk-up and registers the faux provider there — the same instance `createAgentSession` resolves streams through. A contributor who imports `pi-ai` directly hits a *different* registry and every session fails with **"No API provider registered"**. Always go through the harness.

**2. The finish tool is always `finish`, regardless of the model's `api`.**
Pass `modelApi: "anthropic-messages"` to `spawnFaux` to exercise the Anthropic provider path. pi-flows applies no `mcp__flows__` prefix, and the returned `finishToolName` remains `finish`.

## Worked Examples

### (a) A single `spawnFaux` finish test

```ts
import { describe, it, expect } from "vitest";
import { spawnFaux, scriptFinish } from "./faux-harness.js";

describe("faux spawnAgent — finish happy path", () => {
  it("a schema-valid finish yields success with wired output", async () => {
    const { result } = await spawnFaux({
      responses: [
        scriptFinish({
          status: "complete",
          summary: "did the thing",
        }),
      ],
    });

    expect(result.success).toBe(true);
    expect(result.result.status).toBe("complete");
    expect(result.finishParams?.summary).toBe("did the thing");
  });
});
```

### (b) A `runFaux` multi-step wiring test

```ts
import { describe, it, expect } from "vitest";
import { runFaux, makeAgent, scriptFinish } from "./faux-harness.js";
import type { FlowConfig } from "../extensions/flow-engine/types.js";

describe("faux runFlow — multi-step output wiring", () => {
  it("a downstream step receives an upstream agent's declared output", async () => {
    const flow: FlowConfig = {
      name: "wiring",
      description: "two-step wiring",
      source: "<faux>",
      steps: [
        { stepType: "agent", id: "producer", agent: "producer", task: "produce a widget id" },
        { stepType: "agent", id: "consumer", agent: "consumer",
          task: "consume ${{result.producer.out}}", blockedBy: ["producer"] },
      ],
    };

    const agents = [
      makeAgent({ name: "producer", model: "faux/faux-1", outputs: [{ name: "out" }] }),
      makeAgent({ name: "consumer", model: "faux/faux-1" }),
    ];

    const result = await runFaux({
      flow,
      agents,
      responder: (taskText) =>
        /produce/.test(taskText)
          ? scriptFinish({ status: "complete", summary: "produced", out: "WIDGET-42" })
          : scriptFinish({ status: "complete", summary: `received: ${taskText}` }),
    });

    expect(result.results.producer.outputs.out).toBe("WIDGET-42");
    expect(result.results.consumer.summary).toContain("WIDGET-42");
  });
});
```

The full-integration pattern (fan-in, code nodes, code-decision routing, and a verify loop) lives in [`__tests__/faux-flow-integration.test.ts`](../__tests__/faux-flow-integration.test.ts).

## Testing your flows

A full test of a flow with a run-context write and a fork, answered by a scripted parent. It asserts the branch taken, the question's context block and the final run context.

```ts
import { describe, it, expect } from "vitest";
import { runFaux, makeAgent, scriptFinish, parseFlowYamlString } from "@blackbelt-technology/pi-flows/testing";

const flow = parseFlowYamlString(`name: ship
description: Review, then ask whether to ship
context:
  - name: ticket
steps:
  - id: review
    type: agent
    agent: worker
    task: "REVIEW \${{task}}"
    writes_context: [ticket]
  - id: ship
    type: fork
    blockedBy: [review]
    question: "Ship \${{context.ticket}}?"
    options: [yes, no]
    branches:
      yes: deploy
      no: hold
  - id: deploy
    type: agent
    agent: worker
    task: "DEPLOY \${{context.ticket}}"
  - id: hold
    type: agent
    agent: worker
    task: "HOLD"
`, "<test>");

describe("ship flow", () => {
  it("asks the parent with the review in context and takes the chosen branch", async () => {
    const run = await runFaux({
      flow,
      agents: [makeAgent({ name: "worker", model: "faux/faux-1" })],
      responder: (taskText) =>
        /REVIEW/.test(taskText)
          ? scriptFinish({ status: "complete", summary: "2 findings", context: { ticket: "ABC-1" } })
          : scriptFinish({ status: "complete", summary: taskText }),
      parent: (q) => (q.stepId === "ship" ? { answer: "yes", notes: "looks fine" } : undefined),
    });

    // The branch the parent chose ran; the other was skipped.
    expect(run.forks.ship.answer).toBe("yes");
    expect(run.results.deploy.summary).toContain("DEPLOY ABC-1");
    expect(run.results.hold.status).toBe("skipped");

    // The question carried the context block.
    expect(run.questions).toHaveLength(1);
    expect(run.questions[0].question).toBe("Ship ABC-1?");
    expect(run.questions[0].context).toMatchObject({
      flow: "ship",
      step: "ship",
      values: { ticket: "ABC-1" },
      upstream: { review: "2 findings" },
    });
    expect(run.questions[0].closed).toMatchObject({ via: "reply", answer: "yes" });

    // The final run context.
    expect(run.context.ticket).toBe("ABC-1");
    expect(run.context.changes ?? []).toEqual([]);   // no edit/write tool calls
  });
});
```

In-repo suites import the same names from `./faux-harness.js`.

## Robust Loop Assertions

The `${{loop.<id>.iteration}}` counter timing is an **engine-internal detail**. Assert *invariants*, not exact counts:

- **re-entry happened** — e.g. the looped step ran ≥ 2 times,
- **termination within the cap** — the run count is bounded by `max_iterations`,
- **the exit branch was reached** — the forward target completed.

Pinning an exact iteration count couples the test to engine internals and makes it brittle.

## How to Run

```sh
npm test                                   # full Vitest suite
npx vitest run __tests__/faux-*.test.ts    # just the faux-model tests
```

## Using the harness from a downstream package

The harness is **shipped** — it is part of the published package and importable as
`@blackbelt-technology/pi-flows/testing`. Downstream consumers do not need deep imports
and do not need to live inside the pi-flows repo.

The harness body lives in [`extensions/flow-engine/testing.ts`](../extensions/flow-engine/testing.ts);
the in-repo [`__tests__/faux-harness.ts`](../__tests__/faux-harness.ts) is now a thin re-export of it.
So in-repo suites keep importing from `./faux-harness.js`, while downstream consumers import from
`@blackbelt-technology/pi-flows/testing`. The public surface intentionally re-exports the faux
runners (`runFauxFlow`, `spawnFaux`, `runFaux`), the scripting verbs (`scriptFinish`,
`scriptToolThenFinish`, `scriptAskParent`, `scriptError`, `scriptSlowText`), the faux-parent types
(`FauxParent`, `FauxParentReply`, `FauxQuestion`, `FauxTell`, `FauxRunResult`), and the helpers (`makeAgent`,
`lastUserText`, `parseFlowYamlString`) — it does **not** export the engine entrypoints
`runFlow` / `spawnAgent`, which the faux runners wrap.

```ts
import { describe, it, expect } from "vitest";
import {
  spawnFaux,
  scriptFinish,
  parseFlowYamlString,
  runFaux,
} from "@blackbelt-technology/pi-flows/testing";

describe("my flow — finish happy path", () => {
  it("a schema-valid finish yields success", async () => {
    const { result } = await spawnFaux({
      responses: [scriptFinish({ status: "complete", summary: "did the thing" })],
    });

    expect(result.success).toBe(true);
    expect(result.result.status).toBe("complete");
  });

  it("a two-step flow wires an upstream agent's declared output", async () => {
    // YAML steps use `type:` (e.g. `type: agent`), not the internal `stepType:`.
    const flow = parseFlowYamlString(
      `name: wiring
description: two-step wiring
steps:
  - type: agent
    id: producer
    agent: producer
    task: produce a widget id
  - type: agent
    id: consumer
    agent: consumer
    blockedBy: [producer]
    task: consume \${{result.producer.out}}
`,
      "<downstream>",
    );

    const result = await runFaux({
      flow,
      agents: [
        { name: "producer", model: "faux/faux-1", outputs: [{ name: "out" }] },
        { name: "consumer", model: "faux/faux-1" },
      ],
      responder: (taskText) =>
        /produce/.test(taskText)
          ? scriptFinish({ status: "complete", summary: "produced", out: "WIDGET-42" })
          : scriptFinish({ status: "complete", summary: `received: ${taskText}` }),
    });

    // Typed agent outputs live under `.outputs`.
    expect(result.results.producer.outputs.out).toBe("WIDGET-42");
    expect(result.results.consumer.summary).toContain("WIDGET-42");
  });
});
```

**TypeScript-loader constraint.** The subpath entry is a `.ts` file, so the consumer must run
tests under a TypeScript-aware runner (vitest works). This is the same constraint as the root
`@blackbelt-technology/pi-flows` export — the `.ts` entry needs a TS-aware loader.

**Install-layout support.** This works under both npm (version-pinned nested layout) and pnpm
(symlink layout) because the harness anchors faux-provider registration to pi-coding-agent's real
install location — it follows the dependency edge rather than walking up directories.
