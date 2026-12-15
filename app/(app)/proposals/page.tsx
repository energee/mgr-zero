// app/(app)/proposals/page.tsx — the agent-proposed changes waiting for this person's
// approval, each in full, with when it was proposed, and with Approve, Edit and Decline. Reached from Today and from Me → Agents.
import { ProposalsView } from "@/components/mgr/views/proposals";
import { agentGrants, agentNames } from "@/lib/agent/agent-names";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import "@/lib/commands/all";
import { navTitle } from "@/lib/mgr/nav";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { ProposalDecision } from "./[id]/proposal-actions";
import { proposalModel } from "./proposal-model";

export const metadata = { title: navTitle("/proposals") };

export default async function ProposalsPage() {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const [proposals, grants] = await Promise.all([
    runCommand("list_agent_proposals", {}, ctx) as Promise<{
      id: string; client_id: string; command: string; input: unknown; created_at: string;
      slack_channel: string | null; slack_thread_ts: string | null; slack_requester_name: string | null; slack_agent_name: string | null;
    }[]>,
    agentGrants(),
  ]);
  const nameOf = agentNames(grants);
  // ponytail: each card reads its own names and record, a few queries per waiting change; batch them if the list grows long.
  const rows = await Promise.all(proposals.map(async ({ id, client_id, command, input, created_at, slack_channel, slack_thread_ts, slack_requester_name, slack_agent_name }) => ({
    id, href: `/proposals/${id}`,
    model: await proposalModel(ctx, {
      command, input, clientId: client_id, status: "pending", failure: null, createdAt: created_at,
      slackChannel: slack_channel, slackThreadTs: slack_thread_ts, slackRequesterName: slack_requester_name, slackAgentName: slack_agent_name,
    }, nameOf, brewery.timeZone),
  })));
  return <ProposalsView backHref="/" agentAccessOff={grants === null} rows={rows}
    decide={(id, model, title) => <ProposalDecision proposalId={id} model={model} title={title} />} />;
}
