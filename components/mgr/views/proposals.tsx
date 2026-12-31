// components/mgr/views/proposals.tsx — the agent-proposed changes assigned to a person
// that are still waiting for their approval, each shown in full, with its agent and when
// it was proposed, and with Approve, Edit and Decline, so a change can be fixed and decided without opening it. `agentAccessOff` says agent
// access is turned off for this MGR; changes already waiting stay listed and can still be decided.
// Changes that expired undecided follow under Expired, with nothing to decide.
import type { ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { ProposalCard, proposalSource } from "@/components/mgr/views/proposal";
import { AGENT_ACCESS_UNAVAILABLE } from "@/lib/mgr/agent-connect-view";
import type { ProposalViewModel } from "@/lib/mgr/proposal-view";

type ListedProposal = { id: string; href?: string; model: ProposalViewModel };

export function ProposalsView({ rows, expired = [], backHref, agentAccessOff = false, decide }: {
  rows: ListedProposal[]; expired?: ListedProposal[]; backHref?: string; agentAccessOff?: boolean;
  /** One waiting change's live card, with its decision and editing, under `title`. */
  decide?: (id: string, model: ProposalViewModel, title: ReactNode) => ReactNode;
}) {
  const card = ({ id, href, model }: ListedProposal, live?: typeof decide) => {
    const title = E.nav(model.description, proposalSource("From", model), "", undefined, href);
    return <section key={id} aria-label={model.description} className="mt-4">
      {live ? live(id, model, title) : <ProposalCard model={model} title={title} />}
    </section>;
  };
  const nothingWaiting = "Nothing is waiting for your approval.";
  return <>
    {E.back("Today", "Changes to approve", undefined, backHref)}
    {agentAccessOff && E.note(AGENT_ACCESS_UNAVAILABLE)}
    {rows.map(row => card(row, decide))}
    {!rows.length && (expired.length ? E.polite(nothingWaiting) : E.blank(nothingWaiting))}
    {expired.length > 0 && <>
      {E.group("Expired")}
      {expired.map(row => card(row))}
    </>}
  </>;
}
