/**
 * Code node executor — runs a TypeScript handler module as a DAG step.
 *
 * Implements the code step execution contract from the add-code-node spec:
 * - Resolves handler path (convention or explicit target)
 * - Expands input templates
 * - Imports the handler via dynamic import (pi's jiti handles .ts at runtime)
 * - Validates & coerces the returned outputs
 * - Maps result to AgentResult
 * - Implements soft-timeout
 * - Routes FlowHardError as hard failure; everything else as soft failure
 */

import type { CodeStep, CodeDecisionStep, AgentResult, CodeAskResult, CodeAskSpec, CodeNodeContext, ContextKeyDecl, FailureInfo, NodeKind, StepResultValue, AgentStartedExtra } from "./types.js";
import type { QuestionResult, QuestionSpec } from "./flow-mailbox.js";
import { classifyThrownError } from "./failure.js";
import { resolveCodeInput } from "./execution.js";
import { matchesContextType } from "./flow-parser-yaml.js";
import { askParentArgsProblem } from "./tools/ask-parent.js";
import { existsSync } from "node:fs";
import { resolve, join, dirname } from "node:path";

// ---- Lean interfaces (avoids circular imports with flow-execution.ts) -------

/** The parts of FlowContext the executor needs. */
export interface CodeNodeFlowCtx {
  task: string;
  flowInput?: Record<string, unknown>;
  results: Record<string, StepResultValue>;
  loopCounters: Record<string, number>;
  loopMaxIterations: Record<string, number>;
  /** Run context (change: flow-context-and-parent-asks). */
  runContext?: Record<string, unknown>;
}

/** The parts of FlowRunOptions the executor needs. */
export interface CodeNodeExecOptions {
  cwd: string;
  signal?: AbortSignal;
  /** Declared run-context keys (change: flow-context-and-parent-asks). */
  flow?: { context?: ContextKeyDecl[] };
  /** Parent-attached run: the code node's ask / tell go here. */
  parent?: {
    ask: (spec: QuestionSpec, signal?: AbortSignal) => Promise<QuestionResult>;
    tell?: (stepId: string, text: string) => boolean;
  };
  onAgentStarted?: (agentName: string, stepId: string, resolvedModel?: string, extra?: AgentStartedExtra) => void;
  onAgentComplete?: (agentName: string, stepId: string, result: AgentResult, extra?: { nodeKind?: NodeKind; target?: string }) => void;
  onAssistantText?: (agentName: string, stepId: string, text: string) => void;
}

// ---- ctx.parent.ask (change: flow-context-and-parent-asks) -------------------

/**
 * A code node's question: validates synchronously (throws), resolves
 * `no-parent` at once in a detached run, and never rejects otherwise.
 */
function codeAsk(spec: CodeAskSpec, stepId: string, options: CodeNodeExecOptions, nodeSignal: AbortSignal): Promise<CodeAskResult> {
  const problem = askParentArgsProblem({
    question: spec?.question, options: spec?.options, allowCustom: spec?.allowCustom, timeout_s: spec?.timeoutS, default: spec?.default,
  });
  if (problem) throw new Error(`ctx.parent.ask: ${problem}`);
  if (!options.parent) return Promise.resolve({ via: "no-parent" });
  const signal = spec.signal ? AbortSignal.any([nodeSignal, spec.signal]) : nodeSignal;
  return options.parent.ask({
    stepId,
    agent: stepId,
    kind: "code",
    question: spec.question.trim(),
    ...(spec.options ? { options: spec.options } : {}),
    ...(spec.multiSelect ? { multiSelect: true } : {}),
    ...(spec.allowCustom ? { allowCustom: true } : {}),
    ...(spec.timeoutS ? { timeoutS: spec.timeoutS } : {}),
    ...(spec.default !== undefined ? { default: spec.default } : {}),
    ...(spec.context && typeof spec.context === "object" ? { payload: spec.context } : {}),
  }, signal).then((r): CodeAskResult => {
    if (r.via === "reply") return { via: "reply", answer: r.answer, ...(r.notes !== undefined ? { notes: r.notes } : {}) };
    if (r.via === "timeout") return { via: "timeout", ...(r.answer !== undefined ? { answer: r.answer } : {}) };
    return { via: "cancel" };
  }, (): CodeAskResult => ({ via: "cancel" }));
}

// ---- Main executor ---------------------------------------------------------

export async function executeCodeStep(
  step: CodeStep | CodeDecisionStep,
  ctx: CodeNodeFlowCtx,
  options: CodeNodeExecOptions,
  flowName: string,
  flowSource: string,
): Promise<AgentResult> {
  // A `code-decision` node runs identically to `code` but reserves a `branch`
  // output for routing. Tag lifecycle events with its kind and allow `branch`
  // through the otherwise-strict undeclared-key check.
  const isDecision = step.stepType === "code-decision";
  const nodeKind: NodeKind = isDecision ? "code-decision" : "code";
  // ── Resolve handler path ─────────────────────────────────────────────────
  // Convention handlers are co-located with the flow: `<flowDir>/<id>.ts`,
  // where `<flowDir> = dirname(flow.source)`. An explicit `target:` overrides
  // (resolved against cwd). `flowName` is the command id, used only for ctx.
  let handlerPath: string;
  if (step.target) {
    handlerPath = resolve(options.cwd, step.target);
  } else if (flowSource) {
    handlerPath = join(dirname(flowSource), `${step.id}.ts`);
  } else {
    // No target and no flow source: cannot locate a convention handler. Fail
    // loudly rather than silently resolving to a wrong path.
    const lifecycle = { nodeKind, target: undefined };
    options.onAgentStarted?.(step.id, step.id, undefined, lifecycle);
    const noSource = makeSoftFailure(
      `Code node "${step.id}": cannot locate handler — the flow has no source path and the node has no \`target:\`. Set an explicit \`target:\`.`,
    );
    options.onAgentComplete?.(step.id, step.id, noSource, lifecycle);
    return noSource;
  }
  // Lifecycle `extra`: the node's kind drives card rendering; `target` lets a
  // live/replayed code card show which handler ran. Reused across all
  // started/complete callbacks below.
  const lifecycle = { nodeKind, target: handlerPath };

  // ── Lifecycle: started ────────────────────────────────────────────────────
  options.onAgentStarted?.(step.id, step.id, undefined, lifecycle);

  // ── Missing handler check ────────────────────────────────────────────────
  if (!existsSync(handlerPath)) {
    const templatePath = handlerPath + ".default";
    const missingResult = makeSoftFailure(
      `Code node "${step.id}": handler file not found at "${handlerPath}".\n` +
      `Copy the template and implement the default export:\n` +
      `  cp "${templatePath}" "${handlerPath}"\n` +
      `Then implement the default export function.`,
    );
    options.onAgentComplete?.(step.id, step.id, missingResult, lifecycle);
    return missingResult;
  }

  // ── Build inputs via template expansion ──────────────────────────────────
  const templateCtx = {
    task: ctx.task,
    inputs: {} as Record<string, string>,
    results: ctx.results,
    loopCounters: ctx.loopCounters,
    loopMaxIterations: ctx.loopMaxIterations, flowInput: ctx.flowInput, context: ctx.runContext,
  };
  const input: Record<string, unknown> = {};
  if (step.inputs) {
    for (const [key, template] of Object.entries(step.inputs)) {
      // Typed delivery (Option A): a whole-value reference arrives typed;
      // an embedded reference arrives as a JIT-serialized string.
      input[key] = resolveCodeInput(template, templateCtx);
    }
  }

  // ── Build CodeNodeContext ─────────────────────────────────────────────────
  let summaryValue: string | undefined;
  const nodeController = new AbortController();

  // Propagate outer abort signal
  if (options.signal) {
    if (options.signal.aborted) {
      nodeController.abort();
    } else {
      options.signal.addEventListener("abort", () => nodeController.abort(), { once: true });
    }
  }

  // Run-context writes are buffered and applied only if the node completes.
  const contextWrites: Record<string, unknown> = {};
  const writable = new Map((options.flow?.context ?? [])
    .filter((k) => (step.writes_context ?? []).includes(k.name))
    .map((k) => [k.name, k] as const));

  const codeCtx: CodeNodeContext = {
    signal: nodeController.signal,
    cwd: options.cwd,
    logger: (msg: string) => { options.onAssistantText?.(step.id, step.id, msg); },
    setSummary: (text: string) => { summaryValue = text; },
    flowName,
    stepId: step.id,
    task: ctx.task,
    context: {
      get: (key) => (key in contextWrites ? contextWrites[key] : ctx.runContext?.[key]),
      set: (key, value) => {
        const decl = writable.get(key);
        if (!decl) {
          throw new Error(key === "changes"
            ? `ctx.context.set: "changes" is read-only (the engine records file changes there)`
            : `ctx.context.set: step "${step.id}" may not write "${key}" — add it to writes_context (and the flow's context:)`);
        }
        if (!matchesContextType(value, decl.type)) throw new Error(`ctx.context.set: "${key}" must be a ${decl.type}`);
        contextWrites[key] = value;
      },
    },
    parent: {
      ask: (spec) => codeAsk(spec, step.id, options, nodeController.signal),
      tell: (text) => options.parent?.tell?.(step.id, String(text)) ?? false,
    },
  };

  // ── Import handler module ─────────────────────────────────────────────────
  let handlerModule: any;
  try {
    handlerModule = await import(handlerPath);
  } catch (err) {
    const importErr = makeSoftFailure(
      `Code node "${step.id}": failed to import handler "${handlerPath}": ${(err as Error).message}`,
    );
    options.onAgentComplete?.(step.id, step.id, importErr, lifecycle);
    return importErr;
  }

  const handler = handlerModule.default;
  if (typeof handler !== "function") {
    const noExportErr = makeSoftFailure(
      `Code node "${step.id}": handler has no default export function (got ${typeof handler})`,
    );
    options.onAgentComplete?.(step.id, step.id, noExportErr, lifecycle);
    return noExportErr;
  }

  // ── Execute with optional soft timeout ────────────────────────────────────
  let rawReturn: unknown;
  try {
    rawReturn = await executeWithTimeout(handler, input, codeCtx, step, nodeController);
  } catch (err: any) {
    // Timeout is a SOFT deadline; a thrown FlowHardError classifies HARD,
    // any other throw classifies SOFT (per node-failure-model).
    let info: FailureInfo;
    if (err?.isTimeout) {
      info = { outcome: "soft", message: `Code node "${step.id}": timeout after ${step.timeout}ms`, source: "code_timeout" };
    } else {
      const base = classifyThrownError(err);
      info = { ...base, message: `Code node "${step.id}": handler threw: ${base.message}` };
    }
    const throwResult = makeFailure(info);
    options.onAgentComplete?.(step.id, step.id, throwResult, lifecycle);
    return throwResult;
  }

  // ── Validate and coerce outputs ───────────────────────────────────────────
  const declaredNames = (step.outputs ?? []).map((o) => o.name);
  const returned = rawReturn as Record<string, unknown>;
  const typedOutputs: Record<string, unknown> = {};

  // code-decision: pull the reserved `branch` routing key out before data-output
  // validation. It is required, must be a string, and is never a declared data
  // output. The resolved branch travels to the router via finishParams.branch.
  let decisionBranch: string | undefined;
  let decisionRoutes: Array<{ branch: string; items?: unknown[] }> | undefined;
  const multi = isDecision && (step as CodeDecisionStep).multi === true;
  const ROUTING_KEYS = ["branch", "branches", "routes"];
  if (multi) {
    // Multi return contract (change: multi-route-decisions, D9): exactly one
    // routing key; types; off-map labels (hard); duplicates; items only on
    // fan-out branches. The cap and for_each expansion are checked by the router.
    const fail = (msg: string, hard = false) => {
      const r = hard
        ? makeFailure({ outcome: "hard", message: `Code node "${step.id}": ${msg}`, source: "code_decision_off_map_branch" })
        : makeSoftFailure(`Code node "${step.id}": ${msg}`);
      options.onAgentComplete?.(step.id, step.id, r, lifecycle);
      return r;
    };
    const present = ROUTING_KEYS.filter((k) => returned[k] !== undefined && returned[k] !== null);
    if (present.length !== 1) {
      return fail(present.length === 0
        ? `missing routing key: a multi code-decision handler must return exactly one of { branch }, { branches } or { routes }`
        : `more than one routing key (${present.join(", ")}): return exactly one of branch, branches or routes`);
    }
    const key = present[0];
    const v = returned[key];
    let routes: Array<{ branch: string; items?: unknown }>;
    if (key === "branch") {
      if (typeof v !== "string") return fail(`"branch" must be a string (got ${typeof v})`);
      routes = [{ branch: v }];
    } else if (key === "branches") {
      if (!Array.isArray(v) || v.some((b) => typeof b !== "string")) return fail(`"branches" must be an array of branch names`);
      routes = (v as string[]).map((b) => ({ branch: b }));
    } else {
      if (!Array.isArray(v) || v.some((r) => !r || typeof r !== "object" || typeof (r as any).branch !== "string")) {
        return fail(`"routes" must be an array of { branch, items? }`);
      }
      routes = (v as Array<{ branch: string; items?: unknown }>).map((r) => ({ branch: r.branch, ...(r.items !== undefined ? { items: r.items } : {}) }));
      const notArray = routes.find((r) => r.items !== undefined && !Array.isArray(r.items));
      if (notArray) return fail(`route "${notArray.branch}": "items" must be an array`);
    }
    const branchesMap = (step as CodeDecisionStep).branches;
    const offMap = routes.filter((r) => !(r.branch in branchesMap)).map((r) => r.branch);
    if (offMap.length) {
      return fail(`branch ${offMap.map((b) => `"${b}"`).join(", ")} is not in the branches map. Valid branches: ${Object.keys(branchesMap).join(", ")}`, true);
    }
    const labels = routes.map((r) => r.branch);
    const dup = labels.filter((l, i) => labels.indexOf(l) !== i);
    if (dup.length) return fail(`duplicate branch ${[...new Set(dup)].map((b) => `"${b}"`).join(", ")}`);
    const fanout = (step as CodeDecisionStep).branchFanout ?? {};
    const stray = routes.find((r) => r.items !== undefined && !fanout[r.branch]);
    if (stray) return fail(`route "${stray.branch}" has items but branch "${stray.branch}" is not a fan-out branch (declare for_each)`);
    decisionRoutes = routes as Array<{ branch: string; items?: unknown[] }>;
  } else if (isDecision) {
    const rawBranch = returned.branch;
    if (rawBranch === undefined || rawBranch === null) {
      const missingBranch = makeSoftFailure(`Code node "${step.id}": missing reserved "branch" output (a code-decision handler must return { branch: ... })`);
      options.onAgentComplete?.(step.id, step.id, missingBranch, lifecycle);
      return missingBranch;
    }
    if (typeof rawBranch !== "string") {
      const badBranch = makeSoftFailure(`Code node "${step.id}": reserved "branch" output must be a string (got ${typeof rawBranch})`);
      options.onAgentComplete?.(step.id, step.id, badBranch, lifecycle);
      return badBranch;
    }
    decisionBranch = rawBranch;
  }

  // All declared keys must be present
  for (const name of declaredNames) {
    if (!(name in returned)) {
      const contractErr = makeSoftFailure(`Code node "${step.id}": missing declared output "${name}"`);
      options.onAgentComplete?.(step.id, step.id, contractErr, lifecycle);
      return contractErr;
    }
  }

  // No undeclared extra keys (the reserved `branch` key is allowed on code-decision)
  for (const key of Object.keys(returned)) {
    if (key === "branch" && isDecision) continue;
    if (multi && ROUTING_KEYS.includes(key)) continue;
    if (!declaredNames.includes(key)) {
      const extraErr = makeSoftFailure(`Code node "${step.id}": undeclared output key "${key}" — remove it or add it to outputs:`);
      options.onAgentComplete?.(step.id, step.id, extraErr, lifecycle);
      return extraErr;
    }
  }

  // Store each declared output with its real type. Structured returns
  // (object/array) are allowed (change: flow-typed-io-and-run-state); a `bigint`
  // is still narrowed to string since it is not JSON-serializable.
  for (const name of declaredNames) {
    const val = returned[name];
    typedOutputs[name] = typeof val === "bigint" ? String(val) : val;
  }

  // ── Build AgentResult ─────────────────────────────────────────────────────
  const summary =
    summaryValue ??
    (declaredNames.length > 0
      ? `Code node ${step.id} completed with outputs: ${declaredNames.join(", ")}`
      : `Code node ${step.id} completed`);

  const successResult: AgentResult = {
    success: true,
    output: JSON.stringify(typedOutputs),
    stderr: "",
    exitCode: 0,
    result: {
      status: "complete",
      files: [],
      artifacts: "",
      summary,
    },
    toolCalls: [],
    duration: 0,
    tokens: { input: 0, output: 0 },
    typedOutputs,
    ...(Object.keys(contextWrites).length ? { contextWrites } : {}),
    outcome: "success",
    // code-decision surfaces its chosen branch to the router the same way an
    // agent-decision does (via finishParams.branch); data outputs stay separate.
    ...(decisionBranch !== undefined ? { finishParams: { branch: decisionBranch } } : {}),
    ...(decisionRoutes !== undefined ? { finishParams: { routes: decisionRoutes } } : {}),
  };
  options.onAgentComplete?.(step.id, step.id, successResult, lifecycle);
  return successResult;
}

// ---- Helpers ---------------------------------------------------------------

async function executeWithTimeout(
  handler: Function,
  input: Record<string, unknown>,
  codeCtx: CodeNodeContext,
  step: CodeStep | CodeDecisionStep,
  nodeController: AbortController,
): Promise<unknown> {
  const handlerPromise = (handler as (i: any, c: any) => Promise<unknown>)(input, codeCtx);

  if (step.timeout === undefined) return handlerPromise;

  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => {
      nodeController.abort();
      const err = new Error(`timeout`) as any;
      err.isTimeout = true;
      reject(err);
    }, step.timeout);

    handlerPromise.then(
      (val) => { clearTimeout(timer); resolve(val); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

function makeSoftFailure(message: string, source = "code_node"): AgentResult {
  return makeFailure({ outcome: "soft", message, source });
}

/**
 * Build a failed AgentResult carrying the node-failure-model outcome
 * (`soft` or `hard`) so the DAG scheduler routes/halts via resolveRouteOutcome.
 */
function makeFailure(info: FailureInfo): AgentResult {
  return {
    success: false,
    output: info.message,
    stderr: "",
    exitCode: 1,
    result: {
      status: "error",
      files: [],
      artifacts: "",
      summary: info.message,
    },
    toolCalls: [],
    duration: 0,
    tokens: { input: 0, output: 0 },
    outcome: info.outcome,
    failureInfo: info,
  };
}
