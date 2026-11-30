/**
 * Fork fallback (change: flow-context-and-parent-asks).
 * Spec: flow-parent-questions → "Forks resolve by a fixed fallback when no
 * answer can come", "Detached runs open no questions"; decision-routing →
 * "Detached fork without a fallback source".
 */
import { describe, expect, it } from "vitest";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";
import { makeAgent, runFauxFlow, scriptFinish, type FauxResponseStep } from "./faux-harness.js";

const DECISION = /Branches \(call finish|You did not call/;
const agents = [makeAgent({ name: "worker", model: "faux/faux-1" }), makeAgent({ name: "decider", model: "faux/faux-1" })];
const respond = (pick = "y") => (t: string): FauxResponseStep =>
  DECISION.test(t)
    ? scriptFinish({ status: "complete", summary: "decided", branch: pick })
    : scriptFinish({ status: "complete", summary: "done" });

const FORK = (extra = "") => parseFlowYamlString(`name: f
description: d
steps:
  - id: k
    type: fork
    question: "Q"
    options: [x, y]
${extra}    branches:
      x: a
      y: b
  - id: a
    type: agent
    agent: worker
    task: "@@A"
  - id: b
    type: agent
    agent: worker
    task: "@@B"
`, "<t>");

const ran = (run: { results: Record<string, { status: string }> }, id: string) => run.results[id]?.status === "complete";

describe("fork fallback", () => {
  it("Fork with ask false and a decider: no question, the decider picks", async () => {
    let called = 0;
    const run = await runFauxFlow({ flow: FORK("    ask: false\n    agent: decider\n"), agents, responder: respond("y"), parent: () => { called++; return { answer: "x" }; } });
    expect(called).toBe(0);
    expect(ran(run, "b")).toBe(true);
    expect(ran(run, "a")).toBe(false);
  });

  it("Detached fork with a default takes ask_default", async () => {
    const run = await runFauxFlow({ flow: FORK("    ask_default: y\n"), agents, responder: respond("x") });
    expect(run.questions).toEqual([]);
    expect(ran(run, "b")).toBe(true);
    expect(ran(run, "a")).toBe(false);
  });

  it("ask_default wins over the decider", async () => {
    const run = await runFauxFlow({ flow: FORK("    ask_default: x\n    agent: decider\n"), agents, responder: respond("y") });
    expect(ran(run, "a")).toBe(true);
  });

  it("Detached fork with a decider and no default: the decider chain picks", async () => {
    const run = await runFauxFlow({ flow: FORK("    agent: decider\n"), agents, responder: respond("y") });
    expect(ran(run, "b")).toBe(true);
  });

  it("Nothing to fall back on: the run hard-fails naming the fork, no branch runs", async () => {
    const run = await runFauxFlow({ flow: FORK(), agents, responder: respond() });
    expect(ran(run, "a")).toBe(false);
    expect(ran(run, "b")).toBe(false);
    expect(run.status).toBe("error");
    expect(run.results.k.summary).toMatch(/Fork "k" got no answer/);
  });

  it("A timed-out attached question without a default falls back to the decider", async () => {
    const run = await runFauxFlow({ flow: FORK("    agent: decider\n"), agents, responder: respond("y"), parent: () => "timeout" });
    expect(run.questions[0].closed).toMatchObject({ via: "timeout" });
    expect(ran(run, "b")).toBe(true);
  });
});
