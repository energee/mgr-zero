// app/(app)/proposals/proposal-model.ts — one proposal as its approval card's model:
// its fields named and read (labelProposal), its command's description and undo, and
// its agent's name. The Changes to approve list and the Review change page both use it.
import "server-only";
import type { Ctx } from "@/lib/commands/registry";
import { getCommandDefinition } from "@/lib/commands/registry";
import { labelProposal } from "@/lib/mgr/proposal-labels";
import { toProposalViewProps } from "@/lib/mgr/proposal-view";

/** `edits` are the fields the person changed before approving, if any; the change ran with them. */
export type StoredProposal = { command: string; input: unknown; edits?: Record<string, unknown> | null; clientId: string; status: string; failure: string | null };

export async function proposalModel(ctx: Ctx, proposal: StoredProposal, agentName: (clientId: string) => string) {
  const definition = getCommandDefinition(proposal.command);
  return toProposalViewProps({
    agentName: agentName(proposal.clientId), status: proposal.status, failure: proposal.failure, edited: Boolean(proposal.edits),
    // A token can store any command name, and a command can be renamed while a change waits. Such a card
    // has no fields to name, says it cannot run, and can still be declined; it must not break the list.
    unrecognised: !definition,
    // An approved card shows what ran: the agent's input with the person's edits over it.
    rows: definition ? await labelProposal(ctx, proposal.command, { ...(proposal.input as object), ...proposal.edits }, { before: proposal.status === "pending" }) : [],
    description: definition?.description ?? proposal.command, undo: definition?.compensation ?? "This agent did not say how to undo it.",
  });
}
