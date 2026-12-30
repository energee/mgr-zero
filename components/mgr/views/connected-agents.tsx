// components/mgr/views/connected-agents.tsx — the agents a person has connected,
// each with a way to remove it. Opened from the Me sheet. `agents` is null while
// agent access is turned off for this MGR; the page then says so instead of listing.
"use client";

import { useSyncExternalStore } from "react";
import { E } from "@/components/mgr/e";
import { RemoveAgentControl } from "@/components/mgr/views/remove-agent";
import { AGENT_ACCESS_UNAVAILABLE, type ConnectedAgent } from "@/lib/mgr/agent-connect-view";
import { navAbout } from "@/lib/mgr/nav";
import { GUIDE_ANCHORS } from "@/lib/mgr/guide-anchors";

// The browser origin cannot change without a new document. It supplies the
// display address on local installs with no configured public URL.
const noSubscribe = () => () => {};

export function ConnectedAgentsView({ agents, connectorUrl, remove, error, backHref, proposalsHref }: {
  agents: ConnectedAgent[] | null;
  connectorUrl?: string;
  remove?: (form: FormData) => Promise<void>;
  error?: string;
  backHref?: string;
  proposalsHref?: string;
}) {
  const address = useSyncExternalStore(noSubscribe,
    () => connectorUrl && new URL(connectorUrl, window.location.origin).href,
    () => connectorUrl);
  return <>
    {E.back("Today", "Agents", undefined, backHref, E.help("Agents connected to your account act as you. Removing one stops it at once."))}
    {error && E.note(error, "alert")}
    {E.nav("Changes to approve", navAbout("Changes to approve"), "", undefined, proposalsHref)}
    {agents === null ? E.note(AGENT_ACCESS_UNAVAILABLE) : agents.length ? agents.map(agent => <div key={agent.clientId}>
      {E.row(agent.name, `Connected ${agent.connectedOn}`, <RemoveAgentControl name={agent.name} clientId={agent.clientId} remove={remove} />)}
    </div>) : E.blank("No agents connected.", undefined, address ? <>
      <p>To connect one, add this address to your agent as a connector:</p>
      <code className="select-all wrap-anywhere">{address}</code>
      {E.link("How to connect an agent", GUIDE_ANCHORS["/settings/agents"])}
    </> : <p>An Admin can turn on outside agents in Settings → AI and agents.</p>)}
  </>;
}
