// components/mgr/views/proposals.tsx — the changes a person's agents have proposed
// that are still waiting for their approval. `agentAccessOff` says agent access is
// turned off for this MGR; changes already waiting stay listed and can still be decided.
import { E } from "@/components/mgr/e";
import { AGENT_ACCESS_UNAVAILABLE } from "@/lib/mgr/agent-connect-view";

export function ProposalsView({ rows, backHref, agentAccessOff = false }: { rows: { id: string; title: string; detail: string; href?: string }[]; backHref?: string; agentAccessOff?: boolean }) {
  return <>
    {E.back("Today", "Changes to approve", undefined, backHref)}
    {agentAccessOff && E.note(AGENT_ACCESS_UNAVAILABLE)}
    {rows.length
      ? rows.map(row => <div key={row.id}>{E.nav(row.title, row.detail, "", undefined, row.href, "Review change")}</div>)
      : E.blank("Nothing is waiting for your approval.")}
  </>;
}
