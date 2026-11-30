/**
 * Code handler scaffolds show the context and parent API
 * (change: flow-context-and-parent-asks). Spec: code-node → "Code handler
 * scaffolds show the context and parent API"; "Code node execution context"
 * (exports).
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { parseFlowYamlString } from "../extensions/flow-engine/flow-parser-yaml.js";
import { renderScaffold } from "../extensions/flow-engine/flow-generate.js";
import type { CodeStep } from "../extensions/flow-engine/types.js";

const FLOW = parseFlowYamlString(`name: s
description: d
context:
  - name: risk
    type: number
  - name: ticket
steps:
  - id: c
    type: code
    writes_context: [risk]
    outputs:
      - name: out
`, "<t>");

describe("scaffold", () => {
  it("Typed context keys in the scaffold: set('risk', …) takes a number; only writable keys are settable", () => {
    const out = renderScaffold(FLOW.steps[0] as CodeStep, FLOW.context);
    expect(out).toContain("interface ContextValues { risk: number; ticket: string }");
    expect(out).toContain('type Writable = "risk";');
    expect(out).toMatch(/set<K extends Writable>\(key: K, value: ContextValues\[K\]\): void/);
  });

  it("includes a commented ctx.parent.ask example handling every via", () => {
    const out = renderScaffold(FLOW.steps[0] as CodeStep, FLOW.context);
    expect(out).toContain("ctx.parent.ask(");
    for (const via of ["reply", "timeout", "cancel", "no-parent"]) expect(out).toContain(`"${via}"`);
  });

  it("without declared context the scaffold keeps the plain CodeNodeContext", () => {
    const out = renderScaffold({ stepType: "code", id: "x", outputs: [] } as CodeStep);
    expect(out).not.toContain("ContextValues");
    expect(out).toContain("ctx: CodeNodeContext");
  });

  it("a generated scaffold typechecks, and a wrong-typed set is a compile error", () => {
    const dir = mkdtempSync(join(__dirname, ".scaffold-tc-"));
    const body = renderScaffold(FLOW.steps[0] as CodeStep, FLOW.context)
      .replace('"@blackbelt-technology/pi-flows"', '"../../extensions/index.js"');
    writeFileSync(join(dir, "ok.ts"), body);
    writeFileSync(join(dir, "bad.ts"), body.replace("// TODO: implement", 'ctx.context.set("risk", "high"); // TODO: implement'));
    const tsc = (file: string) => {
      try {
        execFileSync("npx", ["tsc", "--ignoreConfig", "--noEmit", "--strict", "--skipLibCheck", "--module", "nodenext", "--moduleResolution", "nodenext", "--target", "es2022", "--allowImportingTsExtensions", join(dir, file)], { cwd: join(__dirname, ".."), stdio: "pipe" });
        return "";
      } catch (e: any) {
        return String(e.stdout ?? "") + String(e.stderr ?? "");
      }
    };
    try {
      expect(tsc("ok.ts")).toBe("");
      expect(tsc("bad.ts")).toMatch(/risk|string|number/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("package exports", () => {
  it("CodeNodeContext and the ask result types are exported from the entrypoint", () => {
    const src = readFileSync(join(__dirname, "../extensions/index.ts"), "utf8");
    expect(src).toMatch(/CodeNodeContext/);
    expect(src).toMatch(/CodeAskResult/);
    expect(src).toMatch(/CodeAskSpec/);
  });
});
