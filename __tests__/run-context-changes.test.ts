/**
 * Built-in `changes` (change: flow-context-and-parent-asks).
 * Spec: run-context → "The engine records file changes as built-in context",
 * "Context values are size-capped".
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";
import { makeAgent, runFaux, scriptFinish, type FauxResponseStep } from "./faux-harness.js";
import type { ChangeEntry } from "../extensions/flow-engine/types.js";

const agents = [makeAgent({ name: "worker", model: "faux/faux-1", tools: ["read", "edit", "write", "bash"] })];
const oneStep = (task = "go", extra = "") =>
  parseFlowYamlString(`name: c\ndescription: d\nsteps:\n  - id: s\n    type: agent\n    agent: worker\n    task: "${task}"\n${extra}`, "<t>");

/** Turn 1: call the tool; after its result: finish (status from `finishStatus`). */
const toolThenFinish = (tool: string, args: Record<string, unknown>, finishStatus: "complete" | "error" = "complete") =>
  (_t: string, _m: unknown, ctx?: any): FauxResponseStep => {
    const last = ctx?.messages?.[ctx.messages.length - 1];
    if (last?.role === "toolResult") return scriptFinish({ status: finishStatus, summary: "done" });
    return fauxAssistantMessage([fauxToolCall(tool, args as any)]);
  };

const changesOf = (r: { context: Record<string, unknown> }) => (r.context.changes ?? []) as ChangeEntry[];

describe("built-in changes", () => {
  it("Edit recorded: step, path and the unified patch of the edit", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "chg-"));
    writeFileSync(join(cwd, "a.ts"), "const x = 1;\nconst y = 2;\n");
    const r = await runFaux({
      flow: oneStep(), agents, cwd,
      responder: toolThenFinish("edit", { path: "a.ts", edits: [{ oldText: "const y = 2;", newText: "const y = 3;" }] }),
    });
    expect(readFileSync(join(cwd, "a.ts"), "utf8")).toContain("const y = 3;");
    const ch = changesOf(r);
    expect(ch).toHaveLength(1);
    expect(ch[0]).toMatchObject({ step: "s", path: "a.ts" });
    expect(ch[0].patch).toMatch(/^-const y = 2;$/m);
    expect(ch[0].patch).toMatch(/^\+const y = 3;$/m);
  });

  it("New file written: the patch shows the whole file as added", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "chg-"));
    const r = await runFaux({
      flow: oneStep(), agents, cwd,
      responder: toolThenFinish("write", { path: "new.txt", content: "one\ntwo\n" }),
    });
    const ch = changesOf(r);
    expect(ch).toHaveLength(1);
    expect(ch[0].path).toBe("new.txt");
    expect(ch[0].patch).toMatch(/^\+one$/m);
    expect(ch[0].patch).toMatch(/^\+two$/m);
  });

  it("Shell change: a file changed only through bash is not recorded", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "chg-"));
    const r = await runFaux({
      flow: oneStep(), agents, cwd,
      responder: toolThenFinish("bash", { command: "echo hi > shell.txt" }),
    });
    expect(readFileSync(join(cwd, "shell.txt"), "utf8")).toContain("hi");
    expect(changesOf(r)).toEqual([]);
  });

  it("changes are applied only when the step completes", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "chg-"));
    const r = await runFaux({
      flow: oneStep("go", "    on_error: s2\n  - id: s2\n    type: agent\n    agent: worker\n    task: other\n"), agents, cwd,
      responder: (t, m, ctx) => (/other/.test(t)
        ? scriptFinish({ status: "complete", summary: "ok" })
        : toolThenFinish("write", { path: "x.txt", content: "x\n" }, "error")(t, m, ctx)),
    });
    expect(changesOf(r)).toEqual([]);
  });

  it("Oversized patch: stored truncated with a marker giving the original size", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "chg-"));
    const big = Array.from({ length: 6000 }, (_, i) => `line ${i} ${"x".repeat(30)}`).join("\n") + "\n";
    const r = await runFaux({
      flow: oneStep(), agents, cwd, contextValueMaxBytes: 65536,
      responder: toolThenFinish("write", { path: "big.txt", content: big }),
    });
    const patch = changesOf(r)[0].patch;
    expect(Buffer.byteLength(patch)).toBeLessThan(65536 + 200);
    expect(patch).toMatch(/truncated: original \d+ bytes/);
  });

  it("a long string value written to the context is truncated too", async () => {
    const flow = parseFlowYamlString(`name: c\ndescription: d\ncontext:\n  - name: log\nsteps:\n  - id: s\n    type: agent\n    agent: worker\n    task: go\n    writes_context: [log]\n`, "<t>");
    const r = await runFaux({
      flow, agents, contextValueMaxBytes: 100,
      responder: () => scriptFinish({ status: "complete", summary: "ok", context: { log: "y".repeat(500) } }),
    });
    expect(String(r.context.log)).toMatch(/^y{100}/);
    expect(String(r.context.log)).toMatch(/truncated: original 500 bytes/);
  });
});
