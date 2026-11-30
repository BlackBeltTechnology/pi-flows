/**
 * AUTO (autonomous) mode is removed (change: flow-context-and-parent-asks).
 * Spec: flow-keybindings → "alt+a is free"; flow-model-resolution →
 * "pi-flows SHALL NOT have an autonomous mode" ("Toggle event has no handler",
 * "Stale setting is ignored").
 */
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { setupFlowTui } from "../extensions/flow-engine/flow-tui.js";
import { activate } from "../extensions/flow-engine/index.js";
import { fakeExtensionHost } from "./helpers/parent-session.js";

describe("AUTO mode is gone", () => {
  it("alt+a is free: no shortcut bound to it and no AUTO footer segment", async () => {
    const shortcuts: string[] = [];
    const segments: string[] = [];
    const lifecycle = new Map<string, Array<(...a: any[]) => any>>();
    const pi: any = {
      registerShortcut: (key: string) => { shortcuts.push(String(key)); },
      on: (name: string, h: any) => lifecycle.set(name, [...(lifecycle.get(name) ?? []), h]),
      events: {
        on: () => undefined,
        emit: (name: string, data: any) => { if (name === "flow:register-footer-segment") segments.push(data?.name); },
      },
    };
    setupFlowTui(pi, {} as any);
    for (const h of lifecycle.get("session_start") ?? []) await h({}, { ui: { notify: () => undefined } });
    expect(shortcuts.some((k) => /alt\+a$/.test(k))).toBe(false);
    expect(shortcuts.some((k) => /alt\+x$/.test(k))).toBe(true);
    expect(segments).not.toContain("autonomous-mode");
  });

  it("Toggle event has no handler: nothing answers flow:toggle-autonomous", () => {
    const host = fakeExtensionHost();
    activate(host.pi);
    const changed: unknown[] = [];
    host.pi.events.on("flow:autonomous-mode-changed", (d: unknown) => changed.push(d));
    host.pi.events.emit("flow:toggle-autonomous", {});
    expect(changed).toEqual([]);
  });

  it("Stale setting is ignored: no module reads or writes autonomousMode", () => {
    expect(existsSync(join(__dirname, "../extensions/autonomous-mode.ts"))).toBe(false);
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".ts")) files.push(p);
      }
    };
    walk(join(__dirname, "../extensions"));
    const hits = files.filter((f) => /autonomousMode|isAutonomous|toggle-autonomous/.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
});
