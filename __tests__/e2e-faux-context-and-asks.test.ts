/**
 * Kitchen sink (change: flow-context-and-parent-asks, task 11.1): an agent
 * writes context and edits a file, a code node asks with a payload and tells,
 * a fork with ask: true gets the parent's answer, an agent with ask: false
 * decides alone — then a detached rerun resolves everything by fallback.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";
import { validateFlowContent } from "../extensions/flow-engine/tools/flow-validate.js";
import { makeAgent, runFauxFlow, scriptAskParent, scriptFinish, type FauxResponseStep } from "./faux-harness.js";
import type { ChangeEntry } from "../extensions/flow-engine/types.js";

const YAML = `name: release
description: find the ticket, assess the risk, ask whether to ship
context:
  - name: ticket
  - name: risk
    type: number
    default: 0
steps:
  - id: find
    type: agent
    agent: worker
    task: "@@FIND \${{task}}"
    writes_context: [ticket]
  - id: assess
    type: code
    blockedBy: [find]
    writes_context: [risk]
    outputs:
      - name: level
  - id: ship
    type: fork
    blockedBy: [assess]
    question: "Ship \${{context.ticket}}?"
    options: [ship, hold]
    ask_default: hold
    ask_context:
      level: "\${{result.assess.level}}"
    branches:
      ship: deploy
      hold: stop
  - id: deploy
    type: agent
    agent: worker
    ask: false
    task: "@@DEPLOY \${{context.ticket}} risk=\${{context.risk}}"
  - id: stop
    type: agent
    agent: worker
    task: "@@STOP \${{context.ticket}}"
`;

const ASSESS = `export default async function (input, ctx) {
  const ticket = ctx.context.get("ticket");
  ctx.parent.tell("assessing " + ticket);
  const r = await ctx.parent.ask({ question: "Risk of " + ticket + "?", options: ["low", "high"], context: { ticket } });
  const level = r.via === "reply" ? r.answer : "low";
  ctx.context.set("risk", level === "high" ? 8 : 1);
  return { level };
}`;

const agents = [makeAgent({ name: "worker", model: "faux/faux-1", tools: ["read", "edit"] })];

function responder() {
  return (raw: string, _m: unknown, ctx?: any): FauxResponseStep => {
    const t = raw.replace(/^Task: /, "");
    const last = ctx?.messages?.[ctx.messages.length - 1];
    const afterTool = last?.role === "toolResult";
    if (/@@FIND/.test(t)) {
      return afterTool
        ? scriptFinish({ status: "complete", summary: "found ABC-1", context: { ticket: "ABC-1" } })
        : fauxAssistantMessage([fauxToolCall("edit", { path: "CHANGELOG.md", edits: [{ oldText: "## Unreleased\n", newText: "## Unreleased\n- fix ABC-1\n" }] })]);
    }
    if (/@@DEPLOY/.test(t)) {
      // ask: false — the agent tries to ask, gets an unknown-tool error, and decides alone.
      return afterTool ? scriptFinish({ status: "complete", summary: `deployed (${t}) after ${last.isError ? "no parent" : "asking"}` }) : scriptAskParent({ question: "Deploy now?" });
    }
    return scriptFinish({ status: "complete", summary: `done (${t})` });
  };
}

function setup() {
  const cwd = mkdtempSync(join(tmpdir(), "kitchen-"));
  writeFileSync(join(cwd, "CHANGELOG.md"), "# Changelog\n\n## Unreleased\n");
  return cwd;
}

describe("context and parent asks — kitchen sink", () => {
  it("validates", () => {
    expect(validateFlowContent(YAML).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("attached: code asks with a payload and tells; the fork asks with context; ask: false decides alone", async () => {
    const cwd = setup();
    const run = await runFauxFlow({
      flow: parseFlowYamlString(YAML, "<kitchen>"), agents, cwd, responder: responder(),
      codeHandlers: { assess: ASSESS },
      parent: (q) => (q.kind === "code" ? { answer: "high" } : q.stepId === "ship" ? { answer: "ship" } : undefined),
    });

    expect(run.status).toBe("success");
    expect(run.questions.map((q) => [q.kind, q.stepId, q.question])).toEqual([
      ["code", "assess", "Risk of ABC-1?"],
      ["fork", "ship", "Ship ABC-1?"],
    ]);
    expect(run.questions[0].context).toMatchObject({ payload: { ticket: "ABC-1" }, values: { ticket: "ABC-1", risk: 0 }, upstream: { find: "found ABC-1" } });
    expect(run.questions[0].context!.changes).toEqual([{ step: "find", path: "CHANGELOG.md", added: 1, removed: 0 }]);
    expect(run.questions[1].context).toMatchObject({ payload: { level: "high" }, values: { ticket: "ABC-1", risk: 8 } });
    expect(run.questions[1].context!.upstream).toMatchObject({ find: "found ABC-1" });
    expect(run.tells).toEqual([{ stepId: "assess", text: "assessing ABC-1" }]);

    expect(run.results.deploy.summary).toBe("deployed (@@DEPLOY ABC-1 risk=8) after no parent");
    expect(run.results.stop.status).toBe("skipped");
    expect(run.context.ticket).toBe("ABC-1");
    expect(run.context.risk).toBe(8);
    const changes = run.context.changes as ChangeEntry[];
    expect(changes.map((c) => [c.step, c.path])).toEqual([["find", "CHANGELOG.md"]]);
    expect(changes[0].patch).toMatch(/^\+- fix ABC-1$/m);
  });

  it("detached rerun: no questions, code gets no-parent, the fork takes ask_default", async () => {
    const cwd = setup();
    const run = await runFauxFlow({
      flow: parseFlowYamlString(YAML, "<kitchen>"), agents, cwd, responder: responder(),
      codeHandlers: { assess: ASSESS },
    });
    expect(run.status).toBe("success");
    expect(run.questions).toEqual([]);
    expect(run.tells).toEqual([]);
    expect(run.results.assess.outputs.level).toBe("low");
    expect(run.context.risk).toBe(1);
    expect(run.results.stop.summary).toBe("done (@@STOP ABC-1)");
    expect(run.results.deploy.status).toBe("skipped");
  });
});
