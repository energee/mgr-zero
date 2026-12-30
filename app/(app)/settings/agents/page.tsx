// app/(app)/settings/agents/page.tsx — the agents connected to this person's account.
// Everyone opens it from the Me sheet, which is not a page, so the back link goes to Today.
// With agent access turned off (no OAuth server) it says so instead of listing agents.
import { revokeAgent } from "@/app/(auth)/actions";
import { ConnectedAgentsView } from "@/components/mgr/views/connected-agents";
import { agentGrants } from "@/lib/agent/agent-names";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { runCommand } from "@/lib/commands/registry";
import { readAppUrl } from "@/lib/env/server-parser";
import "@/lib/commands/all";
import { toConnectedAgents } from "@/lib/mgr/agent-connect-view";
import { navTitle } from "@/lib/mgr/nav";
import { redirect } from "next/navigation";
import { hasMasquerade } from "@/lib/auth/masquerade-cookie";

export const metadata = { title: navTitle("/settings/agents") };

export default async function ConnectedAgentsPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (await hasMasquerade()) redirect("/masquerade");
  const [brewery, { error }, grants] = await Promise.all([getActiveBrewery(), searchParams, agentGrants()]);
  let connectorUrl;
  if (grants?.length === 0) {
    // Like consent, this is an account read: even Taproom can connect an agent.
    const breweries = await runCommand("list_my_agent_breweries", {}, await buildContext()) as { id: string; agentsEnabled: boolean }[];
    if (breweries.some(row => row.id === brewery.id && row.agentsEnabled)) {
      connectorUrl = process.env.APP_URL?.trim() ? new URL("/api/mcp", readAppUrl()).href : "/api/mcp";
    }
  }
  return <ConnectedAgentsView agents={grants && toConnectedAgents(grants, brewery.timeZone)} remove={revokeAgent} backHref="/" proposalsHref="/proposals"
    connectorUrl={connectorUrl} error={error ? "That agent could not be removed. Try again." : undefined} />;
}
