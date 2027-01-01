// app/(app)/proposals/proposal-model.ts — one proposal as its approval card's model:
// its fields named and read (labelProposals), its command's description and undo,
// its agent's name, and when it was proposed. The Changes to approve list and the Review change page both use it.
import "server-only";
import { proposalApprovalBlock } from "@/lib/commands/agent-proposals";
import type { Ctx } from "@/lib/commands/registry";
import { getCommandDefinition } from "@/lib/commands/registry";
import { breweryDate } from "@/lib/date-format";
import { labelProposals } from "@/lib/mgr/proposal-labels";
import { toProposalViewProps } from "@/lib/mgr/proposal-view";

/** `edits` are the fields the person changed before approving, if any; the change ran with them.
 *  `createdAt` is when the agent proposed it. */
export type StoredProposal = {
  command: string; input: unknown; edits?: Record<string, unknown> | null; clientId: string; status: string; failure: string | null; createdAt: string;
  slackChannel?: string | null; slackThreadTs?: string | null; slackRequesterName?: string | null; slackAgentName?: string | null;
};

/** `timeZone` is the brewery's, so the card reads the proposal's time on the brewery's clock. */
export async function proposalModel(ctx: Ctx, proposal: StoredProposal, agentName: (clientId: string) => string, timeZone: string) {
  return (await proposalModels(ctx, [proposal], agentName, timeZone))[0];
}

/** All cards on a page share their record/name reads, without sharing state across requests. */
export async function proposalModels(ctx: Ctx, proposals: StoredProposal[], agentName: (clientId: string) => string, timeZone: string) {
  if (!proposals.length) return [];
  const cards = proposals.map(proposal => ({
    proposal, definition: getCommandDefinition(proposal.command),
    block: proposal.status === "pending" ? proposalApprovalBlock(ctx, proposal.command) : undefined,
  } as const));
  const recognised = cards.filter(card => card.definition && !card.block).map(card => card.proposal);
  const labels = await labelProposals(ctx, recognised.map(proposal => ({
    command: proposal.command, input: { ...(proposal.input as object), ...proposal.edits }, before: proposal.status === "pending",
  })));
  const rowsByProposal = new Map(recognised.map((proposal, index) => [proposal, labels[index]]));
  const today = breweryDate(timeZone);
  return cards.map(({ proposal, definition, block }) => {
    return toProposalViewProps({
      // A Slack request may be assigned to someone without the connector's OAuth grant.
      agentName: proposal.slackAgentName ?? agentName(proposal.clientId), timeZone, proposed: { at: proposal.createdAt, today },
      status: proposal.status, failure: proposal.failure, edited: Boolean(proposal.edits),
      slackChannel: proposal.slackChannel, slackThreadTs: proposal.slackThreadTs, slackRequesterName: proposal.slackRequesterName,
      // Unknown or renamed commands must still open so the person can decline them.
      command: proposal.command, unrecognised: !definition, block,
      rows: rowsByProposal.get(proposal) ?? [],
      description: definition?.description ?? proposal.command, undo: definition?.compensation ?? "This agent did not say how to undo it.",
    });
  });
}
