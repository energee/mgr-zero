// app/(app)/cellar/cellar-release-form.tsx — Emptied — packaging pending: ends a
// tank stay on the day it emptied (release_tank_for_packaging), so the tank can be
// reused before its packages are counted. Opened from the Transfer menu.
"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { CommandForm, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { occupancyIdentity, type TransferOccupancy } from "@/lib/mgr/cellar-transfer-view";
import { bblExact } from "@/lib/volume";

type ReleaseSource = Pick<TransferOccupancy, "occupancy_id" | "vessel_name" | "batch_no" | "brand_name" | "bbl">;

export function FreeTankButton({ source, today }: { source: ReleaseSource; today: string }) {
  const [reviewed, setReviewed] = useState<ReleaseSource | null>(null);
  return <>
    <Button type="button" variant="outline" onClick={() => setReviewed(source)}>Free tank</Button>
    {reviewed && <CellarReleaseForm source={reviewed} today={today} onClose={() => setReviewed(null)} />}
  </>;
}

/** The opener freezes source, so a refresh cannot change the balance being confirmed. */
export function CellarReleaseForm({ source, today, onClose }: { source: ReleaseSource; today: string; onClose: () => void }) {
  const formId = useId();
  const [emptiedOn, setEmptiedOn] = useState(today);
  const [confirmed, setConfirmed] = useState(false);
  const balance = bblExact(source.bbl, 8);
  const empty = source.bbl === 0;
  const form = useCommandForm("release_tank_for_packaging", {
    defaultOpen: true,
    target: "cellar-transfer",
    build: () => ({ occupancyId: source.occupancy_id, emptiedOn, confirmInTankBbl: source.bbl }),
    reset: () => { setEmptiedOn(today); setConfirmed(false); },
    onSuccess: onClose,
  });
  let reason: string | null = null;
  if (!emptiedOn || emptiedOn > today) reason = "Choose an emptied date no later than today.";
  else if (!confirmed) reason = empty ? "Check the counts and confirm the tank is physically empty." : "Confirm the tank is physically empty and its exact balance is awaiting packaging reconciliation.";
  return <CommandForm open={form.open} onOpenChange={open => {
    if (form.busy) return;
    form.setOpen(open);
    if (!open) onClose();
  }} title={empty ? "Free tank" : "Emptied — packaging pending"}
    footer={E.pin(<IrreversibleSubmit formId={formId} label={empty ? "Free tank" : "Release tank — packaging pending"} reason={reason} submitting={form.submitting} />)}>
    <form id={formId} onSubmit={event => {
      if (reason || form.submitting) { event.preventDefault(); return; }
      void form.submit(event);
    }}>
      <fieldset className="flex flex-col gap-3" disabled={form.submitting}>
        {E.fld(source.vessel_name ?? "Source tank", occupancyIdentity(source))}
        {E.fld(empty ? "Tank balance" : "Balance awaiting reconciliation", balance)}
        {empty ? <p>Check the counts first. Barrels drawn cannot be lowered after the tank is freed. No packaging reconciliation is pending, and beer in other tanks is unchanged.</p> : <p>This frees the tank without recording a loss or packaged beer. Reconcile the final counts in <Link href="/packaging#pending-reconciliation" className="text-primary underline">Packaging</Link> before completing the batch or filing a report covering this date.</p>}
        {E.edit("Emptied on", emptiedOn, "date", undefined, { max: today, required: true, onChange: day => { setEmptiedOn(day); setConfirmed(false); } })}
        <label className="flex items-center justify-between gap-3">
          {empty ? `${source.vessel_name} is physically empty and the counts are correct.` : `${source.vessel_name} is physically empty. Its full ${balance} balance is awaiting packaging reconciliation, not loss.`}
          {E.sw(confirmed, empty ? `Confirm ${source.vessel_name} is empty and counts are correct` : `Confirm ${balance} awaiting packaging reconciliation from ${source.vessel_name}`, setConfirmed, form.submitting)}
        </label>
      </fieldset>
      <CommandFormMessage error={form.error} />
    </form>
  </CommandForm>;
}
