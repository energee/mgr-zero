// app/(app)/locations/taproom-bin-form.tsx — Admin's Taproom bin pick on
// Location detail (set_taproom_bin). Picking a bin is the save; a failed save
// puts the pick back, as Portal fulfillment warehouse does.
"use client";

import { useId, useState } from "react";
import { toast } from "sonner";
import { E } from "@/components/mgr/e";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { FieldDescription } from "@/components/ui/field";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { EVERY_BIN } from "@/lib/mgr/location-view";

/** `currentId` is the marked bin, or "" when every bin at the location is the taproom's. */
export function TaproomBinForm({ locationId, bins, currentId }: { locationId: string; bins: readonly { id: string; name: string }[]; currentId: string }) {
  const id = useId(), helpId = `${id}-help`;
  const { busy, error, run } = useCommandAction();
  const [binId, setBinId] = useState(currentId);
  // Follow a bin saved elsewhere, without redrawing the pick and losing keyboard focus.
  const [seen, setSeen] = useState(currentId);
  if (seen !== currentId) { setSeen(currentId); setBinId(currentId); }
  const pick = async (next: string) => {
    if (busy || next === binId) return;
    setBinId(next);
    if (await run("set_taproom_bin", { locationId, binId: next || null }, undefined, { target: locationId })) toast.success("Taproom bin updated");
    else setBinId(binId);
  };
  return <>
    {E.pick("Taproom bin", binId, [{ value: "", label: EVERY_BIN }, ...bins.map(bin => ({ value: bin.id, label: bin.name }))], {
      id, onChange: next => void pick(next), "aria-describedby": helpId,
      description: <FieldDescription id={helpId}>{binId ? "Weekly count lists only this bin. A tapped keg moves here, and a kicked keg leaves from here first." : "Weekly count lists every bin at this location."}</FieldDescription>,
    })}
    <CommandFormMessage error={error} />
  </>;
}
