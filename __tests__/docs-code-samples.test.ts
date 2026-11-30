/**
 * Documented code samples compile (change: flow-context-and-parent-asks,
 * tasks 9.5 and 10.4): the code-node handler in docs/flows.md and the
 * "Testing your flows" example in docs/testing.md.
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const root = join(__dirname, "..");

/** The first ```ts / ```typescript block after `heading` in `file`. */
function sampleAfter(file: string, heading: string): string {
  const doc = readFileSync(join(root, "docs", file), "utf8");
  const at = doc.indexOf(heading);
  expect(at, heading).toBeGreaterThanOrEqual(0);
  const m = /```(?:ts|typescript)\n([\s\S]*?)\n```/.exec(doc.slice(at));
  expect(m, `code block after ${heading}`).toBeTruthy();
  return m![1];
}

function typecheck(files: Record<string, string>): string {
  const dir = mkdtempSync(join(__dirname, ".docs-tc-"));
  try {
    for (const [name, src] of Object.entries(files)) {
      writeFileSync(join(dir, name), src
        .replace(/"@blackbelt-technology\/pi-flows\/testing"/g, '"../../extensions/flow-engine/testing.js"')
        .replace(/"@blackbelt-technology\/pi-flows"/g, '"../../extensions/index.js"'));
    }
    execFileSync("npx", ["tsc", "--ignoreConfig", "--noEmit", "--strict", "--skipLibCheck", "--module", "nodenext", "--moduleResolution", "nodenext", "--target", "es2022", "--types", "node", ...Object.keys(files).map((f) => join(dir, f))], { cwd: root, stdio: "pipe" });
    return "";
  } catch (e: any) {
    return String(e.stdout ?? "") + String(e.stderr ?? "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("documented code samples", () => {
  it("the code-node handler in docs/flows.md typechecks", () => {
    expect(typecheck({ "handler.ts": sampleAfter("flows.md", "#### Run context and the parent in code nodes") })).toBe("");
  }, 60_000);

  it("the 'Testing your flows' example in docs/testing.md typechecks", () => {
    expect(typecheck({ "example.test.ts": sampleAfter("testing.md", "## Testing your flows") })).toBe("");
  }, 60_000);
});
