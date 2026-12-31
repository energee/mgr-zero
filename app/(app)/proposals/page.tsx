// app/(app)/proposals/page.tsx — the agent-proposed changes waiting for this person's
// approval, each in full, with when it was proposed, and with Approve, Edit and Decline. Changes that
// expired undecided in the last 7 days follow, with nothing to decide. Reached from Today and from Me → Agents.
import { ProposalsView } from "@/components/mgr/views/proposals";
import { agentGrants, agentNames } from "@/lib/agent/agent-names";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import "@/lib/commands/all";
import { navTitle } from "@/lib/mgr/nav";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import { ProposalDecision } from "./[id]/proposal-actions";
import { proposalModels } from "./proposal-model";

export const metadata = { title: navTitle("/proposals") };

export default async function ProposalsPage() {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const [proposals, grants] = await Promise.all([
    runCommand("list_agent_proposals", {}, ctx) as Promise<{
      id: string; client_id: string; command: string; input: unknown; status: string; created_at: string;
      slack_channel: string | null; slack_thread_ts: string | null; slack_requester_name: string | null; slack_agent_name: string | null;
    }[]>,
    agentGrants(),
  ]);
  const nameOf = agentNames(grants);
  const models = await proposalModels(ctx, proposals.map(({ client_id, command, input, status, created_at, slack_channel, slack_thread_ts, slack_requester_name, slack_agent_name }) => ({
    command, input, clientId: client_id, status, failure: null, createdAt: created_at,
    slackChannel: slack_channel, slackThreadTs: slack_thread_ts, slackRequesterName: slack_requester_name, slackAgentName: slack_agent_name,
  })), nameOf, brewery.timeZone);
  const rows = proposals.map(({ id, status }, index) => ({ id, status, href: `/proposals/${id}`, model: models[index] }));
  return <ProposalsView backHref="/" agentAccessOff={grants === null}
    rows={rows.filter(({ status }) => status !== "expired")} expired={rows.filter(({ status }) => status === "expired")}
    decide={(id, model, title) => <ProposalDecision proposalId={id} model={model} title={title} />} />;
}
