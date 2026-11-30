import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makeAgent, parseFlowYamlString, runFauxFlow, scriptFinish } from "@blackbelt-technology/pi-flows/testing";

const flow = parseFlowYamlString(readFileSync(join(__dirname, "flow.yaml"), "utf8"), "flow.yaml");
const agents = ["reviewer", "fixer", "shipper"].map((name) => makeAgent({ name, model: "faux/faux-1" }));

// Every agent turn: the reviewer reports a finding and writes the ticket; the others just finish.
const responder = (task: string) =>
  /review/i.test(task)
    ? scriptFinish({ status: "complete", summary: "1 finding", context: { ticket: "ABC-1" } })
    : scriptFinish({ status: "complete", summary: "done" });

describe("review-ship flow", () => {
  it("the parent picks fix: the fixer runs, the question carries the review", async () => {
    const run = await runFauxFlow({ flow, agents, responder, parent: () => ({ answer: "fix" }) });
    expect(run.results.fix.status).toBe("complete");
    expect(run.results.ship.status).toBe("skipped");
    expect(run.questions[0].context?.values).toEqual({ ticket: "ABC-1" });
    expect(run.questions[0].context?.upstream).toEqual({ review: "1 finding" });
  });

  it("the parent picks ship", async () => {
    const run = await runFauxFlow({ flow, agents, responder, parent: () => ({ answer: "ship" }) });
    expect(run.results.ship.status).toBe("complete");
    expect(run.results.fix.status).toBe("skipped");
  });

  it("detached: the fork falls back to ask_default (fix)", async () => {
    const run = await runFauxFlow({ flow, agents, responder });
    expect(run.questions).toEqual([]);
    expect(run.results.fix.status).toBe("complete");
    expect(run.context.ticket).toBe("ABC-1");
  });
});
