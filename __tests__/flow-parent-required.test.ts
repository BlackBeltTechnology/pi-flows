/**
 * `parent: required` (change: flow-context-and-parent-asks).
 * Spec: flow-parent-questions → "A flow may require a parent"
 * ("Detached dispatch declined", "Attached start").
 */
import { describe, expect, it } from "vitest";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";
import { makeAgent, runFaux, scriptFinish } from "./faux-harness.js";
import { bootExtension } from "./helpers/parent-session.js";

const YAML = (parent: string) => `name: needs
description: d
${parent}steps:
  - id: s
    type: agent
    agent: worker
    task: t
`;

describe("parent: required", () => {
  it("parses required / optional and rejects anything else", () => {
    expect(parseFlowYamlString(YAML("parent: required\n"), "<t>").parent).toBe("required");
    expect(parseFlowYamlString(YAML("parent: optional\n"), "<t>").parent).toBe("optional");
    expect(parseFlowYamlString(YAML(""), "<t>").parent).toBeUndefined();
    expect(() => parseFlowYamlString(YAML("parent: maybe\n"), "<t>")).toThrow(/parent.*required.*optional/);
  });

  it("Detached dispatch declined: flow:run without notifyParent emits a rejection, no flow-started", async () => {
    const host = await bootExtension({ "t/needs": YAML("parent: required\n") }, {
      worker: "---\nname: worker\ndescription: w\ntools: read\n---\nYou are worker.\n",
    });
    const started: unknown[] = [];
    host.pi.events.on("flow:flow-started", (d: unknown) => started.push(d));
    const done = host.next("flow:complete");
    await host.emit("flow:run", { flowName: "t:needs", task: "go" });
    const c = await done;
    expect(c.status).toBe("rejected");
    expect(c.reason).toMatch(/needs a parent/);
    expect(started).toEqual([]);
  });

  it("a print-mode slash command reports the error and starts nothing", async () => {
    const host = await bootExtension({ "t/needs": YAML("parent: required\n") }, {
      worker: "---\nname: worker\ndescription: w\ntools: read\n---\nYou are worker.\n",
    });
    const notes: Array<{ message: string; level?: string }> = [];
    const started: unknown[] = [];
    host.pi.events.on("flow:notify", (d: any) => notes.push(d));
    host.pi.events.on("flow:flow-started", (d: unknown) => started.push(d));
    await host.fire("session_start", { hasUI: false });
    const cmd = host.commands.get("t:needs");
    expect(cmd).toBeDefined();
    await cmd.handler("go", {});
    expect(notes.some((n) => n.level === "error" && /needs a parent/.test(n.message))).toBe(true);
    expect(started).toEqual([]);
  });

  it("programmatic runFlow without a parent rejects before any step runs", async () => {
    const flow = parseFlowYamlString(YAML("parent: required\n"), "<t>");
    const ran: string[] = [];
    await expect(runFaux({
      flow, agents: [makeAgent({ name: "worker", model: "faux/faux-1" })],
      responder: () => scriptFinish({ status: "complete", summary: "ok" }),
      onAgentStarted: (_n, s) => ran.push(s),
    })).rejects.toThrow(/needs a parent/);
    expect(ran).toEqual([]);
  });

  it("Attached start: the run starts normally", async () => {
    const flow = parseFlowYamlString(YAML("parent: required\n"), "<t>");
    const r = await runFaux({
      flow, agents: [makeAgent({ name: "worker", model: "faux/faux-1" })],
      responder: () => scriptFinish({ status: "complete", summary: "ok" }),
      parent: () => ({ answer: "x" }),
    });
    expect(r.results.s.status).toBe("complete");
  });
});
