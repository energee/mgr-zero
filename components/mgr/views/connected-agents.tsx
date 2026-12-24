// components/mgr/views/connected-agents.tsx — the agents a person has connected,
// each with a way to remove it. Opened from the Me sheet. `agents` is null while
// agent access is turned off for this MGR; the page then says so instead of listing.
import { E } from "@/components/mgr/e";
import { RemoveAgentControl } from "@/components/mgr/views/remove-agent";
import { AGENT_ACCESS_UNAVAILABLE, type ConnectedAgent } from "@/lib/mgr/agent-connect-view";
import { navAbout } from "@/lib/mgr/nav";

export function ConnectedAgentsView({ agents, remove, error, backHref, proposalsHref }: {
  agents: ConnectedAgent[] | null;
  remove?: (form: FormData) => Promise<void>;
  error?: string;
  backHref?: string;
  proposalsHref?: string;
}) {
  return <>
    {E.back("Today", "Agents", undefined, backHref, E.help("Agents connected to your account act as you. Removing one stops it at once."))}
    {error && E.note(error, "alert")}
    {E.nav("Changes to approve", navAbout("Changes to approve"), "", undefined, proposalsHref)}
    {agents === null ? E.note(AGENT_ACCESS_UNAVAILABLE) : agents.length ? agents.map(agent => <div key={agent.clientId}>
      {E.row(agent.name, `Connected ${agent.connectedOn}`, <RemoveAgentControl name={agent.name} clientId={agent.clientId} remove={remove} />)}
    </div>) : E.blank("No agents connected.")}
  </>;
}
