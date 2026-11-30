/**
 * Default question timeout (change: flow-context-and-parent-asks).
 * Spec: flow-parent-questions → "Questions have a default timeout"
 * ("Agent question without timeout", "Default timeout disabled") and the
 * modified "Agent parks until the default timeout".
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FlowMailbox } from "../extensions/flow-engine/flow-mailbox.js";
import { readFlowsSettings } from "../extensions/flow-engine/flows-settings.js";
import { makeAskParentTool } from "../extensions/flow-engine/tools/ask-parent.js";

afterEach(() => { vi.useRealTimers(); });

const spec = { stepId: "s", agent: "a", kind: "agent" as const, question: "q?" };

function settingsWith(flows: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), "ask-timeout-"));
  mkdirSync(join(root, ".pi"), { recursive: true });
  writeFileSync(join(root, ".pi", "settings.json"), JSON.stringify({ flows }));
  return readFlowsSettings(root, { home: mkdtempSync(join(tmpdir(), "home-")) });
}

describe("flows.askTimeoutS setting", () => {
  it("defaults to 3600", () => {
    expect(settingsWith({}).askTimeoutS).toBe(3600);
  });
  it("reads a configured value; 0 means off", () => {
    expect(settingsWith({ askTimeoutS: 120 }).askTimeoutS).toBe(120);
    expect(settingsWith({ askTimeoutS: 0 }).askTimeoutS).toBe(0);
  });
  it("warns on an invalid value and keeps the default", () => {
    const s = settingsWith({ askTimeoutS: -5 });
    expect(s.askTimeoutS).toBe(3600);
    expect(s.warnings.join(" ")).toMatch(/askTimeoutS/);
  });
});

describe("mailbox default timeout", () => {
  it("closes a question without its own timeout after the default", async () => {
    vi.useFakeTimers();
    const mb = new FlowMailbox({}, 1000, { defaultTimeoutS: () => 3600 });
    mb.startRun("r", "f");
    const p = mb.ask("r", spec);
    await vi.advanceTimersByTimeAsync(1800 * 1000);
    expect(mb.open()).toHaveLength(1); // still parked after 30 minutes
    await vi.advanceTimersByTimeAsync(1800 * 1000);
    await expect(p).resolves.toEqual({ via: "timeout", answer: undefined });
  });

  it("a question's own timeout wins over the default", async () => {
    vi.useFakeTimers();
    const mb = new FlowMailbox({}, 1000, { defaultTimeoutS: () => 3600 });
    mb.startRun("r", "f");
    const p = mb.ask("r", { ...spec, timeoutS: 10, default: "d" });
    await vi.advanceTimersByTimeAsync(10 * 1000);
    await expect(p).resolves.toEqual({ via: "timeout", answer: "d" });
  });

  it("Default timeout disabled: 0 leaves the question open", async () => {
    vi.useFakeTimers();
    const mb = new FlowMailbox({}, 1000, { defaultTimeoutS: () => 0 });
    mb.startRun("r", "f");
    void mb.ask("r", spec);
    await vi.advanceTimersByTimeAsync(10 * 3600 * 1000);
    expect(mb.open()).toHaveLength(1);
    mb.dispose();
  });
});

describe("ask_parent on the default timeout", () => {
  it("Agent question without timeout: returns the built-in no-answer text", async () => {
    const tool = makeAskParentTool(async () => ({ via: "timeout" as const }), { stepId: "s", agent: "a" });
    const r: any = await tool.execute("id", { question: "q?" });
    const text = r.content[0].text as string;
    expect(text).toMatch(/did not answer/);
    expect(text).not.toMatch(/undefined/);
    expect(r.isError).toBeFalsy();
  });
});
