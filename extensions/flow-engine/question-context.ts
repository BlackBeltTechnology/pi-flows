/**
 * The context block every parent question carries (change:
 * flow-context-and-parent-asks): the flow and asking step, the run-context
 * values, the changed files (paths and line counts, never patches), the
 * summaries of completed upstream steps, and the asker's own payload.
 * Built once, when the question opens; `text` is the rendered, size-capped
 * form the parent reads. Values are data from the flow, never instructions.
 */

import type { ChangeEntry, StepResultValue } from "./types.js";

export interface QuestionContextChange {
  step: string;
  item?: number;
  path: string;
  added: number;
  removed: number;
}

export interface QuestionContext {
  flow: string;
  step: string;
  /** Declared run-context values at the time the question opened. */
  values: Record<string, unknown>;
  changes: QuestionContextChange[];
  /** Completed upstream step → its summary. */
  upstream: Record<string, string>;
  /** The asker's own payload (`ask_parent` context, fork `ask_context:`, code ask). */
  payload?: Record<string, unknown>;
  /** Rendered block, capped at `flows.questionContextMaxBytes`. */
  text: string;
}

export const DEFAULT_QUESTION_CONTEXT_MAX_BYTES = 8192;

/** Count added / removed lines of a unified patch (headers excluded). */
export function patchLineCounts(patch: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

export function buildQuestionContext(args: {
  flowName: string;
  stepId: string;
  runContext: Record<string, unknown>;
  results: Record<string, StepResultValue>;
  /** Steps guaranteed to run before the asking step. */
  upstreamIds: Iterable<string>;
  payload?: Record<string, unknown>;
  maxBytes: number;
}): QuestionContext {
  const { changes: rawChanges, ...values } = args.runContext;
  const changes = ((rawChanges ?? []) as ChangeEntry[]).map((c) => ({
    step: c.step,
    ...(c.item !== undefined ? { item: c.item } : {}),
    path: c.path,
    ...patchLineCounts(c.patch),
  }));
  const upstream: Record<string, string> = {};
  for (const id of args.upstreamIds) {
    const r = args.results[id];
    if (r?.status === "complete") upstream[id] = r.summary;
  }
  const ctx: QuestionContext = {
    flow: args.flowName,
    step: args.stepId,
    values: { ...values },
    changes,
    upstream,
    ...(args.payload && Object.keys(args.payload).length ? { payload: args.payload } : {}),
    text: "",
  };
  ctx.text = renderQuestionContext(ctx, args.maxBytes);
  return ctx;
}

const json = (v: unknown): string => {
  try { return JSON.stringify(v) ?? String(v); } catch { return String(v); }
};

/**
 * Render the block body, trimmed to `maxBytes` in priority order: payload,
 * values, upstream summaries, changed files. A cut line or section ends with
 * a truncation marker.
 */
export function renderQuestionContext(c: Omit<QuestionContext, "text">, maxBytes: number): string {
  const sections: Array<{ title: string; lines: string[] }> = [
    { title: "payload", lines: Object.entries(c.payload ?? {}).map(([k, v]) => `  ${k}: ${json(v)}`) },
    { title: "values", lines: Object.entries(c.values).map(([k, v]) => `  ${k} = ${json(v)}`) },
    { title: "upstream", lines: Object.entries(c.upstream).map(([k, s]) => `  ${k}: ${s}`) },
    {
      title: "changes",
      lines: c.changes.map((x) => `  ${x.path} +${x.added} -${x.removed} (${x.step}${x.item !== undefined ? `[${x.item}]` : ""})`),
    },
  ];
  const out: string[] = [`flow: ${c.flow}, step: ${c.step}`];
  let used = Buffer.byteLength(out[0]);
  for (const s of sections) {
    if (s.lines.length === 0) continue;
    if (used + s.title.length + 2 > maxBytes) {
      out.push(`…[truncated: ${s.title} omitted]`);
      continue;
    }
    out.push(`${s.title}:`);
    used += s.title.length + 2;
    for (let i = 0; i < s.lines.length; i++) {
      const line = s.lines[i];
      const size = Buffer.byteLength(line) + 1;
      if (used + size <= maxBytes) {
        out.push(line);
        used += size;
        continue;
      }
      const room = maxBytes - used;
      if (room > 40) {
        out.push(`${Buffer.from(line).subarray(0, room - 40).toString()}…[truncated: original ${Buffer.byteLength(line)} bytes]`);
        used = maxBytes;
      }
      const rest = s.lines.length - i - (room > 40 ? 1 : 0);
      if (rest > 0) out.push(`  …[truncated: ${rest} more]`);
      break;
    }
  }
  return out.join("\n");
}

/** Fence `body` with a backtick run longer than any inside it (min 3). */
export function fenceData(body: string): string {
  const longest = Math.max(0, ...[...body.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${body}\n${fence}`;
}
