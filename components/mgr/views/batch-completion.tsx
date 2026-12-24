// Opened with one batch to choose, it reviews that batch at once; the loss line leads and the
// ledger figures stay behind Details (#1508).
"use client";

import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { batchCompletionAcknowledgement, completionLoss, type BatchCompletionPhase } from "@/lib/mgr/batch-completion-state";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { submitReason } from "@/lib/mgr/submit-reason";
import { bblExact } from "@/lib/volume";
import { batchCompletionState } from "@/lib/mgr/production-workflow";

export type BatchCompletionPreview = {
  /** The brewery's day at review: the latest day the tanks can have been emptied. A saved receipt has none. */
  today?: string;
  batchId: string; closedAt: string | null; baselineBbl: number; packagedBbl: number;
  attributedBbl: number; residualBbl: number; thresholdBbl: number; adjustmentId: string | null;
  inTankBbl: number; inTankRequiresConfirmation: boolean; inTank: { occupancyId: string; vesselId: string; vesselName: string; bbl: number }[];
};

export function BatchCompletionView({ batches, open, onOpenChange, batchId, preview, phase, error,
  confirmInTank, onConfirmInTank, emptiedOn, onEmptiedOn, onReview, onSubmit,
}: {
  batches: { id: string; label: string }[]; open: boolean; onOpenChange: (open: boolean) => void;
  batchId: string; preview: BatchCompletionPreview | null; phase: BatchCompletionPhase; error: string | null;
  confirmInTank: boolean; onConfirmInTank: (checked: boolean) => void;
  emptiedOn: string; onEmptiedOn: (day: string) => void;
  onReview: (id: string) => void; onSubmit: (event: React.FormEvent) => void;
}) {
  const none = batches.length === 0;
  const frozen = phase === "loading" || phase === "submitting" || phase === "unknown" || phase === "saved";
  // Saved pre-upgrade receipts deliberately retain their original shape without tank metadata.
  const reviewed = preview?.batchId === batchId ? preview : null;
  const unsaved = phase === "saved" ? null : reviewed;
  const completion = batchCompletionState(reviewed, confirmInTank);
  const acknowledgement = unsaved && batchCompletionAcknowledgement(unsaved);
  // The emptied day, a batch, then the write-off switch. Nothing while the preview loads: the loading line already says so.
  const missing: string[] = [];
  if (unsaved && !emptiedOn) missing.push("an emptied date");
  if (!batchId) missing.push("a batch");
  else if (completion === "review_required") missing.push("a current completion preview");
  else if (completion === "acknowledgement_required") missing.push(`the “${acknowledgement}” switch turned on`);
  const reason = phase === "loading" ? null : submitReason(missing);
  return <div className="flex flex-col items-start gap-2"><CommandForm open={open} title="Complete batch"
    onOpenChange={next => { onOpenChange(next); if (next && batches.length === 1 && !batchId) onReview(batches[0].id); }}
    trigger={<Button variant="outline" className="w-full md:w-fit" disabled={none} aria-describedby={none ? "completion-none" : undefined}>Complete batch</Button>}>
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      {E.pick("Batch", batchId, [{ value: "", label: "Batch to complete" }, ...batches.map(batch => ({ value: batch.id, label: batch.label }))], { onChange: onReview, disabled: frozen })}
      {phase === "loading" && <p className="text-sm text-muted-foreground">Calculating from the cellar ledger...</p>}
      {batchId && phase === "idle" && <Button type="button" variant="outline" onClick={() => onReview(batchId)}>Review completion again</Button>}
      {reviewed && <p className="text-sm font-medium">{completionLoss(reviewed)}</p>}
      {reviewed && <details className="text-sm"><summary>Details</summary><dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2">
        <dt>Baseline</dt><dd className="text-right">{bblExact(reviewed.baselineBbl, 8)}</dd>
        <dt>Frozen packaged</dt><dd className="text-right">{bblExact(reviewed.packagedBbl, 8)}</dd>
        <dt>Prior attributed</dt><dd className="text-right">{bblExact(reviewed.attributedBbl, 8)}</dd>
        <dt>Threshold</dt><dd className="text-right">{bblExact(reviewed.thresholdBbl, 8)}</dd>
        <dt>Predicted residual</dt><dd className="text-right">{bblExact(reviewed.residualBbl, 8)}</dd>
      </dl></details>}
      {unsaved && <>
        {E.edit("Emptied on", emptiedOn, "date", undefined, { max: unsaved.today, required: true, disabled: frozen, onChange: onEmptiedOn })}
        <p className="text-xs text-muted-foreground">Completing closes every open occupancy on that day. A residual at or above the threshold becomes one automatic loss reconciliation, reported on that day.</p>
      </>}
      {acknowledgement && <div className="flex items-center justify-between gap-3"><span>{acknowledgement}</span><fieldset disabled={frozen}>{E.sw(confirmInTank, acknowledgement, onConfirmInTank)}</fieldset></div>}
      {phase === "unknown" && <CommandFormMessage tone="warning">No trustworthy response arrived. The batch and request are frozen; retry unchanged to recover the original result.</CommandFormMessage>}
      <div role="status">{E.polite(phase === "saved" ? "Batch completed and saved." : null)}</div>
      <CommandFormMessage error={error} />
      <CommandFormFooter><IrreversibleSubmit label={phase === "unknown" ? "Retry unchanged completion" : phase === "saved" ? "Batch completed" : "Complete batch"}
        reason={reason} submitting={phase === "submitting"} busy="Completing..." disabled={!reviewed || completion === "completed" || phase === "saved"} /></CommandFormFooter>
    </form>
  </CommandForm>{none && <p id="completion-none" className="text-xs text-muted-foreground">No brewed batch is open to complete.</p>}</div>;
}
