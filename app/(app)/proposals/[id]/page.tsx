// app/(app)/proposals/[id]/page.tsx — one change an agent proposed. approveUrl points
// here. Only its assigned approver can read it, by RLS.
import { cache } from "react";
import { ProposalView } from "@/components/mgr/views/proposal";
import { agentGrants, agentNames } from "@/lib/agent/agent-names";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import "@/lib/commands/all";
import { orNotFound } from "@/lib/mgr/not-found";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { proposalModel, type StoredProposal } from "../proposal-model";
import { ProposalDecision } from "./proposal-actions";

const getProposalPageData = cache(async function getProposalPageData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const proposal = await orNotFound(runCommand("get_proposal_status", { proposalId: id }, ctx, "this proposal")) as StoredProposal;
  return { ctx, proposal, timeZone: brewery.timeZone };
});

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await getProposalPageData(id);
  return { title: "Review change" };
}

export default async function ProposalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx, proposal, timeZone } = await getProposalPageData(id);
  const model = await proposalModel(ctx, proposal, agentNames(await agentGrants()), timeZone);
  return <ProposalView model={model} backHref="/proposals" decide={model.canDecide && <ProposalDecision proposalId={id} model={model} />} />;
}
