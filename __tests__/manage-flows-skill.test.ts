/**
 * The shipped manage-flows skill teaches run context, parent asks and tests
 * (change: flow-context-and-parent-asks). Spec: flow-authoring → "The
 * authoring skill requires a faux test for every flow", "The authoring skill
 * teaches run context and parent asks".
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";

const root = join(__dirname, "..");
const skill = readFileSync(join(root, "skills", "manage-flows", "SKILL.md"), "utf8");

/** Every fenced block of `lang`, in order. */
const blocks = (lang: string) => [...skill.matchAll(new RegExp("```" + lang + "\\n([\\s\\S]*?)\\n[ \\t]*```", "g"))].map((m) => m[1]);

describe("manage-flows skill", () => {
  it("every YAML example parses (step fragments wrapped in a flow)", () => {
    const yamls = blocks("yaml");
    expect(yamls.length).toBeGreaterThan(5);
    for (const raw of yamls) {
      const indent = Math.min(...raw.split("\n").filter((l) => l.trim()).map((l) => /^ */.exec(l)![0].length));
      const y = raw.split("\n").map((l) => l.slice(indent)).join("\n");
      const body = /^steps:/m.test(y)
        ? (/^name:/m.test(y) ? y : `name: frag\ndescription: d\n${y}`)
        : `name: frag\ndescription: d\nsteps:\n${y.split("\n").map((l) => `  ${l}`).join("\n")}`;
      expect(() => parseFlowYamlString(body, "<skill>"), y.slice(0, 80)).not.toThrow();
    }
  });

  it("requires a faux test for every created or changed flow, next to flow.yaml", () => {
    expect(skill).toMatch(/Every flow you create or change gets a faux test/);
    expect(skill).toContain("flow.test.ts");
    expect(skill).toContain("@blackbelt-technology/pi-flows/testing");
    expect(skill).toMatch(/every branch/i);
  });

  it("teaches run context, the ask switch, ask_context, code asks with every via, the fallback order and parent: required", () => {
    for (const s of ["writes_context", "${{context.", "ask: false", "ask_context:", "ctx.parent.ask(", "ctx.parent.tell(", "ask_default", "parent: required", "no `ask_parent` tool", "\"no-parent\""]) {
      expect(skill, s).toContain(s.replace("no `ask_parent` tool", "removes it"));
    }
    for (const via of ["\"reply\"", "\"timeout\"", "\"cancel\"", "\"no-parent\""]) expect(skill).toContain(`case ${via}`);
  });

  it("the example test and flow in the skill are the fixture the suite runs", () => {
    const i = skill.indexOf("### Example test");
    const ts = skill.slice(skill.indexOf("```ts\n", i) + 6, skill.indexOf("\n```", skill.indexOf("```ts\n", i) + 6));
    const yStart = skill.indexOf("```yaml\n", skill.indexOf("\n```", skill.indexOf("```ts\n", i) + 6)) + 8;
    const yaml = skill.slice(yStart, skill.indexOf("\n```", yStart));
    expect(readFileSync(join(__dirname, "fixtures", "skill-example", "flow.test.ts"), "utf8")).toBe(`${ts}\n`);
    expect(readFileSync(join(__dirname, "fixtures", "skill-example", "flow.yaml"), "utf8")).toBe(`${yaml}\n`);
  });

  // `.pi/` is gitignored: the repo-local copy exists only on dev machines.
  const localCopy = join(root, ".pi", "skills", "manage-flows", "SKILL.md");
  it.skipIf(!existsSync(localCopy))("the repo-local copy matches the shipped skill", () => {
    expect(readFileSync(localCopy, "utf8")).toBe(skill);
  });
});
