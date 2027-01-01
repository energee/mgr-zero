// app/(app)/packaging/[id]/material-correction.tsx — binds the shared
// material-correction view to correct_packaging_material_record.
"use client";

import { useState } from "react";
import { toast } from "sonner";
import { PackagingMaterialCorrection } from "@/components/mgr/views/packaging-materials";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { emptyPackagingActual, packagingActualPayload, packagingCorrectionPlan, packagingCorrectionReason, patchActual, removeActual, type PackagingActualDraft, type PackagingClosePlan, type PackagingMaterialRecord } from "@/lib/mgr/packaging-actuals";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function MaterialCorrection({ runId, record, plan, locations, bins }: { runId: string; record: PackagingMaterialRecord; plan: PackagingClosePlan; locations: { id: string; name: string }[]; bins: { id: string; location_id: string; name: string }[] }) {
  const [reason, setReason] = useState("");
  const [rows, setRows] = useState<PackagingActualDraft[]>(() => record.actuals.map((row, index) => ({ key: String(index), materialId: row.material_id, locationId: row.location_id, binId: row.bin_id, lotId: row.lot_id, used: String(row.qty_used), loss: String(row.qty_loss), unused: String(row.qty_unused) })));
  const { busy, blocked, pending, error, run } = useCommandAction(runId);
  const retry = pending?.name === "correct_packaging_material_record" && !busy;
  const restored = packagingCorrectionPlan(plan, record);
  const needs = retry ? null : packagingCorrectionReason(reason, rows, restored);
  return <PackagingMaterialCorrection plan={restored} rows={rows} locations={locations} bins={bins} reason={reason} disabled={busy || blocked} retry={retry} needs={needs}
    onReason={setReason} onChange={(key, patch) => setRows(previous => patchActual(previous, key, patch))}
    onAdd={materialId => setRows(previous => [...previous, emptyPackagingActual(materialId)])}
    onRemove={key => setRows(previous => removeActual(previous, key))}
    onSubmit={() => {
      if (busy) return;
      if (retry) { void run(pending.name, pending.input, () => toast.success("Material actuals corrected"), { requestId: pending.requestId }); return; }
      if (!blocked && !needs) void run("correct_packaging_material_record", { recordId: record.id, reason, actuals: packagingActualPayload(rows) }, () => toast.success("Material actuals corrected"));
    }}
    messages={<CommandFormMessage error={error} />} />;
}
