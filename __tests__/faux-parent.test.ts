/**
 * Faux parent in the test kit (change: flow-context-and-parent-asks).
 * Spec: faux-model-testing → "Faux runs can attach a scripted parent",
 * "Faux agents can script `ask_parent` calls", "Faux runs report questions,
 * messages and run context".
 */
import { describe, expect, it } from "vitest";
import { FlowMailbox } from "../extensions/flow-engine/flow-mailbox.js";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";
import {
  makeAgent, runFauxFlow, scriptAskParent, scriptFinish, type FauxResponseStep,
} from "./faux-harness.js";

const DECISION = /Branches \(call finish|You did not call/;

/** Workers finish with their task marker; decision turns pick `pick`. */
const respond = (pick = "fix") => (t: string): FauxResponseStep =>
  DECISION.test(t)
    ? scriptFinish({ status: "complete", summary: "decided", branch: pick })
    : scriptFinish({ status: "complete", summary: `${/@@([A-Z]+)/.exec(t)?.[1] ?? "?"} done` });

const SHIP = (forkExtra = "") => parseFlowYamlString(`name: ship
description: d
steps:
  - id: ship
    type: fork
    question: "Ship it?"
    options: [fix, skip]
${forkExtra}    branches:
      fix: fixer
      skip: skipper
  - id: fixer
    type: agent
    agent: worker
    task: "@@FIX"
  - id: skipper
    type: agent
    agent: worker
    task: "@@SKIP"
`, "<faux>");

const agents = [makeAgent({ name: "worker", model: "faux/faux-1" }), makeAgent({ name: "decider", model: "faux/faux-1" })];

describe("FlowMailbox.closeQuestion (test hook)", () => {
  it("closes an open question as timed out with its default, without a timer", async () => {
    const mb = new FlowMailbox();
    mb.startRun("r1", "f");
    let id = "";
    const mb2 = new FlowMailbox({ onQuestion: (q) => { id = q.question_id; } });
    mb2.startRun("r1", "f");
    const p = mb2.ask("r1", { stepId: "s", agent: "a", kind: "agent", question: "q?", timeoutS: 3600, default: "skip" });
    expect(mb2.closeQuestion(id, "timeout")).toBe(true);
    await expect(p).resolves.toEqual({ via: "timeout", answer: "skip" });
    expect(mb2.closeQuestion(id, "cancel")).toBe(false);
    mb.dispose();
  });

  it("closes an open question as cancelled", async () => {
    let id = "";
    const mb = new FlowMailbox({ onQuestion: (q) => { id = q.question_id; } });
    mb.startRun("r1", "f");
    const p = mb.ask("r1", { stepId: "s", agent: "a", kind: "agent", question: "q?" });
    expect(mb.closeQuestion(id, "cancel")).toBe(true);
    await expect(p).resolves.toEqual({ via: "cancel" });
  });
});

describe("runFauxFlow with a scripted parent", () => {
  it("Parent answers a fork", async () => {
    const run = await runFauxFlow({
      flow: SHIP(), agents, responder: respond(),
      parent: (q) => (q.stepId === "ship" ? { answer: "skip" } : undefined),
    });
    expect(run.results.skipper.status).toBe("complete");
    expect(run.results.fixer.status).toBe("skipped");
    expect(run.questions).toHaveLength(1);
    expect(run.questions[0]).toMatchObject({ stepId: "ship", kind: "fork", question: "Ship it?" });
    expect(run.questions[0].closed).toMatchObject({ via: "reply", answer: "skip" });
  });

  it("Parent delegates to the decider", async () => {
    const run = await runFauxFlow({
      flow: SHIP("    agent: decider\n"), agents, responder: respond("fix"),
      parent: () => ({ decide: true, notes: "prefer safe" }),
    });
    expect(run.results.fixer.status).toBe("complete");
    expect(run.questions[0].closed).toMatchObject({ via: "reply", decide: true, notes: "prefer safe" });
  });

  it("Forced timeout takes ask_default without real time passing", async () => {
    const t0 = Date.now();
    const run = await runFauxFlow({
      flow: SHIP("    ask_timeout_s: 3600\n    ask_default: skip\n"), agents, responder: respond(),
      parent: () => "timeout",
    });
    expect(run.results.skipper.status).toBe("complete");
    expect(run.questions[0].closed).toMatchObject({ via: "timeout", answer: "skip" });
    expect(Date.now() - t0).toBeLessThan(20_000);
  });

  it("Parent cancel ends the run without running a branch", async () => {
    const run = await runFauxFlow({ flow: SHIP(), agents, responder: respond(), parent: () => "cancel" });
    expect(run.results.fixer?.status).not.toBe("complete");
    expect(run.results.skipper?.status).not.toBe("complete");
    expect(run.questions[0].closed).toEqual({ via: "cancel" });
  });

  it("No parent given: the run is detached and opens no question", async () => {
    const run = await runFauxFlow({ flow: SHIP("    ask_default: skip\n    ask_timeout_s: 60\n"), agents, responder: respond() });
    expect(run.questions).toEqual([]);
  });
});

describe("scriptAskParent", () => {
  it("Agent asks, then finishes with the answer", async () => {
    const flow = parseFlowYamlString(`name: a
description: d
steps:
  - id: s
    type: agent
    agent: worker
    task: "@@ASK"
`, "<faux>");
    const run = await runFauxFlow({
      flow, agents,
      responder: (t, _m, ctx) => {
        const last = ctx?.messages?.[ctx.messages.length - 1];
        if (last?.role === "toolResult") {
          const got = (last.content ?? []).map((b: any) => b.text ?? "").join("");
          return scriptFinish({ status: "complete", summary: `answer=${got}` });
        }
        return scriptAskParent({ question: "Use v2?" });
      },
      parent: () => ({ answer: "yes" }),
    });
    expect(run.results.s.summary).toBe("answer=yes");
    expect(run.questions[0]).toMatchObject({ kind: "agent", question: "Use v2?" });
  });
});

describe("FauxRunResult shape", () => {
  it("carries questions, tells and context besides the FlowResult fields", async () => {
    const run = await runFauxFlow({ flow: SHIP("    ask_default: skip\n    ask_timeout_s: 60\n"), agents, responder: respond(), parent: () => ({ answer: "fix" }) });
    expect(run.flowName).toBe("ship");
    expect(Array.isArray(run.questions)).toBe(true);
    expect(run.tells).toEqual([]);
    expect(typeof run.context).toBe("object");
  });
});

describe("published /testing surface", () => {
  it("Parent testing helpers are exported", async () => {
    const mod = await import("@blackbelt-technology/pi-flows/testing");
    for (const name of ["runFauxFlow", "runFaux", "spawnFaux", "scriptFinish", "scriptToolThenFinish", "scriptAskParent", "scriptError", "scriptSlowText", "makeAgent", "lastUserText", "parseFlowYamlString"]) {
      expect(typeof (mod as Record<string, unknown>)[name], name).toBe("function");
    }
    expect((mod as Record<string, unknown>).runFlow).toBeUndefined();
    expect((mod as Record<string, unknown>).spawnAgent).toBeUndefined();
  });
});
