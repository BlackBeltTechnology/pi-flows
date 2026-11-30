// ---------------------------------------------------------------------------
// Flow Parser (YAML) -- Parses .yaml flow files
//
// Uses the `yaml` npm package for correct YAML parsing. Maps parsed YAML
// objects to typed FlowStep/FlowConfig structures.
// ---------------------------------------------------------------------------

import type {
  ContextKeyDecl,
  FlowConfig,
  FlowInputDecl,
  FlowStep,
  AgentStep,
  CodeStep,
  CodeDecisionStep,
  ForkStep,
  AgentDecisionStep,
  BranchFanout,
} from "./types.js";
import { readFileSync } from "node:fs";
import { parseDeciderSpec } from "./decider/chain.js";
import { parse as parseYaml } from "yaml";

// ---- Public API ------------------------------------------------------------

/**
 * Parse a .yaml flow file from disk.
 */
export function parseFlowYamlFile(filePath: string): FlowConfig {
  const content = readFileSync(filePath, "utf-8");
  return parseFlowYamlString(content, filePath);
}

/**
 * Parse a .yaml flow string directly.
 */
export function parseFlowYamlString(content: string, source: string): FlowConfig {
  const doc = parseYaml(content);

  if (!doc || typeof doc !== "object") {
    throw new Error(`Flow YAML is empty or not a mapping: ${source}`);
  }

  const name = requireString(doc, "name", source);
  const description = requireString(doc, "description", source);
  const max_concurrent = doc.max_concurrent !== undefined ? toInt(doc.max_concurrent, source) : undefined;
  const task_required = doc.task_required === true || doc.task_required === "true";
  const task_prompt = doc.task_prompt ? String(doc.task_prompt) : undefined;
  const inputs = parseFlowInputs(doc.inputs, source);

  const rawSteps = doc.steps;
  if (!Array.isArray(rawSteps)) {
    throw new Error(`Flow YAML must have a "steps" array: ${source}`);
  }

  const steps: FlowStep[] = rawSteps.map((raw: any, i: number) => parseStep(raw, i, source));

  return {
    name,
    description,
    ...(max_concurrent !== undefined ? { max_concurrent } : {}),
    ...(task_required ? { task_required } : {}),
    ...(task_prompt ? { task_prompt } : {}),
    ...(inputs ? { inputs } : {}),
    ...(doc.decision_agent ? { decision_agent: String(doc.decision_agent) } : {}),
    ...(doc.decider !== undefined ? { decider: parseDecider(doc.decider, source) } : {}),
    ...(doc.ask !== undefined ? { ask: parseAsk(doc.ask, `Flow (${source})`) } : {}),
    ...(doc.parent !== undefined ? { parent: parseParent(doc.parent, source) } : {}),
    ...(doc.context !== undefined ? { context: parseContextDecls(doc.context, source) } : {}),
    steps,
    source,
  };
}

const VALID_INPUT_TYPES = new Set(["string", "number", "boolean", "object", "array"]);

/** Parse the optional flow-level `inputs:` schema. (flow-typed-io-and-run-state) */
function parseFlowInputs(raw: any, source: string): Record<string, FlowInputDecl> | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Flow "inputs" must be a mapping of name -> { type, required? }: ${source}`);
  }
  const out: Record<string, FlowInputDecl> = {};
  for (const [k, v] of Object.entries(raw as Record<string, any>)) {
    const t = v?.type;
    if (!t || typeof t !== "string" || !VALID_INPUT_TYPES.has(t)) {
      throw new Error(`Flow input "${k}" needs a valid "type" (string|number|boolean|object|array): ${source}`);
    }
    out[k] = { type: t as FlowInputDecl["type"], ...(v.required === true ? { required: true } : {}) };
  }
  return out;
}

// ---- Step parsing ----------------------------------------------------------

function parseStep(raw: any, index: number, source: string): FlowStep {
  if (!raw || typeof raw !== "object") {
    throw new Error(`Step ${index} is not an object: ${source}`);
  }

  const id = raw.id;
  if (!id || typeof id !== "string") {
    throw new Error(`Step ${index} missing "id" field: ${source}`);
  }

  // Every step MUST declare its type explicitly; the parser does not infer.
  const stepType = raw.type as string | undefined;
  if (!stepType || typeof stepType !== "string") {
    throw new Error(
      `Step "${id}" missing required "type" field. ` +
      `Declare one of: agent, agent-decision, code, code-decision, fork: ${source}`,
    );
  }

  // Removed step types: actionable migration errors (see unify-decision-routing).
  if (stepType === "conditional") {
    throw new Error(
      `Step "${id}": step type "conditional" was removed. Replace with type: code-decision — ` +
      `read the checked value as a handler input and return { branch: "present" } or { branch: "absent" }, ` +
      `with branches: { present: <present-target>, absent: <absent-target> }: ${source}`,
    );
  }
  if (stepType === "agent-loop-decision") {
    throw new Error(
      `Step "${id}": step type "agent-loop-decision" was removed. Replace with type: agent-decision — ` +
      `move loop_target and exit_target into branches: (e.g. branches: { rework: <loop_target>, done: <exit_target> }) ` +
      `and keep max_iterations: ${source}`,
    );
  }

  if (raw.ask !== undefined && (stepType === "code" || stepType === "code-decision")) {
    throw new Error(
      `Step "${id}": "ask" is not allowed on ${stepType} steps — a code node asks exactly when its handler calls ctx.parent.ask: ${source}`,
    );
  }

  if (raw.writes_context !== undefined && stepType === "fork") {
    throw new Error(`Step "${id}": writes_context is not allowed on fork steps: ${source}`);
  }

  const step = parseTypedStep(stepType, raw, id, source);
  if (raw.ask !== undefined) (step as { ask?: boolean }).ask = parseAsk(raw.ask, `Step "${id}" (${source})`);
  if (raw.writes_context !== undefined) {
    const w = raw.writes_context;
    if (!Array.isArray(w) || w.some((k: unknown) => typeof k !== "string")) {
      throw new Error(`Step "${id}": writes_context must be a list of context key names: ${source}`);
    }
    (step as { writes_context?: string[] }).writes_context = w.map(String);
  }
  return step;
}

const CONTEXT_TYPES = new Set(["string", "number", "boolean", "object", "array"]);
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** Does `value` have the declared context type? (change: flow-context-and-parent-asks) */
export function matchesContextType(value: unknown, type: ContextKeyDecl["type"]): boolean {
  switch (type) {
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "boolean": return typeof value === "boolean";
    case "array": return Array.isArray(value);
    case "object": return !!value && typeof value === "object" && !Array.isArray(value);
  }
}

/** Parse the flow-level `context:` key list (change: flow-context-and-parent-asks). */
function parseContextDecls(raw: unknown, source: string): ContextKeyDecl[] {
  const where = `Flow context (${source})`;
  if (!Array.isArray(raw)) throw new Error(`${where}: context must be a list of { name, type?, description?, default? }`);
  const seen = new Set<string>();
  return raw.map((entry: any) => {
    const name = entry?.name;
    if (typeof name !== "string" || !IDENTIFIER.test(name)) {
      throw new Error(`${where}: context key name ${JSON.stringify(name)} must be a valid JavaScript identifier`);
    }
    if (name === "changes") throw new Error(`${where}: "changes" is a reserved context key (the engine records file changes there)`);
    if (seen.has(name)) throw new Error(`${where}: duplicate context key "${name}"`);
    seen.add(name);
    const type = entry.type ?? "string";
    if (!CONTEXT_TYPES.has(type)) throw new Error(`${where}: context key "${name}" has unknown type "${type}" (use string|number|boolean|object|array)`);
    const decl: ContextKeyDecl = { name, type };
    if (entry.description !== undefined) decl.description = String(entry.description);
    if (entry.default !== undefined) {
      if (!matchesContextType(entry.default, type)) {
        throw new Error(`${where}: default of context key "${name}" is not a ${type}`);
      }
      decl.default = entry.default;
    }
    return decl;
  });
}

/** `parent: required | optional` (change: flow-context-and-parent-asks). */
function parseParent(value: unknown, source: string): "required" | "optional" {
  if (value === "required" || value === "optional") return value;
  throw new Error(`Flow (${source}): parent must be required or optional, got ${JSON.stringify(value)}`);
}

/** The ask switch is a boolean (change: flow-context-and-parent-asks). */
function parseAsk(value: unknown, where: string): boolean {
  if (value === true || value === false) return value;
  throw new Error(`${where}: ask must be true or false, got ${JSON.stringify(value)}`);
}

function parseTypedStep(stepType: string, raw: any, id: string, source: string): FlowStep {
  switch (stepType) {
    case "agent": return parseAgentStep(raw, source);
    case "code": return parseCodeStep(raw, source);
    case "code-decision": return parseCodeDecisionStep(raw, source);
    case "fork": return parseForkStep(raw, source);
    case "agent-decision": return parseAgentDecisionStep(raw, source);
    default:
      throw new Error(`Unknown step type "${stepType}" for step "${id}": ${source}`);
  }
}

function parseAgentStep(raw: any, source: string): AgentStep {
  const step: AgentStep = {
    stepType: "agent",
    id: raw.id,
    agent: requireString(raw, "agent", source),
  };

  if (raw.task) step.task = String(raw.task);
  if (raw.output) step.output = String(raw.output);
  if (raw.on_error) step.on_error = String(raw.on_error);

  if (raw.blockedBy) {
    step.blockedBy = Array.isArray(raw.blockedBy)
      ? raw.blockedBy.map(String)
      : [String(raw.blockedBy)];
  }

  if (raw.inputs && typeof raw.inputs === "object") {
    step.inputs = {};
    for (const [k, v] of Object.entries(raw.inputs)) {
      step.inputs[k] = String(v);
    }
  }

  return step;
}

function parseForkStep(raw: any, source: string): ForkStep {
  const step: ForkStep = {
    stepType: "fork",
    id: raw.id,
    question: requireString(raw, "question", source),
    options: Array.isArray(raw.options)
      ? raw.options.map(String)
      : [String(raw.options)],
    branches: {},
  };

  const fb = parseBranches(raw.branches, raw.id, source);
  step.branches = fb.branches;
  if (fb.branchMeans) step.branchMeans = fb.branchMeans;
  if (raw.decider !== undefined) step.decider = parseDecider(raw.decider, source);
  const forkState = parseState(raw.state, raw.id, source);
  if (forkState) step.state = forkState;

  if (raw.allowCustom === true || raw.allowCustom === "true") step.allowCustom = true;
  if (raw.multiSelect === true || raw.multiSelect === "true") step.multiSelect = true;
  if (raw.agent) step.agent = String(raw.agent);
  if (raw.task) step.task = String(raw.task);
  if (raw.on_error) step.on_error = String(raw.on_error);
  parseForkAsk(raw, step, source);
  if (raw.ask_context !== undefined) {
    const ac = raw.ask_context;
    if (!ac || typeof ac !== "object" || Array.isArray(ac)) {
      throw new Error(`Fork "${raw.id}" (${source}): ask_context must be a mapping of name -> template`);
    }
    step.ask_context = Object.fromEntries(Object.entries(ac).map(([k, v]) => [k, String(v)]));
  }

  return step;
}

/**
 * Fork `ask_timeout_s` + `ask_default`: a timeout needs a default; a default
 * alone is the fork's first fallback (change: flow-context-and-parent-asks).
 * Timeout an integer 1..86400; default among the options (each entry of a
 * list for multiSelect). See change: add-flow-parent-mailbox.
 */
function parseForkAsk(raw: any, step: ForkStep, source: string): void {
  const hasT = raw.ask_timeout_s !== undefined;
  const hasD = raw.ask_default !== undefined;
  if (!hasT && !hasD) return;
  const where = `Fork "${raw.id}" (${source})`;
  if (!hasD) throw new Error(`${where}: ask_timeout_s needs ask_default`);
  const t = hasT ? Number(raw.ask_timeout_s) : undefined;
  if (t !== undefined && (!Number.isInteger(t) || t < 1 || t > 86400)) {
    throw new Error(`${where}: ask_timeout_s must be an integer from 1 to 86400`);
  }
  const d: string[] = Array.isArray(raw.ask_default) ? raw.ask_default.map(String) : [String(raw.ask_default)];
  if (Array.isArray(raw.ask_default) && !step.multiSelect) throw new Error(`${where}: a list ask_default needs multiSelect`);
  const bad = d.filter((x) => !step.options.includes(x));
  if (bad.length || d.length === 0) {
    throw new Error(`${where}: ask_default must be one of the options (${step.options.join(", ")}), got ${bad.join(", ") || "nothing"}`);
  }
  if (t !== undefined) step.ask_timeout_s = t;
  step.ask_default = Array.isArray(raw.ask_default) ? d : d[0];
}

function parseAgentDecisionStep(raw: any, source: string): AgentDecisionStep {
  const { branches, branchMeans, branchFanout } = parseBranches(raw.branches, raw.id, source);

  const step: AgentDecisionStep = {
    stepType: "agent-decision",
    id: raw.id,
    task: requireString(raw, "task", source),
    branches,
  };
  if (branchMeans) step.branchMeans = branchMeans;
  if (raw.multi === true || raw.multi === "true") step.multi = true;
  if (branchFanout) step.branchFanout = branchFanout;
  if (raw.agent) step.agent = String(raw.agent);
  if (raw.on_error) step.on_error = String(raw.on_error);
  if (raw.decider !== undefined) step.decider = parseDecider(raw.decider, source);
  const state = parseState(raw.state, raw.id, source);
  if (state) step.state = state;
  if (raw.max_iterations !== undefined) step.max_iterations = toInt(raw.max_iterations, source);
  return step;
}

function parseCodeDecisionStep(raw: any, source: string): CodeDecisionStep {
  const { branches, branchMeans, branchFanout } = parseBranches(raw.branches, raw.id, source);

  const step: CodeDecisionStep = {
    stepType: "code-decision",
    id: raw.id,
    branches,
  };
  if (branchMeans) step.branchMeans = branchMeans;
  if (raw.multi === true || raw.multi === "true") step.multi = true;
  if (branchFanout) step.branchFanout = branchFanout;

  if (raw.target) step.target = String(raw.target);
  if (raw.on_error) step.on_error = String(raw.on_error);
  if (raw.max_iterations !== undefined) step.max_iterations = toInt(raw.max_iterations, source);
  if (raw.timeout !== undefined) step.timeout = toInt(raw.timeout, source);

  if (raw.blockedBy) {
    step.blockedBy = Array.isArray(raw.blockedBy)
      ? raw.blockedBy.map(String)
      : [String(raw.blockedBy)];
  }

  if (raw.inputs && typeof raw.inputs === "object") {
    step.inputs = {};
    for (const [k, v] of Object.entries(raw.inputs)) {
      step.inputs[k] = String(v);
    }
  }

  if (raw.outputs && Array.isArray(raw.outputs)) {
    step.outputs = raw.outputs.map((output: any) => ({
      name: typeof output === "string" ? output : String(output.name ?? output),
    }));
  }

  return step;
}

function parseCodeStep(raw: any, source: string): CodeStep {
  const step: CodeStep = {
    stepType: "code",
    id: raw.id,
  };

  if (raw.target) step.target = String(raw.target);
  if (raw.on_error) step.on_error = String(raw.on_error);
  if (raw.timeout !== undefined) step.timeout = toInt(raw.timeout, source);

  if (raw.blockedBy) {
    step.blockedBy = Array.isArray(raw.blockedBy)
      ? raw.blockedBy.map(String)
      : [String(raw.blockedBy)];
  }

  if (raw.inputs && typeof raw.inputs === "object") {
    step.inputs = {};
    for (const [k, v] of Object.entries(raw.inputs)) {
      step.inputs[k] = String(v);
    }
  }

  if (raw.outputs && Array.isArray(raw.outputs)) {
    step.outputs = raw.outputs.map((output: any) => ({
      name: typeof output === "string" ? output : String(output.name ?? output),
    }));
  }

  return step;
}

// ---- Decision helpers (classifier-decisions) -------------------------------

/** Branch values: a target stepId string, or `{ to, means }` (normalised). */
function parseBranches(
  raw: any,
  stepId: string,
  source: string,
): { branches: Record<string, string>; branchMeans?: Record<string, string>; branchFanout?: Record<string, BranchFanout> } {
  const branches: Record<string, string> = {};
  const means: Record<string, string> = {};
  const fanout: Record<string, BranchFanout> = {};
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const to = (v as any).to;
        if (to === undefined || to === null || String(to) === "") {
          throw new Error(`Step "${stepId}": branch "${k}" object form needs a "to" target ({ to: <step>, means: <text> }): ${source}`);
        }
        branches[k] = String(to);
        const m = (v as any).means;
        if (m !== undefined && m !== null && String(m) !== "") means[k] = String(m);
        const fe = (v as any).for_each;
        if (fe !== undefined && fe !== null && String(fe) !== "") {
          fanout[k] = { for_each: String(fe) };
          const mi = (v as any).max_items;
          if (mi !== undefined) fanout[k].max_items = Number(mi);
        }
      } else {
        branches[k] = String(v);
      }
    }
  }
  return {
    branches,
    ...(Object.keys(means).length ? { branchMeans: means } : {}),
    ...(Object.keys(fanout).length ? { branchFanout: fanout } : {}),
  };
}

function parseDecider(raw: any, source: string) {
  try {
    return parseDeciderSpec(raw);
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}: ${source}`, { cause: err });
  }
}

function parseState(raw: any, stepId: string, source: string): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Step "${stepId}": "state" must be a mapping of name -> value: ${source}`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) out[k] = String(v);
  return out;
}

// ---- Utility ---------------------------------------------------------------

function requireString(obj: any, key: string, source: string): string {
  const val = obj[key];
  if (val === undefined || val === null) {
    throw new Error(`Flow YAML missing required field "${key}": ${source}`);
  }
  return String(val);
}

function toInt(val: any, source: string): number {
  const n = parseInt(String(val), 10);
  if (isNaN(n)) {
    throw new Error(`Expected integer but got "${val}": ${source}`);
  }
  return n;
}
