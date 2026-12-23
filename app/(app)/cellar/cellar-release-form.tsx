// app/(app)/cellar/cellar-release-form.tsx — Emptied — packaging pending: ends a
// tank stay on the day it emptied (release_tank_for_packaging), so the tank can be
// reused before its packages are counted. Opened from the Transfer menu.
"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { CommandForm, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { occupancyIdentity, type TransferOccupancy } from "@/lib/mgr/cellar-transfer-view";
import { bblExact } from "@/lib/volume";

/** The menu freezes source when opened, so a refresh cannot change the balance being confirmed. */
export function CellarReleaseForm({ source, today, onClose }: { source: TransferOccupancy; today: string; onClose: () => void }) {
  const formId = useId();
  const [emptiedOn, setEmptiedOn] = useState(today);
  const [confirmed, setConfirmed] = useState(false);
  const balance = bblExact(source.bbl, 8);
  const form = useCommandForm("release_tank_for_packaging", {
    defaultOpen: true,
    target: "cellar-transfer",
    build: () => ({ occupancyId: source.occupancy_id, emptiedOn, confirmInTankBbl: source.bbl }),
    reset: () => { setEmptiedOn(today); setConfirmed(false); },
    onSuccess: onClose,
  });
  const reason = !emptiedOn || emptiedOn > today ? "Choose an emptied date no later than today." : !confirmed ? "Confirm the tank is physically empty and its exact balance is awaiting packaging reconciliation." : null;
  return <CommandForm open={form.open} onOpenChange={open => {
    if (form.busy) return;
    form.setOpen(open);
    if (!open) onClose();
  }} title="Emptied — packaging pending"
    footer={E.pin(<IrreversibleSubmit formId={formId} label="Release tank — packaging pending" reason={reason} submitting={form.submitting} />)}>
    <form id={formId} onSubmit={event => {
      if (reason || form.submitting) { event.preventDefault(); return; }
      void form.submit(event);
    }}>
      <fieldset className="flex flex-col gap-3" disabled={form.submitting}>
        {E.fld(source.vessel_name ?? "Source tank", occupancyIdentity(source))}
        {E.fld("Balance awaiting reconciliation", balance)}
        <p>Use this only after the tank is physically empty and the final package counts are not yet recorded. This frees this tank for reuse and preserves its history. It does not record loss or add packaged inventory. Beer in other tanks is unchanged.</p>
        <p>The batch stays open. Reconcile the final counts in <Link href="/packaging#pending-reconciliation" className="text-primary underline">Packaging</Link> before completing the batch or filing a report covering this date.</p>
        {E.edit("Emptied on", emptiedOn, "date", undefined, { max: today, required: true, onChange: day => { setEmptiedOn(day); setConfirmed(false); } })}
        <label className="flex items-center justify-between gap-3">
          {source.vessel_name} is physically empty. Its full {balance} balance is awaiting packaging reconciliation, not loss.
          {E.sw(confirmed, `Confirm ${balance} awaiting packaging reconciliation from ${source.vessel_name}`, setConfirmed, form.submitting)}
        </label>
      </fieldset>
      <CommandFormMessage error={form.error} />
    </form>
  </CommandForm>;
}
