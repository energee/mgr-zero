// lib/agent/sessions.ts — logs what a model did: names, codes and timings, never input
// or output values, because those are tenant data. Also words a failure for the model. docs/plans/agent-access.md, Phase 4.
import { AdmissionError } from "@/lib/commands/admission";
import { CommandError, type Ctx, getCommandDefinition } from "@/lib/commands/registry";

export type AgentStep = {
  tool: string;
  operation?: string;
  kind?: "query" | "command";
  outcome: "ok" | "refused" | "failed";
  errorCode?: string;
  inputPath?: string;
  proposalId?: string;
  durationMs: number;
};

/** The failing path, up to the first part that is not a field name. A record's keys are input, so they may be anything. */
function safePath(path: (string | number)[] = []) {
  const end = path.findIndex(part => !/^[A-Za-z0-9_]{1,64}$/.test(String(part)));
  const kept = path.slice(0, end === -1 ? 8 : Math.min(end, 8));
  return kept.length ? kept.join(".") : undefined;
}

/** What a failed tool call says about itself. A 4xx is MGR refusing; anything else is a fault. */
export function failureOf(error: unknown): Pick<AgentStep, "outcome" | "errorCode" | "inputPath"> {
  if (!(error instanceof CommandError)) return { outcome: "failed", errorCode: "internal_error" };
  return {
    outcome: error.status < 500 ? "refused" : "failed",
    errorCode: error.code,
    inputPath: safePath(error.issues?.[0]?.path),
  };
}

/** What the model is told about a failure. MGR's own faults carry a reference that finds their log line,
 * and never the text of an unexpected error, which can quote a record. */
export function failureFor(tool: string, error: unknown) {
  const { code, message, issues, status } = error instanceof CommandError ? error : new CommandError("internal error", 500, "internal_error");
  if (error instanceof AdmissionError) return { code, message, retryAfterSeconds: error.retryAfter };
  if (status < 500) return { code, message, issues };
  const correlationId = crypto.randomUUID();
  // As in /api/command, only fixed names and codes are logged. `cause` is a Postgres or Node error code.
  console.error(JSON.stringify({ event: "agent_tool_failed", tool, correlationId, code,
    error: error instanceof Error ? error.name : typeof error,
    cause: error instanceof CommandError ? undefined : (error as { code?: string } | null)?.code }));
  return { code, message, correlationId };
}

type ToolEnd = { toolName: string; input: unknown; durationMs: number; output: { type: "tool-result"; output: unknown } | { type: "tool-error"; error: unknown } };

function askMgrStepName(toolName: string, input: unknown): Pick<AgentStep, "tool" | "operation" | "kind"> {
  const { name } = input as { name?: string };
  switch (toolName) {
    case "find_operations": return { tool: toolName };
    case "describe_operation": return { tool: toolName, operation: name };
    case "run_query": return { tool: toolName, operation: name, kind: "query" };
    default: return { tool: toolName, operation: toolName, kind: "command" };
  }
}

/** Ask MGR's step, from the AI SDK's end-of-tool event. A soft `{ error }` is a refused preview. */
export function askMgrStep({ toolName, input, durationMs, output }: ToolEnd): AgentStep {
  const step = { ...askMgrStepName(toolName, input), durationMs };
  if (output.type === "tool-error") return { ...step, ...failureOf(output.error) };
  return { ...step, outcome: (output.output as { error?: string }).error ? "refused" : "ok" };
}

/** Never fails the model's work. A failure logs under one tag, so the logs can count it. */
export async function recordAgentStep(ctx: Ctx, conversationId: string | null, step: AgentStep): Promise<void> {
  const { error } = await ctx.db.rpc("record_agent_step", {
    p_brewery: ctx.breweryId, p_tool: step.tool, p_outcome: step.outcome, p_duration_ms: Math.round(step.durationMs),
    p_conversation: conversationId ?? undefined, p_kind: step.kind, p_error_code: step.errorCode,
    // A model picks these, so an unknown name could be anything it pasted.
    p_operation: step.operation && getCommandDefinition(step.operation) ? step.operation : undefined,
    p_input_path: step.inputPath, p_proposal: step.proposalId,
  });
  if (error) console.error("agent_step_unrecorded", { tool: step.tool, code: error.code });
}
