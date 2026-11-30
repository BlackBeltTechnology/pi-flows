/**
 * The documented run-context and question-context samples match the engine
 * (change: flow-context-and-parent-asks, tasks 6.6 and 8.4).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";
import { validateFlowContent } from "../extensions/flow-engine/tools/flow-validate.js";
import { renderQuestionContext } from "../extensions/flow-engine/question-context.js";

const doc = readFileSync(join(__dirname, "..", "docs", "flows.md"), "utf8");

/** The first fenced block (optionally of `lang`) after `heading`. */
function blockAfter(heading: string, lang = ""): string {
  const at = doc.indexOf(heading);
  expect(at, heading).toBeGreaterThanOrEqual(0);
  const open = doc.indexOf("```" + lang + "\n", at);
  const close = doc.indexOf("\n```", open + 4 + lang.length);
  return doc.slice(open + 4 + lang.length, close);
}

describe("docs/flows.md samples", () => {
  it("the Run Context YAML example parses and validates", () => {
    const yaml = blockAfter("## Run Context", "yaml");
    const flow = parseFlowYamlString(yaml, "<docs>");
    expect(flow.context?.map((k) => k.name)).toEqual(["ticket", "risk"]);
    expect(validateFlowContent(yaml).diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("the rendered question context block sample is what the engine renders", () => {
    const sample = blockAfter("#### Question context block");
    const text = renderQuestionContext({
      flow: "ship", step: "ship",
      payload: { findings: "2 findings" },
      values: { ticket: "ABC-1" },
      upstream: { review: "2 findings" },
      changes: [{ step: "review", path: "a.ts", added: 2, removed: 1 }],
    }, 8192);
    expect(text).toBe(sample);
  });
});
