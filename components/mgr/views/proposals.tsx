// components/mgr/views/proposals.tsx — the changes a person's agents have proposed
// that are still waiting for their approval, each shown in full, with its agent and when
// it was proposed, and with Approve, Edit and Decline, so a change can be fixed and decided without opening it. `agentAccessOff` says agent
// access is turned off for this MGR; changes already waiting stay listed and can still be decided.
import type { ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { ProposalCard, proposalSource } from "@/components/mgr/views/proposal";
import { AGENT_ACCESS_UNAVAILABLE } from "@/lib/mgr/agent-connect-view";
import type { ProposalViewModel } from "@/lib/mgr/proposal-view";

export function ProposalsView({ rows, backHref, agentAccessOff = false, decide }: {
  rows: { id: string; href?: string; model: ProposalViewModel }[]; backHref?: string; agentAccessOff?: boolean;
  /** One change's live card, with its decision and editing, under `title`; the inventory frame leaves it out. */
  decide?: (id: string, model: ProposalViewModel, title: ReactNode) => ReactNode;
}) {
  return <>
    {E.back("Today", "Changes to approve", undefined, backHref)}
    {agentAccessOff && E.note(AGENT_ACCESS_UNAVAILABLE)}
    {rows.length
      ? rows.map(({ id, href, model }) => {
        const title = E.nav(model.description, proposalSource("From", model), "", undefined, href, "Review change");
        return <section key={id} aria-label={model.description} className="mt-4">
          {decide ? decide(id, model, title) : <ProposalCard model={model} title={title} />}
        </section>;
      })
      : E.blank("Nothing is waiting for your approval.")}
  </>;
}
