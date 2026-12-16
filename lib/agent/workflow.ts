import { proposalApprovalBlock } from "@/lib/commands/agent-proposals";
import { getCommandDefinition, type Ctx } from "@/lib/commands/registry";
import type { TodayItem } from "@/lib/commands/today";
import { administrationWorkflow, proposalWorkflow } from "@/lib/mgr/administration-workflow";
import { commerceWorkflow } from "@/lib/mgr/commerce-workflow";
import { connectionsWorkflow } from "@/lib/mgr/connections-workflow";
import { fulfillmentWorkflow } from "@/lib/mgr/fulfillment-workflow";
import { productionWorkflow } from "@/lib/mgr/production-workflow";
import { reportingWorkflow } from "@/lib/mgr/reporting-workflow";
import { supplyWorkflow } from "@/lib/mgr/supply-workflow";
import { todayWorkflow } from "@/lib/mgr/today-view";
import { visibleOperation } from "./operations";

export const WORKFLOW_GUIDE = "When present, workflow describes the returned facts, not permission to write. Follow read steps; resolve blockedBy first. Never repeat an uncertain write. Only propose changes with mode propose; preview requires confirmation and in_app means the person acts in MGR.";

/** Project only a complete, authorized result. No follow-up reads or side effects. */
export function queryWorkflow(ctx: Ctx, name: string, data: unknown) {
  const query = getCommandDefinition(name);
  if (query?.kind !== "query" || !visibleOperation(ctx, query)) return;
  if (data === undefined || (data === null && name !== "get_pos_menu")) return;
  if (name === "get_proposal_status" && data !== null && typeof data === "object" && "status" in data && data.status === "pending"
    && "command" in data && typeof data.command === "string") {
    const block = proposalApprovalBlock(ctx, data.command);
    if (block) return { ...proposalWorkflow("pending", block), actions: [] };
  }
  const decision = name === "get_today" && Array.isArray(data) ? todayWorkflow(data as TodayItem[])
    : fulfillmentWorkflow(name, data, ctx)
    ?? productionWorkflow(name, data)
    ?? commerceWorkflow(name, data)
    ?? supplyWorkflow(name, data)
    ?? reportingWorkflow(name, data)
    ?? connectionsWorkflow(name, data)
    ?? administrationWorkflow(name, data);
  if (!decision) return;

  const actions = [];
  for (const { command, label, blockedBy } of decision.actions ?? []) {
    const operation = getCommandDefinition(command);
    if (!operation || !visibleOperation(ctx, operation)) continue;
    // A staff session in Ask MGR has more authority than its preview-only tools.
    const handoff = operation.kind === "command" && !ctx.agent && !operation.preview;
    let mode: "read" | "propose" | "preview" | "in_app" | "blocked";
    if (blockedBy) mode = "blocked";
    else if (operation.kind === "query") mode = "read";
    else if (handoff) mode = "in_app";
    else mode = ctx.agent ? "propose" : "preview";
    actions.push({ label, mode, command: handoff ? undefined : command, blockedBy });
  }
  return { ...decision, actions };
}
