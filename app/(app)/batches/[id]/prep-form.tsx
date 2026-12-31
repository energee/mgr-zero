// app/(app)/batches/[id]/prep-form.tsx — binds the shared Prep view
// (BrewPrepView) to save_batch_pulls for a planned batch. Done pulling saves the
// lots, amounts and planned vessel as a draft (no stock moves), then opens the
// Brew day tab, which starts from those pulls. Print pull list prints the page
// the way the order Pick sheet does (window.print; globals.css hides the shell).
// PlannedBatchForms holds what is typed here, so it outlives a look at Brew day,
// and gives the `notice` that a new plan replaced typed lines.
"use client";
import { startTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { BrewPrepView } from "@/components/mgr/views/brew-prep";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { brewPullsPayload, type BrewPrepViewModel } from "@/lib/mgr/brew-prep-view";

/** Save plan is at the foot of the page, so the note above the pull list would appear out of sight. Defined out here so it
 *  runs once, when the note appears. */
const scrollToNotice = (note: HTMLElement | null) => note?.scrollIntoView({ block: "center" });

export function PrepForm({ batchId, model, notice, onChange, onSaved, planActions, brand, tabHrefs }: { batchId: string; model: BrewPrepViewModel; notice: string | null; onChange: (patch: Partial<BrewPrepViewModel>) => void; onSaved: () => void; planActions?: ReactNode; brand?: ReactNode; tabHrefs: { Prep: string; "Brew day": string } }) {
  const router = useRouter();
  const { busy, error, run } = useCommandAction();
  return <>
    {notice && <div ref={scrollToNotice}><DraftNotice>{notice}</DraftNotice></div>}
    <BrewPrepView model={model} onChange={onChange} tabHrefs={tabHrefs} planActions={planActions} brand={brand} submitting={busy}
      onSave={() => { void run("save_batch_pulls", { batchId, ...brewPullsPayload(model) }, () => {
        // One transition: the typed pulls go only once the page brings the saved ones, so the old amounts never show.
        startTransition(() => { onSaved(); router.push(tabHrefs["Brew day"]); });
      }); }}
      onPrint={() => window.print()} messages={<CommandFormMessage error={error} />} />
  </>;
}
