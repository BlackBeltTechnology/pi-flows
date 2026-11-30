/**
 * Ask switch (change: flow-context-and-parent-asks).
 * Spec: flow-parent-questions → "Agent and fork steps have an ask switch",
 * "Forks resolve by a fixed fallback when no answer can come" (validation).
 */
import { describe, expect, it } from "vitest";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";
import { validateFlowContent } from "../extensions/flow-engine/tools/flow-validate.js";
import { effectiveAsk } from "../extensions/flow-engine/flow-execution.js";

const flowYaml = (head: string, steps: string) => `name: f\ndescription: d\n${head}steps:\n${steps}`;
const agentStep = (extra = "") => `  - id: a\n    type: agent\n    agent: worker\n    task: t\n${extra}`;
const decisionStep = (extra = "") => `  - id: d\n    type: agent-decision\n    task: t\n    branches:\n      x: a\n      y: a\n${extra}`;
const forkStep = (extra = "") => `  - id: k\n    type: fork\n    question: q\n    options: [x, y]\n    branches:\n      x: a\n      y: a\n${extra}`;
const codeStep = (extra = "") => `  - id: c\n    type: code\n${extra}`;

const errors = (yaml: string) => validateFlowContent(yaml).diagnostics.filter((d) => d.severity === "error").map((d) => d.message);

describe("ask switch: parsing and validation", () => {
  it("accepts booleans on agent, agent-decision, fork and flow level", () => {
    const flow = parseFlowYamlString(flowYaml("ask: false\n", agentStep("    ask: true\n") + decisionStep("    ask: true\n") + forkStep("    ask: false\n    ask_default: x\n")), "<t>");
    expect(flow.ask).toBe(false);
    expect(flow.steps.map((s) => (s as { ask?: boolean }).ask)).toEqual([true, true, false]);
  });

  it("Invalid value: a non-boolean ask is rejected naming the step", () => {
    expect(() => parseFlowYamlString(flowYaml("", agentStep("    ask: sometimes\n")), "<t>")).toThrow(/"a".*ask.*true.*false/);
    expect(() => parseFlowYamlString(flowYaml("ask: decide\n", agentStep()), "<t>")).toThrow(/ask.*true.*false/);
  });

  it("Ask on a code step is rejected", () => {
    expect(() => parseFlowYamlString(flowYaml("", codeStep("    ask: false\n")), "<t>")).toThrow(/"c".*ctx\.parent\.ask/);
  });

  it("Never-asking fork without a fallback is a validation error", () => {
    const msgs = errors(flowYaml("", agentStep() + forkStep("    ask: false\n")));
    expect(msgs.some((m) => /"k"/.test(m) && /ask: false/.test(m))).toBe(true);
  });

  it("a never-asking fork with ask_default, a decider agent, or on_error is valid", () => {
    for (const extra of ["    ask: false\n    ask_default: x\n", "    ask: false\n    agent: decider\n", "    ask: false\n    on_error: a\n"]) {
      expect(errors(flowYaml("", forkStep(extra) + agentStep())), extra).toEqual([]);
    }
  });

  it("ask_default alone (no ask_timeout_s) is accepted as the fork's fallback", () => {
    const flow = parseFlowYamlString(flowYaml("", agentStep() + forkStep("    ask_default: y\n")), "<t>");
    expect((flow.steps[1] as { ask_default?: string }).ask_default).toBe("y");
  });
});

describe("effectiveAsk", () => {
  const flow = (head: string, steps: string) => parseFlowYamlString(flowYaml(head, steps), "<t>");
  const step = (f: ReturnType<typeof flow>, id: string) => f.steps.find((s) => s.id === id)!;

  it("type defaults: agent and fork true, agent-decision false", () => {
    const f = flow("", agentStep() + decisionStep() + forkStep());
    expect(effectiveAsk(step(f, "a"), f)).toBe(true);
    expect(effectiveAsk(step(f, "k"), f)).toBe(true);
    expect(effectiveAsk(step(f, "d"), f)).toBe(false);
  });

  it("Flow default applies", () => {
    const f = flow("ask: false\n", agentStep() + forkStep("    ask_default: x\n"));
    expect(effectiveAsk(step(f, "a"), f)).toBe(false);
    expect(effectiveAsk(step(f, "k"), f)).toBe(false);
  });

  it("Step overrides the flow default", () => {
    const f = flow("ask: false\n", agentStep() + forkStep("    ask: true\n"));
    expect(effectiveAsk(step(f, "k"), f)).toBe(true);
    const g = flow("ask: true\n", decisionStep("    ask: false\n"));
    expect(effectiveAsk(step(g, "d"), g)).toBe(false);
  });

  it("flow default true turns decision steps on", () => {
    const f = flow("ask: true\n", decisionStep());
    expect(effectiveAsk(step(f, "d"), f)).toBe(true);
  });
});
