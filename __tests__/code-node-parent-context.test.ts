/**
 * Code nodes: ctx.context and ctx.parent (change: flow-context-and-parent-asks).
 * Spec: run-context → "Code nodes read and write context"; flow-parent-questions
 * → "Code nodes ask the parent", "Code nodes leave one-way notes for the
 * parent" (change: parent-mailbox-pull-only); code-node → "Code node execution context" (modified).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";
import { FlowMailbox } from "../extensions/flow-engine/flow-mailbox.js";
import { makeAgent, runFauxFlow, scriptFinish } from "./faux-harness.js";

afterEach(() => { vi.useRealTimers(); });

const agents = [makeAgent({ name: "worker", model: "faux/faux-1" })];
const responder = (t: string) => scriptFinish({ status: "complete", summary: `saw [${t.replace(/^Task: /, "")}]` });

const CODE = (body: string, extra = "", head = "", type = "code") => ({
  flow: parseFlowYamlString(`name: cf
description: d
${head}steps:
  - id: c
    type: ${type}
    outputs:
      - name: out
${extra}  - id: after
    type: agent
    agent: worker
    blockedBy: [c]
    task: "out=\${{result.c.out}} risk=\${{context.risk}}"
`.replace(type === "code-decision" ? "    outputs:\n      - name: out\n" : "@@none@@", "    branches:\n      a: after\n      b: after\n"), "<t>"),
  codeHandlers: { c: `export default async function (input, ctx) { ${body} }` },
});

const RISK = "context:\n  - name: risk\n    type: number\n";

describe("ctx.context", () => {
  it("Code writes a key: later steps read it", async () => {
    const { flow, codeHandlers } = CODE(`ctx.context.set("risk", 3); return { out: "ok" };`, "    writes_context: [risk]\n", RISK);
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers });
    expect(r.results.after.summary).toBe("saw [out=ok risk=3]");
    expect(r.context.risk).toBe(3);
  });

  it("Code writes a key it did not declare: the call throws and the node soft-fails", async () => {
    const { flow, codeHandlers } = CODE(`ctx.context.set("risk", 3); return { out: "ok" };`, "", RISK);
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers });
    expect(r.results.c.status).toBe("error");
    expect(r.results.c.summary).toMatch(/risk/);
    expect(r.context.risk).toBeUndefined();
  });

  it("a value of the wrong type throws", async () => {
    const { flow, codeHandlers } = CODE(`ctx.context.set("risk", "high"); return { out: "ok" };`, "    writes_context: [risk]\n", RISK);
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers });
    expect(r.results.c.status).toBe("error");
  });

  it("changes is read-only: set throws", async () => {
    const { flow, codeHandlers } = CODE(`ctx.context.set("changes", []); return { out: "ok" };`, "", RISK);
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers });
    expect(r.results.c.status).toBe("error");
    expect(r.results.c.summary).toMatch(/changes/);
  });

  it("get returns the current value (default, or written upstream)", async () => {
    const { flow, codeHandlers } = CODE(`return { out: String(ctx.context.get("risk")) };`, "", "context:\n  - name: risk\n    type: number\n    default: 5\n");
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers });
    expect(r.results.c.outputs.out).toBe("5");
  });
});

describe("ctx.parent.ask", () => {
  it("Parent answers", async () => {
    const { flow, codeHandlers } = CODE(`const r = await ctx.parent.ask({ question: "Apply?", options: ["apply", "skip"] }); return { out: JSON.stringify(r) };`);
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers, parent: () => ({ answer: "apply" }) });
    expect(JSON.parse(r.results.c.outputs.out as string)).toEqual({ via: "reply", answer: "apply" });
    expect(r.questions[0]).toMatchObject({ kind: "code", stepId: "c", question: "Apply?" });
  });

  it("Timeout with default", async () => {
    const { flow, codeHandlers } = CODE(`const r = await ctx.parent.ask({ question: "Apply?", options: ["apply", "skip"], timeoutS: 60, default: "skip" }); return { out: JSON.stringify(r) };`);
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers, parent: () => "timeout" });
    expect(JSON.parse(r.results.c.outputs.out as string)).toEqual({ via: "timeout", answer: "skip" });
  });

  it("No parent: resolves no-parent at once, no question opens", async () => {
    const { flow, codeHandlers } = CODE(`const r = await ctx.parent.ask({ question: "Apply?" }); return { out: r.via };`);
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers });
    expect(r.results.c.outputs.out).toBe("no-parent");
    expect(r.questions).toEqual([]);
  });

  it("Handler withdraws its question: aborting its signal resolves cancel", async () => {
    const { flow, codeHandlers } = CODE(`const ac = new AbortController(); const p = ctx.parent.ask({ question: "Q?", signal: ac.signal }); setTimeout(() => ac.abort(), 10); const r = await p; return { out: r.via };`);
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers, parent: () => undefined });
    expect(r.results.c.outputs.out).toBe("cancel");
    expect(r.questions[0].closed).toEqual({ via: "cancel" });
  });

  it("Ask without awaiting at once: the question is open while the handler works", async () => {
    const { flow, codeHandlers } = CODE(`const p = ctx.parent.ask({ question: "Q?" }); await new Promise((res) => setTimeout(res, 20)); const r = await p; return { out: r.answer };`);
    let openedAt = 0;
    const r = await runFauxFlow({
      flow, agents, responder, codeHandlers,
      parent: async () => { openedAt = Date.now(); await new Promise((res) => setTimeout(res, 5)); return { answer: "later" }; },
    });
    expect(openedAt).toBeGreaterThan(0);
    expect(r.results.c.outputs.out).toBe("later");
  });

  it("Invalid arguments throw synchronously (node soft-fails)", async () => {
    const { flow, codeHandlers } = CODE(`ctx.parent.ask({ question: "" }); return { out: "unreachable" };`);
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers, parent: () => ({ answer: "x" }) });
    expect(r.results.c.status).toBe("error");
    expect(r.results.c.summary).toMatch(/question is required/);
  });

  it("the payload reaches the question's context block", async () => {
    const { flow, codeHandlers } = CODE(`await ctx.parent.ask({ question: "Q?", context: { diff: "+2 tables" } }); return { out: "ok" };`);
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers, parent: () => ({ answer: "x" }) });
    expect(r.questions[0].context!.payload).toEqual({ diff: "+2 tables" });
  });

  it("Code-decision handler asks", async () => {
    const { flow, codeHandlers } = CODE(`const r = await ctx.parent.ask({ question: "Route?", options: ["a", "b"] }); return { branch: r.answer };`, "", "", "code-decision");
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers, parent: () => ({ answer: "b" }) });
    expect(r.questions[0]).toMatchObject({ kind: "code", stepId: "c" });
    expect(r.results.after.status).toBe("complete");
  });

  it("Flow default ask: false does not silence code", async () => {
    const { flow, codeHandlers } = CODE(`const r = await ctx.parent.ask({ question: "Q?" }); return { out: r.via };`, "", "ask: false\n");
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers, parent: () => ({ answer: "x" }) });
    expect(r.results.c.outputs.out).toBe("reply");
  });
});

describe("ctx.parent.tell", () => {
  it("Assert tells: the text is delivered with the step id; tell returns true", async () => {
    const { flow, codeHandlers } = CODE(`const ok = ctx.parent.tell("3 migrations"); return { out: String(ok) };`);
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers, parent: () => undefined });
    expect(r.results.c.outputs.out).toBe("true");
    expect(r.tells).toEqual([{ stepId: "c", text: "3 migrations" }]);
  });

  it("Detached: tell returns false and nothing is delivered", async () => {
    const { flow, codeHandlers } = CODE(`return { out: String(ctx.parent.tell("x")) };`);
    const r = await runFauxFlow({ flow, agents, responder, codeHandlers });
    expect(r.results.c.outputs.out).toBe("false");
    expect(r.tells).toEqual([]);
  });

  it("Notes read in order: three tells are stored and returned by wait, nothing is pushed", async () => {
    const mb = new FlowMailbox();
    mb.startRun("r", "f");
    mb.tell("r", "c", "one");
    mb.tell("r", "c", "two");
    mb.tell("r", "c", "three");
    // status-style snapshot does not consume them
    expect(mb.unseenNotes().map((n) => n.text)).toEqual(["one", "two", "three"]);
    const w = await mb.wait({ timeoutS: 1 });
    expect(w.notes.map((n) => n.text)).toEqual(["one", "two", "three"]);
    expect(w.notes[0]).toMatchObject({ runId: "r", stepId: "c" });
    expect(mb.unseenNotes()).toEqual([]);
    mb.dispose();
  });

  it("A note wakes a blocked wait", async () => {
    const mb = new FlowMailbox();
    mb.startRun("r", "f");
    const p = mb.wait({ timeoutS: 10 });
    mb.tell("r", "c", "done 3/5");
    const w = await p;
    expect(w.timedOut).toBeUndefined();
    expect(w.notes.map((n) => n.text)).toEqual(["done 3/5"]);
    mb.dispose();
  });

  it("FlowMailbox has no push hook or batch timer any more", async () => {
    const mod = await import("../extensions/flow-engine/flow-mailbox.js");
    expect("PUSH_BATCH_MS" in mod).toBe(false);
  });
});
