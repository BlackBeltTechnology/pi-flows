// ---------------------------------------------------------------------------
// Flow Manager
//
// Pure orchestration — no TUI imports. Takes FlowIOAdapter for user
// interaction and FlowObserver[] for lifecycle event dispatch.
// ---------------------------------------------------------------------------

import { randomUUID } from "node:crypto";
import type { AgentConfig, DeciderSpec, FlowConfig, FlowResult, NodeKind, AgentStartedExtra, ItemRef } from "./types.js";
import type { ParentModelSnapshot } from "./model-roles.js";
import type { FlowIOAdapter, FlowObserver } from "./flow-io.js";
import type { ExtensionAPI, Skill } from "@earendil-works/pi-coding-agent";
import { FlowMailbox, renderMail } from "./flow-mailbox.js";
import { DEFAULT_ASK_TIMEOUT_S } from "./flows-settings.js";


// ---- Configuration (non-TUI deps) -----------------------------------------

export interface FlowManagerConfig {
  getAgents: () => Map<string, AgentConfig>;
  getPi: () => ExtensionAPI;
  getProjectRoot: () => string;
  getPkgRoot: () => string;
  getModelRegistry: () => any;
  /** Parent session's providers/keys runtime (never the model). */
  getModelRuntime: () => any;
  /** Session model snapshot for the fallback chain (undefined when none captured). */
  getParentModel?: () => ParentModelSnapshot | undefined;
  /** `flows.modelFallback` / `flows.decisionAgent`, read once at flow start. */
  getFlowsSettings?: () => { modelFallback: "session" | "error"; decisionAgent?: string; decider?: DeciderSpec; askTimeoutS?: number; contextValueMaxBytes?: number; questionContextMaxBytes?: number };
  /** pi's project-trust decision (gates project-level System One config). */
  isProjectTrusted?: () => boolean;
  getSessionManager: () => any;
  getExtraAgentExtensions: () => any[];
  getExtensionTools: () => any[];
  getSkill: (name: string) => Skill | undefined;
}

// ---- Flow Manager ----------------------------------------------------------

export class FlowManager {
  private _activeFlow: {
    promise: Promise<FlowResult>;
    abortController: AbortController;
    flowName: string;
    runId: string;
    attached: boolean;
  } | null = null;

  /** Questions of parent-attached runs (change: add-flow-parent-mailbox). */
  readonly mailbox: FlowMailbox;
  /** `flows.askTimeoutS` frozen at run start (change: flow-context-and-parent-asks). */
  private askTimeoutS = DEFAULT_ASK_TIMEOUT_S;

  constructor(
    private config: FlowManagerConfig,
    private ioAdapter: FlowIOAdapter,
    private observers: FlowObserver[],
  ) {
    this.mailbox = new FlowMailbox({
      onQuestion: (q) => { for (const obs of this.observers) obs.onQuestion?.(q); },
      onAnswer: (q, via, result) => { for (const obs of this.observers) obs.onAnswer?.(q, via, result); },
    }, { defaultTimeoutS: () => this.askTimeoutS });
  }

  /**
   * Person-triggered only (`flow:ask-session` / `/flows:ask-session`): post the
   * open questions — or just `questionId` — into the session, one `flow:ask`
   * followUp prompt each (starts a turn when idle, never interrupts). Never
   * called automatically. Returns the posted ids. See change: flow-ask-session.
   */
  askSession(questionId?: string): string[] {
    const qs = this.mailbox.open().filter((q) => !questionId || q.question_id === questionId);
    for (const q of qs) {
      this.config.getPi().sendMessage?.(
        { customType: "flow:ask", content: renderMail([q]), display: true },
        { deliverAs: "followUp", triggerTurn: true },
      );
    }
    return qs.map((q) => q.question_id);
  }

  get isRunning(): boolean {
    return this._activeFlow !== null;
  }

  get activeFlowName(): string | null {
    return this._activeFlow?.flowName ?? null;
  }

  /** Engine-minted identity of the in-flight run, or null when idle. */
  get activeRunId(): string | null {
    return this._activeFlow?.runId ?? null;
  }

  /** Whether the in-flight run is parent-attached. */
  get activeRunAttached(): boolean {
    return this._activeFlow?.attached ?? false;
  }

  /** Replace the I/O adapter (e.g., when switching from headless to TUI after session_start). */
  setIOAdapter(adapter: FlowIOAdapter): void {
    this.ioAdapter = adapter;
  }

  /** Add an observer at the end. */
  addObserver(observer: FlowObserver): void {
    this.observers.push(observer);
  }

  /** Insert an observer at the beginning (runs before existing observers). */
  insertObserver(observer: FlowObserver): void {
    this.observers.unshift(observer);
  }

  abort(): void {
    this.ioAdapter.onFlowEnd?.();
    if (this._activeFlow) this.mailbox.closeRun(this._activeFlow.runId);
    this._activeFlow?.abortController.abort();
  }

  async start(options: {
    flow: FlowConfig;
    flowName: string;
    task: string;
    flowInput?: Record<string, unknown>;
    /** Parent-attached: questions go to the parent session (change: add-flow-parent-mailbox). */
    attached?: boolean;
  }): Promise<{ runId: string }> {
    if (this._activeFlow) {
      throw new Error("A flow is already running");
    }

    const { flow, flowName, task, flowInput } = options;
    const attached = options.attached === true;
    const abortController = new AbortController();
    const runId = randomUUID();
    const { config, ioAdapter, observers, mailbox } = this;
    if (attached) mailbox.startRun(runId, flowName);

    // Build the run promise via a synchronous-prologue async IIFE so `_activeFlow`
    // is assigned BEFORE the first `await` suspends — closing the check-to-assign
    // race where two `flow:run` dispatches could both pass the `if (this._activeFlow)`
    // guard above and start two concurrent runs. The adapter + observer
    // notifications run in the IIFE's synchronous prologue (same tick as before);
    // the dynamic import is the first suspension point.
    const promise = (async (): Promise<FlowResult> => {
      // Notify adapter
      ioAdapter.onFlowStart?.();

      // Notify observers (runId first — the run owns its identity)
      for (const obs of observers) obs.onFlowStarted?.(runId, flowName, flow, task);

      // Snapshot the session model + settings now; frozen for the whole run.
      const parentModel = config.getParentModel?.();
      const flowsSettings = config.getFlowsSettings?.();
      this.askTimeoutS = flowsSettings?.askTimeoutS ?? DEFAULT_ASK_TIMEOUT_S;

      // Dynamic import to avoid circular deps
      const { runFlow: runFlowFn } = await import("./flow-execution.js");

      return runFlowFn({
      flow,
      task,
      flowInput,
      cwd: config.getProjectRoot(),
      modelRegistry: config.getModelRegistry(),
      modelRuntime: config.getModelRuntime(),
      parentModel,
      modelFallback: flowsSettings?.modelFallback,
      decisionAgent: flowsSettings?.decisionAgent,
      decider: flowsSettings?.decider,
      projectTrusted: config.isProjectTrusted?.() ?? false,
      mainSessionManager: config.getSessionManager(),
      extraAgentExtensions: config.getExtraAgentExtensions(),
      extraCustomTools: config.getExtensionTools(),
      signal: abortController.signal,
      onAutoDecision: (forkId, agentName, chosenBranch, targetStepId, detail) => {
        for (const obs of observers) obs.onAutoDecision?.(forkId, agentName, chosenBranch, targetStepId, detail);
      },
      contextValueMaxBytes: flowsSettings?.contextValueMaxBytes,
      questionContextMaxBytes: flowsSettings?.questionContextMaxBytes,
      onContextWrite: (stepId, key, value) => {
        for (const obs of observers) obs.onContextWrite?.(stepId, key, value);
      },
      onDecision: (event) => {
        for (const obs of observers) obs.onDecision?.(event);
      },
      onNotify: (message: string) => {
        ioAdapter.notify?.(message);
      },
      pi: config.getPi(),
      getAgent: (agentName) => config.getAgents().get(agentName),
      getSkill: (skillName) => config.getSkill(skillName),
      ...(attached ? {
        parent: {
          runId,
          ask: (spec, signal) => mailbox.ask(runId, spec, signal),
          tell: (stepId: string, text: string) => mailbox.tell(runId, stepId, text),
        },
      } : {}),
      askUser: async (question, type, askOptions, extra) => {
        const signal = extra?.signal
          ? AbortSignal.any([extra.signal, abortController.signal])
          : abortController.signal;
        const r = await ioAdapter.askUser(question, type as any, askOptions, { ...extra, signal });
        return { answer: r.answer, notes: r.notes };
      },
      onAgentStarted: (agentName: string, stepId: string, resolvedModel?: string, extra?: AgentStartedExtra) => {
        const agentConfig = config.getAgents().get(agentName);
        for (const obs of observers) obs.onAgentStarted?.(agentName, stepId, agentConfig, resolvedModel, extra);
      },
      onAgentComplete: (agentName: string, stepId: string, result: any, extra?: { nodeKind?: NodeKind; target?: string; itemIndex?: number; itemCount?: number }) => {
        // Step-level (message-level) agent failure: surface as a discrete
        // timeline error entry BEFORE the status flip, so observers (and the
        // persisted stream) capture it. Tool errors travel via onToolResult.
        if (result && result.success === false) {
          const text = String(
            result.result?.summary || result.output || result.stderr || "Agent failed",
          );
          for (const obs of observers) obs.onError?.(agentName, stepId, text);
        }
        for (const obs of observers) obs.onAgentComplete?.(agentName, stepId, result, extra);
      },
      onExtensionUIRequest: (agentName: string, request: any, respond: (response: any) => void) => {
        ioAdapter.handleExtensionUIRequest(agentName, request, respond);
      },
      onToolCall: (agentName: string, stepId: string, toolName: string, input: any, item?: ItemRef) => {
        for (const obs of observers) obs.onToolCall?.(agentName, stepId, toolName, input, item);
      },
      onToolResult: (agentName: string, stepId: string, toolName: string, output: any, isError?: boolean, item?: ItemRef) => {
        for (const obs of observers) obs.onToolResult?.(agentName, stepId, toolName, output, !!isError, item);
      },
      onAssistantText: (agentName: string, stepId: string, text: string, item?: ItemRef) => {
        for (const obs of observers) obs.onAssistantText?.(agentName, stepId, text, item);
      },
      onThinkingText: (agentName: string, stepId: string, text: string, item?: ItemRef) => {
        for (const obs of observers) obs.onThinkingText?.(agentName, stepId, text, item);
      },
      onLoopIteration: (stepId: string, iteration: number, maxIterations: number, loopTarget?: string) => {
        for (const obs of observers) obs.onLoopIteration?.(stepId, iteration, maxIterations, loopTarget);
      },
      });
    })();

    this._activeFlow = { promise, abortController, flowName, runId, attached };

    // A parent-attached run closes its questions and records its outcome for
    // the parent BEFORE observers see flow:complete (answers persist first).
    let settled = false;
    const settleMailbox = (r: FlowResult) => {
      if (!attached || settled) return;
      settled = true;
      mailbox.endRun({
        runId,
        flowName,
        status: r.status ?? "error",
        summary: r.lastResult?.result?.summary ?? "",
      });
    };

    // Fire-and-forget with lifecycle cleanup
    promise
      .then((flowResult: FlowResult) => {
        this._activeFlow = null;
        ioAdapter.onFlowEnd?.();
        flowResult.runId = runId;
        settleMailbox(flowResult);
        for (const obs of observers) obs.onFlowComplete?.(flowName, flowResult);
      })
      .catch((err: any) => {
        const wasAborted = abortController.signal.aborted;
        this._activeFlow = null;
        ioAdapter.onFlowEnd?.();

        const errMsg = err instanceof Error ? err.message : String(err);
        const summaryMsg = wasAborted ? "Aborted by user" : errMsg;
        const errorResult: FlowResult = {
          lastResult: {
            success: false,
            output: "",
            stderr: "",
            exitCode: null,
            result: { status: "error", files: [], summary: summaryMsg, artifacts: "" },
            toolCalls: [],
            duration: 0,
            tokens: { input: 0, output: 0 },
          },
          results: {},
          forks: {},
          flowName,
          stepCount: 0,
          totalDuration: 0,
          status: wasAborted ? "aborted" : "error",
          runId,
        };
        settleMailbox(errorResult);
        for (const obs of observers) obs.onFlowComplete?.(flowName, errorResult);
      });

    return { runId };
  }
}
