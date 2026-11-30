/**
 * Run context: declare, write, read (change: flow-context-and-parent-asks).
 * Spec: run-context → "A flow declares its context keys", "Steps declare the
 * keys they write", "Agent nodes write context through `finish`", "Writes
 * become visible when the writing step completes", "Later nodes read context
 * as a default".
 */
import { describe, expect, it } from "vitest";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";
import { validateFlowContent } from "../extensions/flow-engine/tools/flow-validate.js";
import { makeAgent, runFaux, runFauxFlow, scriptFinish, type FauxResponseStep } from "./faux-harness.js";

const flowYaml = (head: string, steps: string) => `name: f\ndescription: d\n${head}steps:\n${steps}`;
const agentStep = (id: string, extra = "", task = "t") => `  - id: ${id}\n    type: agent\n    agent: worker\n    task: "${task}"\n${extra}`;
const diags = (yaml: string) => validateFlowContent(yaml).diagnostics;
const errors = (yaml: string) => diags(yaml).filter((d) => d.severity === "error").map((d) => d.message);
const agents = [makeAgent({ name: "worker", model: "faux/faux-1" })];

// ── 6.1 declaration + validation ────────────────────────────────────────────

describe("context declaration", () => {
  it("Valid declaration: keys with types and defaults load", () => {
    const flow = parseFlowYamlString(flowYaml("context:\n  - name: ticket\n  - name: risk\n    type: number\n    default: 0\n", agentStep("a")), "<t>");
    expect(flow.context).toEqual([{ name: "ticket", type: "string" }, { name: "risk", type: "number", default: 0 }]);
  });

  it("Reserved name: changes is rejected", () => {
    expect(() => parseFlowYamlString(flowYaml("context:\n  - name: changes\n", agentStep("a")), "<t>")).toThrow(/changes.*reserved/);
  });

  it("Default of the wrong type is rejected naming the key", () => {
    expect(() => parseFlowYamlString(flowYaml("context:\n  - name: risk\n    type: number\n    default: high\n", agentStep("a")), "<t>")).toThrow(/risk/);
  });

  it("duplicate names, unknown types and bad identifiers are rejected", () => {
    expect(() => parseFlowYamlString(flowYaml("context:\n  - name: a\n  - name: a\n", agentStep("a")), "<t>")).toThrow(/duplicate/i);
    expect(() => parseFlowYamlString(flowYaml("context:\n  - name: a\n    type: date\n", agentStep("a")), "<t>")).toThrow(/type/);
    expect(() => parseFlowYamlString(flowYaml("context:\n  - name: 1bad\n", agentStep("a")), "<t>")).toThrow(/1bad/);
  });

  it("Undeclared key in writes_context is an error naming key and step", () => {
    const msgs = errors(flowYaml("context:\n  - name: ticket\n", agentStep("a", "    writes_context: [tickt]\n")));
    expect(msgs.some((m) => /tickt/.test(m) && /"a"/.test(m))).toBe(true);
  });

  it("writes_context on a fork is rejected", () => {
    const fork = `  - id: k\n    type: fork\n    question: q\n    options: [x]\n    branches:\n      x: a\n    writes_context: [ticket]\n`;
    expect(() => parseFlowYamlString(flowYaml("context:\n  - name: ticket\n", fork + agentStep("a")), "<t>")).toThrow(/writes_context/);
  });

  it("Fan-out target: writes_context is an error", () => {
    const yaml = flowYaml("context:\n  - name: ticket\n", `  - id: d
    type: code-decision
    multi: true
    branches:
      each: { to: w, for_each: dynamic }
  - id: w
    type: agent
    agent: worker
    task: "\${{item}}"
    writes_context: [ticket]
`);
    expect(errors(yaml).some((m) => /fan-out/i.test(m) && /"w"/.test(m))).toBe(true);
  });

  it("two steps not ordered by blockedBy writing the same key is a warning", () => {
    const yaml = flowYaml("context:\n  - name: ticket\n", agentStep("a", "    writes_context: [ticket]\n") + agentStep("b", "    writes_context: [ticket]\n"));
    const w = diags(yaml).filter((d) => d.severity === "warning" && /ticket/.test(d.message));
    expect(w).toHaveLength(1);
    const ordered = flowYaml("context:\n  - name: ticket\n", agentStep("a", "    writes_context: [ticket]\n") + agentStep("b", "    blockedBy: [a]\n    writes_context: [ticket]\n"));
    expect(diags(ordered).filter((d) => /ticket/.test(d.message))).toEqual([]);
  });

  it("Unknown key: ${{context.tickt}} is a validation error naming key and step", () => {
    const msgs = errors(flowYaml("context:\n  - name: ticket\n", agentStep("a", "", "use ${{context.tickt}}")));
    expect(msgs.some((m) => /tickt/.test(m) && /"a"/.test(m))).toBe(true);
    expect(errors(flowYaml("context:\n  - name: ticket\n", agentStep("a", "", "use ${{context.ticket}} ${{context.changes}}")))).toEqual([]);
  });
});

// ── 6.2–6.5 runtime ─────────────────────────────────────────────────────────

/** Finish with a context write when the task carries @@WRITE k=v (JSON value). */
const writer = (raw: string): FauxResponseStep => {
  const t = raw.replace(/^Task: /, "");
  const m = /@@WRITE (\w+)=(\S+)/.exec(t);
  if (m) return scriptFinish({ status: "complete", summary: `wrote ${m[1]}`, context: { [m[1]]: JSON.parse(m[2]) } });
  return scriptFinish({ status: "complete", summary: `saw [${t}]` });
};

describe("run context at runtime", () => {
  it("Agent writes a key; later steps read it; run.context has it", async () => {
    const flow = parseFlowYamlString(flowYaml("context:\n  - name: ticket\n",
      agentStep("a", "    writes_context: [ticket]\n", "@@WRITE ticket=\\\"ABC-1\\\"") +
      agentStep("b", "    blockedBy: [a]\n", "ticket is ${{context.ticket}}")), "<t>");
    const writes: Array<[string, string, unknown]> = [];
    const r = await runFaux({ flow, agents, responder: writer, onContextWrite: (s, k, v) => writes.push([s, k, v]) });
    expect(r.results.b.summary).toBe("saw [ticket is ABC-1]");
    expect(r.context.ticket).toBe("ABC-1");
    expect(writes).toEqual([["a", "ticket", "ABC-1"]]);
  });

  it("Agent omits a key: it keeps its previous value", async () => {
    const flow = parseFlowYamlString(flowYaml("context:\n  - name: ticket\n",
      agentStep("a", "    writes_context: [ticket]\n", "@@WRITE ticket=\\\"ABC-1\\\"") +
      agentStep("b", "    blockedBy: [a]\n    writes_context: [ticket]\n", "plain") +
      agentStep("c", "    blockedBy: [b]\n", "t=${{context.ticket}}")), "<t>");
    const r = await runFaux({ flow, agents, responder: writer });
    expect(r.results.c.summary).toBe("saw [t=ABC-1]");
  });

  it("Later write wins", async () => {
    const flow = parseFlowYamlString(flowYaml("context:\n  - name: ticket\n",
      agentStep("a", "    writes_context: [ticket]\n", "@@WRITE ticket=\\\"A-1\\\"") +
      agentStep("b", "    blockedBy: [a]\n    writes_context: [ticket]\n", "@@WRITE ticket=\\\"B-2\\\"") +
      agentStep("c", "    blockedBy: [b]\n", "t=${{context.ticket}}")), "<t>");
    const r = await runFaux({ flow, agents, responder: writer });
    expect(r.results.c.summary).toBe("saw [t=B-2]");
  });

  it("Nothing written yet: the declared default, else empty", async () => {
    const flow = parseFlowYamlString(flowYaml("context:\n  - name: risk\n    type: number\n    default: 0\n  - name: owner\n",
      agentStep("a", "", "risk=${{context.risk}} owner=[${{context.owner}}]")), "<t>");
    const r = await runFaux({ flow, agents, responder: writer });
    expect(r.results.a.summary).toBe("saw [risk=0 owner=[]]");
  });

  it("Wrong type: the finish fails, the agent retries, the context is unchanged by the bad value", async () => {
    const flow = parseFlowYamlString(flowYaml("context:\n  - name: risk\n    type: number\n",
      agentStep("a", "    writes_context: [risk]\n", "go")), "<t>");
    let turn = 0;
    const r = await runFaux({
      flow, agents, maxTurns: 8,
      responder: (_t, _m, ctx) => {
        turn++;
        const last = ctx?.messages?.[ctx.messages.length - 1];
        if (last?.role === "toolResult" && last.isError) return scriptFinish({ status: "complete", summary: "fixed", context: { risk: 3 } });
        return fauxAssistantMessage([fauxToolCall("finish", { status: "complete", summary: "bad", files: [], context: { risk: "high" } })]);
      },
    });
    expect(turn).toBeGreaterThanOrEqual(2);
    expect(r.context.risk).toBe(3);
  });

  it("Failed step: a step ending in error writes nothing", async () => {
    const flow = parseFlowYamlString(flowYaml("context:\n  - name: ticket\n",
      agentStep("a", "    writes_context: [ticket]\n    on_error: b\n", "go") + agentStep("b", "", "t=[${{context.ticket}}]")), "<t>");
    const r = await runFaux({
      flow, agents,
      responder: (raw) => {
        const t = raw.replace(/^Task: /, "");
        return /^go/.test(t)
          ? scriptFinish({ status: "error", summary: "failed", context: { ticket: "X" } })
          : scriptFinish({ status: "complete", summary: `saw [${t}]` });
      },
    });
    expect(r.context.ticket).toBeUndefined();
    expect(r.results.b.summary).toBe("saw [t=[]]");
  });

  it("a whole-value code input of one ${{context.KEY}} is delivered in its declared type", async () => {
    const flow = parseFlowYamlString(flowYaml("context:\n  - name: risk\n    type: number\n    default: 7\n",
      `  - id: c\n    type: code\n    inputs:\n      risk: "\${{context.risk}}"\n    outputs:\n      - name: kind\n`), "<t>");
    const r = await runFauxFlow({
      flow, agents, responder: writer,
      codeHandlers: { c: "export default async function (input) { return { kind: typeof input.risk }; }" },
    });
    expect(r.results.c.outputs.kind).toBe("number");
  });
});

describe("flow:context event", () => {
  it("each applied write is emitted with run id, step, key and value", async () => {
    const { EventEmitObserver } = await import("../extensions/flow-engine/flow-tui.js");
    const emitted: Array<[string, any]> = [];
    const pi: any = { events: { emit: (ch: string, d: any) => emitted.push([ch, d]), on: () => undefined }, appendEntry: () => undefined };
    const obs = new EventEmitObserver(pi);
    obs.onFlowStarted("run-1", "f", { name: "f", description: "d", steps: [], source: "" } as any, "t");
    obs.onContextWrite("a", "ticket", "ABC-1");
    expect(emitted.find(([ch]) => ch === "flow:context")?.[1]).toMatchObject({ runId: "run-1", stepId: "a", key: "ticket", value: "ABC-1" });
  });
});
