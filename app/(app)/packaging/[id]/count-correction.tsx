// app/(app)/packaging/[id]/count-correction.tsx — Correct counts on a closed
// run: binds PackagingCountCorrection to correct_packaging_run_outputs. The
// replacement stock must land in the run's original bin (`finishedBin`), so a
// bin is chosen only for a run that never made stock.
"use client";

import { useState } from "react";
import { toast } from "sonner";
import { PackagingCountCorrection } from "@/components/mgr/views/close-packaging-run";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { countCorrectionReason, finishedGoodsStart, onlyBinIn } from "@/lib/mgr/close-packaging-run-view";
import { useCommandAction } from "@/lib/commands/use-command-form";

type Output = { sku_id: string; sku_name: string | null; qty_planned: number; qty_actual: number | null; whole: boolean };

export function CountCorrection({ runId, previousCorrectionId, outputs, bblDrawn, finishedBin, locations, bins }: {
  runId: string; previousCorrectionId: string | null; outputs: Output[]; bblDrawn: number | null;
  finishedBin: { location_id: string; bin_id: string } | null;
  locations: { id: string; name: string }[]; bins: { id: string; location_id: string; name: string }[];
}) {
  const [fields, setFields] = useState(() => ({
    reason: "", bblDrawn: String(bblDrawn ?? ""),
    ...(finishedBin ? { locationId: finishedBin.location_id, binId: finishedBin.bin_id } : finishedGoodsStart(locations, bins)),
  }));
  const [quantities, setQuantities] = useState(() => Object.fromEntries(outputs.map(row => [row.sku_id, String(row.qty_actual ?? "")])));
  const { busy, blocked, pending, error, run } = useCommandAction(runId);
  const retry = pending?.name === "correct_packaging_run_outputs" && !busy;
  const model = {
    ...fields, choosesBin: !finishedBin, locations, bins,
    outputs: outputs.map(row => ({ id: row.sku_id, name: row.sku_name ?? row.sku_id, qty: quantities[row.sku_id], planned: row.qty_planned, recorded: row.qty_actual, whole: row.whole })),
  };
  return <PackagingCountCorrection model={model} disabled={busy || blocked} retry={retry}
    onField={(field, value) => setFields(previous => ({ ...previous, [field]: value, ...(field === "locationId" ? { binId: onlyBinIn(bins, value) } : {}) }))}
    onOutput={(id, value) => setQuantities(previous => ({ ...previous, [id]: value }))}
    onSubmit={() => {
      if (busy) return;
      if (retry) { void run(pending.name, pending.input, () => toast.success("Counts corrected"), { requestId: pending.requestId }); return; }
      if (blocked || countCorrectionReason(model)) return;
      void run("correct_packaging_run_outputs", {
        runId, previousCorrectionId, reason: fields.reason, bblDrawn: Number(fields.bblDrawn), locationId: fields.locationId, binId: fields.binId,
        outputs: outputs.map(row => ({ skuId: row.sku_id, qtyActual: Number(quantities[row.sku_id]) })),
      }, () => toast.success("Counts corrected"));
    }}
    messages={<CommandFormMessage error={error} />} />;
}
