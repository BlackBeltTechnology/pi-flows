// ---------------------------------------------------------------------------
// Guard Extension -- Sandboxes spawned subagent sessions
//
// Primary API: createGuardExtension(options) — parameterized factory for
// in-process SDK sessions. No env vars, no temp files.
//
// Legacy: guardExtension() default export — reads env vars for backward
// compatibility with direct --extension guard.ts usage.
// ---------------------------------------------------------------------------

import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { AccessRules, AgentOutput, ContextKeyDecl } from "./types.js";

export interface GuardOptions {
  allowedTools?: string[];
  requireFinish?: boolean;
  accessRules?: AccessRules;
  decisionBranches?: string[];
  /** Multi decision: finish takes `branches` (a list, possibly empty) instead of `branch`. */
  decisionMulti?: boolean;
  agentOutputs?: AgentOutput[];
  allowAskUser?: boolean;
  /** Run-context keys the step may write: finish takes an optional `context` object (change: flow-context-and-parent-asks). */
  contextKeys?: ContextKeyDecl[];
}

/**
 * Create a guard extension factory with direct parameter passing.
 * This is the primary API — no env vars, no temp files.
 */
export function createGuardExtension(options: GuardOptions): ExtensionFactory {
  const finishName = "finish";
  const askUserName = "ask_user";

  return (pi: ExtensionAPI) => {
    // Block ask_user unless explicitly allowed
    if (!options.allowAskUser) {
      pi.on("tool_call", (event: any) => {
        const toolName = event.toolName || event.name;
        if (toolName === askUserName) {
          return {
            block: true,
            reason: "Subagents cannot use ask_user. Make a decision autonomously or report in your result.",
          };
        }
        return undefined;
      });
    }

    // ── Tool whitelist enforcement ──
    if (options.allowedTools) {
      const allowedTools = new Set(options.allowedTools);
      // Ensure finish is always allowed
      allowedTools.add(finishName);

      pi.on("tool_call", (event: any) => {
        const toolName = event.toolName || event.name;
        if (!allowedTools.has(toolName)) {
          return {
            block: true,
            reason: `Tool "${toolName}" not declared in agent frontmatter. Declared tools: ${[...allowedTools].filter(t => t !== finishName).join(", ")}`,
          };
        }
        return undefined;
      });
    }

    // ── Finish tool enforcement ──
    // NOTE: The agent_end → followUp retry does NOT work in-process because
    // Agent.emit() doesn't await async listeners. The retry loop is handled
    // in spawnAgent() instead. The guard only registers the tool and blocks
    // post-finish calls.
    if (options.requireFinish) {
      let finishCalled = false;

      const decisionBranches = options.decisionBranches ?? null;

      // Build finish parameters — conditionally include branch field
      const baseParams: Record<string, any> = {
        status: Type.Union([
          Type.Literal("complete"),
          Type.Literal("error"),
          Type.Literal("blocked"),
        ], { description: "Result status" }),
        summary: Type.String({ description: "Brief summary of what was accomplished or what went wrong" }),
      };

      const decisionMulti = !!(decisionBranches && options.decisionMulti);
      if (decisionMulti) {
        baseParams.branches = Type.Array(
          Type.Union(decisionBranches!.map(b => Type.Literal(b))),
          { description: `Your decision: every branch that applies (may be empty). Each must be one of: ${decisionBranches!.join(", ")}` },
        );
      } else if (decisionBranches) {
        baseParams.branch = Type.Union(
          decisionBranches.map(b => Type.Literal(b)),
          { description: `Your decision. Must be one of: ${decisionBranches.join(", ")}` }
        );
      }

      // Add declared output parameters. Outputs are REQUIRED only when
      // status is "complete": the schema marks them optional (so an
      // error/blocked finish needs none) and the tool_call hook below blocks
      // a complete finish missing any of them (→ error result → retry).
      // object/array take their JSON type; number/boolean accept the real type
      // or a string matching the type-derived pattern (coerceDeclaredOutput);
      // otherwise a string, constrained by `pattern` when given.
      const NUMERIC_PATTERN = "^-?\\d+(\\.\\d+)?$";
      const BOOLEAN_PATTERN = "^(true|false)$";
      const agentOutputs = options.agentOutputs ?? [];
      for (const output of agentOutputs) {
        const schemaOpts: Record<string, any> = {
          description: output.description ?? `Output: ${output.name}`,
        };
        if (output.pattern === undefined && (output.type === "object" || output.type === "array")) {
          baseParams[output.name] = Type.Optional(output.type === "object"
            ? Type.Object({}, schemaOpts)
            : Type.Array(Type.Unknown(), schemaOpts));
          continue;
        }
        // Explicit pattern wins over the type-derived pattern.
        const pattern = output.pattern
          ?? (output.type === "number" ? NUMERIC_PATTERN
            : output.type === "boolean" ? BOOLEAN_PATTERN
            : undefined);
        if (pattern !== undefined) {
          try {
            new RegExp(pattern); // validate — invalid regex degrades to plain string
            schemaOpts.pattern = pattern;
          } catch {
            console.warn(
              `[pi-flows] Output "${output.name}" has an invalid pattern; ` +
              `falling back to an unconstrained required string.`,
            );
          }
        }
        // Optional in the schema; required-on-complete is enforced in tool_call.
        if (output.pattern === undefined && schemaOpts.pattern !== undefined) {
          const { pattern: typePattern, ...opts } = schemaOpts;
          baseParams[output.name] = Type.Optional(Type.Union([
            output.type === "number" ? Type.Number() : Type.Boolean(),
            Type.String({ pattern: typePattern }),
          ], opts));
        } else {
          baseParams[output.name] = Type.Optional(Type.String(schemaOpts));
        }
      }

      if (options.contextKeys?.length) {
        const props: Record<string, any> = {};
        for (const k of options.contextKeys) {
          const o = { description: k.description ?? `Run context: ${k.name}` };
          props[k.name] = Type.Optional(
            k.type === "number" ? Type.Union([Type.Number(), Type.String({ pattern: NUMERIC_PATTERN })], o)
              : k.type === "boolean" ? Type.Union([Type.Boolean(), Type.String({ pattern: BOOLEAN_PATTERN })], o)
              : k.type === "object" ? Type.Object({}, o)
              : k.type === "array" ? Type.Array(Type.Unknown(), o)
              : Type.String(o),
          );
        }
        baseParams.context = Type.Optional(Type.Object(props, {
          additionalProperties: false,
          description: "Run-context values later steps read as defaults (only the keys you change).",
        }));
      }

      pi.registerTool({
        name: finishName,
        label: "Finish",
        description: decisionMulti
          ? `Submit your decision and result. Set branches to every branch that applies (possibly none), from: ${decisionBranches!.join(", ")}`
          : decisionBranches
          ? `Submit your decision and result. You MUST set branch to one of: ${decisionBranches.join(", ")}`
          : "Submit your final structured result. You MUST call this tool as your last action.",
        promptGuidelines: decisionMulti
          ? [
              "You MUST call the `finish` tool as your final action to submit your result.",
              `Set the \`branches\` parameter to the list of every branch that applies (possibly empty), each one of: ${decisionBranches!.join(", ")}`,
              "Base your decision on the evidence in your analysis.",
            ]
          : decisionBranches
          ? [
              "You MUST call the `finish` tool as your final action to submit your result.",
              `You MUST set the \`branch\` parameter to one of: ${decisionBranches.join(", ")}`,
              "Base your decision on the evidence in your analysis.",
            ]
          : [
              "You MUST call the `finish` tool as your final action to submit your result.",
              "Do NOT output a <result> XML block — use the `finish` tool instead.",
              "Provide a clear summary, set the correct status, and supply every declared output.",
            ],
        parameters: Type.Object(baseParams),
        execute: async () => {
          return {
            content: [{ type: "text" as const, text: "Result recorded." }],
            details: {},
          };
        },
      });

      pi.on("tool_call", (event: any) => {
        if (finishCalled) {
          return { block: true, reason: "Agent has already called finish. No further tool calls allowed." };
        }
        if ((event.toolName || event.name) === finishName) {
          // Declared outputs are required only on a "complete" finish; block
          // (→ error result → retry) before latching finishCalled.
          const params = event.input || event.params || {};
          if (decisionMulti && Array.isArray(params.branches) && new Set(params.branches).size !== params.branches.length) {
            return { block: true, reason: "duplicate branches: list each branch once" };
          }
          if (params.status === "complete") {
            const missing = agentOutputs.map((o) => o.name).filter((n) => params[n] === undefined);
            if (missing.length) {
              return { block: true, reason: `missing required output${missing.length > 1 ? "s" : ""} for status "complete": ${missing.join(", ")}` };
            }
          }
          finishCalled = true;
        }
        return undefined;
      });

    }

    // ── Access rules enforcement ──
    const rules = options.accessRules;
    if (!rules) return;

    // On the FIRST read denial only, spell out the allowed paths so the agent
    // can self-correct; later denials stay terse to avoid repeating the list.
    let readDenialReported = false;

    // Simple glob match (supports ** and *)
    function matchesPattern(filePath: string, patterns: string[]): boolean {
      for (const pattern of patterns) {
        const regex = globToRegex(pattern);
        if (regex.test(filePath)) return true;
      }
      return false;
    }

    function globToRegex(glob: string): RegExp {
      const escaped = glob
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*/g, "\u00a7\u00a7")
        .replace(/\*/g, "[^/]*")
        .replace(/\u00a7\u00a7/g, ".*");
      return new RegExp(`^${escaped}$`);
    }

    pi.on("tool_call", (event: any) => {
      const toolName = event.toolName || event.name;
      const params = event.params || event.input || {};

      if (toolName === "read" && rules.read) {
        // The read tool's parameter is `path`; accept `file_path` too for safety.
        const target = params.path || params.file_path || "";
        if (!matchesPattern(target, rules.read)) {
          const reason = readDenialReported
            ? `Access denied: read "${target}" is outside your allowed paths`
            : `Access denied: read "${target}" is outside your allowed paths. Allowed read paths: ${rules.read.join(", ")}`;
          readDenialReported = true;
          return { block: true, reason };
        }
      }

      if (toolName === "grep" && rules.read) {
        if (params.path && !matchesPattern(params.path, rules.read)) {
          return { block: true, reason: `Access denied: grep path not in allowed paths: ${params.path}` };
        }
      }

      if ((toolName === "write" || toolName === "edit") && rules.write) {
        if (!matchesPattern(params.file_path || "", rules.write)) {
          return { block: true, reason: `Access denied: write not in allowed paths: ${params.file_path}` };
        }
      }

      if (toolName === "bash" && rules.bash?.deny) {
        const cmd = params.command || "";
        for (const denied of rules.bash.deny) {
          if (cmd.includes(denied)) {
            return { block: true, reason: `Access denied: command contains denied pattern: ${denied}` };
          }
        }
        if (rules.write) {
          const redirectMatch = cmd.match(/(?:>|>>|tee\s+)(\S+)/g);
          if (redirectMatch) {
            for (const match of redirectMatch) {
              const target = match.replace(/^(?:>>?|tee\s+)/, "").trim();
              if (!matchesPattern(target, rules.write)) {
                return { block: true, reason: `Access denied: redirect target not in allowed paths: ${target}` };
              }
            }
          }
        }
      }

      return undefined;
    });
  };
}
