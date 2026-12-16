// app/(app)/proposals/[id]/proposal-actions.tsx — one proposal's live card, on its own
// page and in the Changes to approve list: the person approves, declines, or edits the
// proposed values in place and approves their version. Approve runs the change as them.
// A change that fails leaves the waiting list, so a failure opens the change's own page,
// which says why; otherwise the page refreshes.
"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { E } from "@/components/mgr/e";
import { CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { ProposalCard } from "@/components/mgr/views/proposal";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { proposalEdits, type ProposalViewModel } from "@/lib/mgr/proposal-view";

export function ProposalDecision({ proposalId, model, title }: { proposalId: string; model: ProposalViewModel; title?: ReactNode }) {
  const router = useRouter();
  const { busy, blocked, pending, error, setError, run } = useCommandAction(proposalId);
  // null while the card reads as proposed; the typed text by field while it is being edited.
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const kind = (base: "p" | "g") => (busy || blocked ? `${base} disabled` as const : base);
  const approved = (data: unknown) => {
    if (title && data && typeof data === "object" && "status" in data && data.status === "failed") {
      router.push(`/proposals/${proposalId}`);
    } else router.refresh();
  };
  const approve = () => {
    const typed = values ? proposalEdits(model.rows, values) : { edits: {} };
    if ("error" in typed) return setError(typed.error);
    const { edits } = typed;
    void run("approve_agent_proposal", { proposalId, edits }, approved, { refresh: false });
  };
  const cancel = () => { setValues(null); setError(null); };
  const editing = values ? { values, change: (field: string, text: string) => setValues({ ...values, [field]: text }) } : undefined;
  return <ProposalCard model={model} title={title} editing={editing} actions={<>
    <CommandFormFooter>
      {model.canApprove && E.btn(values ? "Approve my version" : "Approve", kind("p"), undefined, approve)}
      {values
        ? E.btn("Cancel", kind("g"), undefined, cancel)
        : <>
          {model.canEdit && E.btn("Edit", kind("g"), undefined, () => setValues({}))}
          {E.btn("Decline", kind("g"), undefined, () => void run("decline_agent_proposal", { proposalId }))}
        </>}
    </CommandFormFooter>
    {pending && E.note("A decision is unresolved. Check this proposal’s status before discarding the saved request.", "alert")}
    <CommandFormMessage error={error} />
  </>} />;
}
