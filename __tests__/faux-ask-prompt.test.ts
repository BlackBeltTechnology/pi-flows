/**
 * The agent's prompt explains whether it can ask (change: flow-context-and-parent-asks).
 * Spec: flow-parent-questions → "The agent's prompt explains whether it can ask".
 */
import { describe, expect, it } from "vitest";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";
import { ASK_PROMPT_CAN, ASK_PROMPT_CANNOT } from "../extensions/flow-engine/tools/ask-parent.js";
import { makeAgent, runFaux, scriptFinish } from "./faux-harness.js";

const agents = [makeAgent({ name: "worker", model: "faux/faux-1" })];
const systemText = (context: any): string => (context?.messages ?? [])
  .filter((m: any) => m.role === "system")
  .map((m: any) => [typeof m.content === "string" ? m.content : "", ...Object.values(m.sections ?? {})].join("\n"))
  .join("\n");

async function promptOf(extra: string, attached: boolean): Promise<string> {
  const flow = parseFlowYamlString(`name: p\ndescription: d\nsteps:\n  - id: s\n    type: agent\n    agent: worker\n    task: t\n${extra}`, "<t>");
  let sys = "";
  await runFaux({
    flow, agents,
    responder: (_t, _m, ctx) => { sys ||= systemText(ctx); return scriptFinish({ status: "complete", summary: "ok" }); },
    ...(attached ? { parent: () => ({ answer: "x" }) } : {}),
  });
  return sys;
}

describe("ask prompt", () => {
  it("Agent with the tool: the prompt describes ask_parent and when to use it", async () => {
    const sys = await promptOf("", true);
    expect(sys).toContain("## Asking the parent");
    expect(sys).toContain(ASK_PROMPT_CAN);
    expect(ASK_PROMPT_CAN).toMatch(/ask_parent/);
    expect(ASK_PROMPT_CAN).toMatch(/context/);
    expect(sys).not.toContain(ASK_PROMPT_CANNOT);
  });

  it("Agent without the tool (ask: false): it cannot ask and must decide, stating assumptions", async () => {
    const sys = await promptOf("    ask: false\n", true);
    expect(sys).toContain(ASK_PROMPT_CANNOT);
    expect(ASK_PROMPT_CANNOT).toMatch(/cannot ask/i);
    expect(ASK_PROMPT_CANNOT).toMatch(/assumption/i);
    expect(sys).not.toContain(ASK_PROMPT_CAN);
  });

  it("Any agent step of a detached run gets the cannot-ask text", async () => {
    const sys = await promptOf("", false);
    expect(sys).toContain(ASK_PROMPT_CANNOT);
  });
});
