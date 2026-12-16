// app/(app)/proposals/proposal-model.ts — one proposal as its approval card's model:
// its fields named and read (labelProposal), its command's description and undo,
// its agent's name, and when it was proposed. The Changes to approve list and the Review change page both use it.
import "server-only";
import { proposalApprovalBlock } from "@/lib/commands/agent-proposals";
import type { Ctx } from "@/lib/commands/registry";
import { getCommandDefinition } from "@/lib/commands/registry";
import { labelProposal } from "@/lib/mgr/proposal-labels";
import { toProposalViewProps } from "@/lib/mgr/proposal-view";

/** `edits` are the fields the person changed before approving, if any; the change ran with them.
 *  `createdAt` is when the agent proposed it. */
export type StoredProposal = {
  command: string; input: unknown; edits?: Record<string, unknown> | null; clientId: string; status: string; failure: string | null; createdAt: string;
  slackChannel?: string | null; slackThreadTs?: string | null; slackRequesterName?: string | null; slackAgentName?: string | null;
};

/** `timeZone` is the brewery's, so the card reads the proposal's time on the brewery's clock. */
export async function proposalModel(ctx: Ctx, proposal: StoredProposal, agentName: (clientId: string) => string, timeZone: string) {
  const definition = getCommandDefinition(proposal.command);
  const block = proposal.status === "pending" ? proposalApprovalBlock(ctx, proposal.command) : undefined;
  return toProposalViewProps({
    // A Slack request may be assigned to someone without the connector's OAuth grant.
    agentName: proposal.slackAgentName ?? agentName(proposal.clientId), proposed: { at: proposal.createdAt, timeZone }, status: proposal.status, failure: proposal.failure, edited: Boolean(proposal.edits),
    slackChannel: proposal.slackChannel, slackThreadTs: proposal.slackThreadTs, slackRequesterName: proposal.slackRequesterName,
    // A token can store any command name, and a command can be renamed while a change waits. Such a card
    // has no fields to name, says it cannot run, and can still be declined; it must not break the list.
    unrecognised: !definition, block,
    // An approved card shows what ran: the agent's input with the person's edits over it.
    rows: definition && !block ? await labelProposal(ctx, proposal.command, { ...(proposal.input as object), ...proposal.edits }, { before: proposal.status === "pending" }) : [],
    description: definition?.description ?? proposal.command, undo: definition?.compensation ?? "This agent did not say how to undo it.",
  });
}
