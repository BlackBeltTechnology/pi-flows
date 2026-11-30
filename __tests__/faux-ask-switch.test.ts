/**
 * Ask switch at runtime (change: flow-context-and-parent-asks).
 * Spec: flow-parent-questions → "The ask switch adds or removes the agent's
 * `ask_parent` tool", "`ask_parent` opens a question and waits for the answer"
 * (fork deciders excluded); faux-model-testing → "Switch off".
 */
import { describe, expect, it } from "vitest";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";
import { makeAgent, runFauxFlow, scriptAskParent, scriptFinish, type FauxResponseStep } from "./faux-harness.js";

const DECISION = /Branches \(call finish|You did not call/;
const agents = [makeAgent({ name: "worker", model: "faux/faux-1" }), makeAgent({ name: "decider", model: "faux/faux-1" })];

/** First turn: ask the parent (marker @@ASK); after a tool result: finish echoing it. */
function asking(pick = "x") {
  return (t: string, _m: unknown, ctx?: any): FauxResponseStep => {
    const last = ctx?.messages?.[ctx.messages.length - 1];
    if (last?.role === "toolResult") {
      const got = (last.content ?? []).map((b: any) => b.text ?? "").join("");
      const res = `${last.isError ? "ERR" : "GOT"}:${got}`;
      return DECISION.test(t)
        ? scriptFinish({ status: "complete", summary: res, branch: pick })
        : scriptFinish({ status: "complete", summary: res });
    }
    if (/@@ASK/.test(t)) return scriptAskParent({ question: "Q?" });
    return DECISION.test(t)
      ? scriptFinish({ status: "complete", summary: "decided", branch: pick })
      : scriptFinish({ status: "complete", summary: "plain" });
  };
}

const oneAgent = (extra = "", head = "") => parseFlowYamlString(
  `name: a\ndescription: d\n${head}steps:\n  - id: s\n    type: agent\n    agent: worker\n    task: "@@ASK"\n${extra}`, "<t>");

describe("ask switch on agent steps", () => {
  it("Switch on: the agent has ask_parent and gets the answer", async () => {
    const asked: string[] = [];
    const run = await runFauxFlow({ flow: oneAgent("    ask: true\n"), agents, responder: asking(), parent: (q) => { asked.push(q.question); return { answer: "yes" }; } });
    expect(asked).toEqual(["Q?"]);
    expect(run.results.s.summary).toBe("GOT:yes");
  });

  it("Switch off: ask_parent is not a tool and the parent is never called", async () => {
    let called = 0;
    const run = await runFauxFlow({ flow: oneAgent("    ask: false\n"), agents, responder: asking(), parent: () => { called++; return { answer: "yes" }; } });
    expect(called).toBe(0);
    expect(run.questions).toEqual([]);
    expect(run.results.s.summary).toMatch(/^ERR:/);
  });

  it("Flow default ask: false switches agent steps off", async () => {
    let called = 0;
    const run = await runFauxFlow({ flow: oneAgent("", "ask: false\n"), agents, responder: asking(), parent: () => { called++; return { answer: "yes" }; } });
    expect(called).toBe(0);
    expect(run.results.s.summary).toMatch(/^ERR:/);
  });
});

const decisionFlow = (extra = "") => parseFlowYamlString(`name: d
description: d
steps:
  - id: d
    type: agent-decision
    agent: decider
    task: "@@ASK decide"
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

describe("ask switch on agent-decision steps", () => {
  it("default off: the decision agent has no ask_parent", async () => {
    let called = 0;
    const run = await runFauxFlow({ flow: decisionFlow(), agents, responder: asking("x"), parent: () => { called++; return { answer: "yes" }; } });
    expect(called).toBe(0);
    expect(run.results.a.status).toBe("complete");
  });

  it("Decision step opts in: ask: true gives the decision agent ask_parent", async () => {
    const asked: string[] = [];
    const run = await runFauxFlow({ flow: decisionFlow("    ask: true\n"), agents, responder: asking("y"), parent: (q) => { asked.push(q.stepId); return { answer: "go" }; } });
    expect(asked).toEqual(["d"]);
    expect(run.results.b.status).toBe("complete");
  });
});

describe("fork deciders never ask", () => {
  it("Fork deciders excluded: a delegated decider has no ask_parent, whatever the switch says", async () => {
    const flow = parseFlowYamlString(`name: f
description: d
ask: true
steps:
  - id: k
    type: fork
    question: "Q"
    options: [x, y]
    agent: decider
    task: "@@ASK pick"
    branches:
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
    const kinds: string[] = [];
    const run = await runFauxFlow({
      flow, agents, responder: asking("y"),
      parent: (q) => { kinds.push(q.kind); return q.kind === "fork" ? { decide: true } : { answer: "nope" }; },
    });
    expect(kinds).toEqual(["fork"]);
    expect(run.results.b.status).toBe("complete");
  });
});
