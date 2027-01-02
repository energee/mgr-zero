// lib/commands/agent-proposals.ts — a person's side of an agent's proposal: list,
// approve, decline. A proposal holds a command and its input, so one flow serves
// every command. Approving runs it through runCommand on the person's session.
import { z } from "zod";
import { isUuid } from "@/lib/uuid";
import type { Json } from "@/lib/supabase/database";
import { afterResponse } from "./after-response";
import { isIdField } from "@/lib/mgr/field-vocabulary";
import { readPublicationOutcome } from "@/lib/mgr/pos-view";
import { canRetireCommandFailure } from "./failure";
import { canRun, CommandError, completeRows, defineCommand, defineQuery, getCommandDefinition, PAGE_SIZE, parseInput, runCommand, STAFF_ROLES, UncertainCommandError, unwrap, type Ctx } from "./registry";

const proposalId = z.uuid().describe("The proposal, from propose_command");

/** Checked when proposing and again at approval: a token can store any name by calling the RPC directly. */
export function isProposable(name: string) {
  const command = getCommandDefinition(name);
  return command?.kind === "command" && command.scope === "tenant" && !command.agentHidden;
}

/** The person may still decline after a role change, even if they can no longer approve. */
export function proposalApprovalBlock(ctx: Ctx, name: string) {
  if (!isProposable(name)) return "proposal_unavailable";
  if (!canRun(ctx, name)) return "proposal_role_required";
}

type ProposalRow = { status: string; expires_at: string };

/** Expiry is derived, so nothing has to run when a proposal's time passes. */
const shownStatus = ({ status, expires_at }: ProposalRow) =>
  status === "pending" && new Date(expires_at) <= new Date() ? "expired" : status;

defineQuery({
  name: "get_proposal_status",
  description: "Whether a proposed change is waiting, was approved or declined, the record ids its result held (recordIds), and why it failed if it did",
  input: z.object({ proposalId }),
  roles: STAFF_ROLES,
  handler: async (ctx, { proposalId: id }) => {
    const row = await unwrap(ctx.db.from("agent_proposals").select("command, input, edits, client_id, status, failure, record_ids, created_at, expires_at, slack_channel, slack_thread_ts, slack_requester_name, slack_agent_name").eq("id", id).eq("brewery_id", ctx.breweryId).maybeSingle());
    if (!row) throw new CommandError("No such proposal.", 404, "not_found");
    return {
      command: row.command, input: row.input, edits: row.edits, clientId: row.client_id, status: shownStatus(row), failure: row.failure, recordIds: row.record_ids, createdAt: row.created_at, expiresAt: row.expires_at,
      slackChannel: row.slack_channel, slackThreadTs: row.slack_thread_ts, slackRequesterName: row.slack_requester_name, slackAgentName: row.slack_agent_name,
    };
  },
});

/** How long a change nobody decided stays listed, so a Friday request is still seen on Monday. */
const EXPIRED_LISTED_MS = 7 * 24 * 60 * 60 * 1000;

defineQuery({
  name: "list_agent_proposals", agentHidden: true,
  description: "Proposed changes waiting for your approval, and those that expired undecided in the last 7 days",
  input: z.object({}),
  roles: STAFF_ROLES,
  handler: async (ctx) => {
    const rows = await completeRows("Proposal list", start => ctx.db.from("agent_proposals")
      .select("id, client_id, command, input, status, created_at, expires_at, slack_channel, slack_thread_ts, slack_requester_name, slack_agent_name", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).eq("status", "pending").gt("expires_at", new Date(Date.now() - EXPIRED_LISTED_MS).toISOString())
      .order("created_at").order("id").range(start, start + PAGE_SIZE - 1));
    return rows.map(row => ({ ...row, status: shownStatus(row) }));
  },
});

/** A person's edits are checked before the proposal is begun, because once begun a refusal fails it for good.
 *  An edit may change only a plain value the agent sent, as the card allows: never a record (so "Editing" stays
 *  true and every record stays named as approved), a list or a nested object. This checks the value's form
 *  only: a value the command itself refuses, such as a name already taken, still fails the proposal. */
async function checkEdits(ctx: Ctx, id: string, edits: Record<string, string | number>) {
  const row = await unwrap(ctx.db.from("agent_proposals").select("command, input").eq("id", id).eq("brewery_id", ctx.breweryId).maybeSingle());
  if (!row) throw new CommandError("No such proposal.", 404, "not_found");
  const input = row.input as Record<string, unknown>;
  const stray = Object.keys(edits).find(field => isIdField(field) || !Object.hasOwn(input, field) || typeof input[field] === "object");
  if (stray) throw new CommandError(`You can only change a value the agent proposed, not ${stray}.`, 400, "invalid_input");
  // An unknown command is refused by isProposable once begun, so there is no schema to check here.
  const definition = getCommandDefinition(row.command);
  if (definition) parseInput(definition.input, { ...input, ...edits });
}

// Slack hears the outcome once the response is out, so it can never delay or undo
// a decision. A lost post is logged, not retried: MGR still shows the outcome.
// Imported lazily because it is "server-only", which plain bun scripts cannot resolve.
function tellSlackSoon(ctx: Ctx, id: string, outcome: string) {
  afterResponse(() => import("@/lib/chat/mgr-bot").then(bot => bot.postProposalOutcome(ctx.breweryId, id, outcome))
    .catch(() => console.warn("slack_proposal_outcome_failed")));
}

/** A command's result with everything but its record ids removed, for the agent that proposed it. A
 *  reviewer may see more than that agent's person, so no other value is kept. Names and nesting stay, so
 *  `{ batch: { id, name } }` becomes `{ batch: { id } }`. A bare id becomes `{ id }`. */
export function recordIdsIn(result: unknown): Json | undefined {
  return typeof result === "string" ? idsWithin({ id: result }) : idsWithin(result);
}

function idsWithin(value: unknown, namedAsId = false): Json | undefined {
  if (typeof value === "string") return namedAsId && isUuid(value) ? value : undefined;
  if (typeof value !== "object" || value === null) return undefined;
  if (Array.isArray(value)) {
    const items = value.map(item => idsWithin(item, namedAsId)).filter(item => item !== undefined);
    return items.length ? items : undefined;
  }
  const fields = Object.entries(value)
    .map(([name, field]) => [name, idsWithin(field, /(^i|_i|I)ds?$/.test(name))] as const)
    .filter(([, field]) => field !== undefined);
  return fields.length ? Object.fromEntries(fields) : undefined;
}

defineCommand({
  name: "approve_agent_proposal",
  description: "Approve a change assigned to you and run it now with your permissions",
  input: z.object({
    proposalId,
    edits: z.record(z.string(), z.union([z.string(), z.number()])).optional()
      .describe("Values the person changed before approving; each must be a top-level text or number field the agent sent, not a record id, list or object"),
  }),
  roles: STAFF_ROLES,
  agentHidden: true,
  compensation: "Undo the change itself, using the undo for the command that ran.",
  handler: async (ctx, { proposalId: id, edits }, execution) => {
    // Empty edits are none, so the card does not say the person changed something.
    const changed = edits && Object.keys(edits).length ? edits : undefined;
    if (changed) await checkEdits(ctx, id, changed);
    const proposal = await unwrap(ctx.db.rpc("begin_agent_proposal", { p_brewery: ctx.breweryId, p_proposal: id, p_edits: changed })) as { command: string; input: unknown; requestId: string };
    let recordIds: Json | undefined;
    try {
      if (!isProposable(proposal.command)) throw new CommandError("Agents cannot propose this change.", 403, "agent_not_allowed");
      const result = await runCommand(proposal.command, proposal.input, ctx, { requestId: proposal.requestId, correlationId: execution.correlationId });
      recordIds = recordIdsIn(result);
      // Provider commands can return a durable negative result without throwing.
      const publication = readPublicationOutcome(result);
      if (publication && publication.status !== "succeeded") {
        throw new CommandError(`Square publication was ${publication.status}. Review the current menu before publishing again.`);
      }
      if (result && typeof result === "object" && "superseded" in result && result.superseded === true) {
        throw new CommandError("The sync was superseded. Check the current connection before starting a new sync.");
      }
    } catch (error) {
      // An unexpected error leaves it `approved`: the command may have committed, so `failed` could be false.
      if (!(error instanceof CommandError) || error instanceof UncertainCommandError
        || !canRetireCommandFailure(error.status, false, error.code)) throw error;
      await unwrap(ctx.db.rpc("finish_agent_proposal", { p_proposal: id, p_status: "failed", p_failure: error.message }));
      tellSlackSoon(ctx, id, "Didn’t go through");
      return { status: "failed", failure: error.message };
    }
    await unwrap(ctx.db.rpc("finish_agent_proposal", { p_proposal: id, p_status: "committed", p_record_ids: recordIds }));
    // The announcement holds the agent's values, so say when the person changed one.
    tellSlackSoon(ctx, id, changed ? "Done, with changes made in MGR" : "Done");
    return { status: "committed" };
  },
});

defineCommand({
  name: "decline_agent_proposal",
  description: "Decline a change assigned to you so it never runs",
  input: z.object({ proposalId }),
  roles: STAFF_ROLES,
  agentHidden: true,
  compensation: "Cannot be undone; ask the agent to propose the change again.",
  handler: async (ctx, { proposalId: id }) => {
    await unwrap(ctx.db.rpc("decline_agent_proposal", { p_brewery: ctx.breweryId, p_proposal: id }));
    tellSlackSoon(ctx, id, "Declined");
    return { status: "declined" };
  },
});
