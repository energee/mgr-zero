// app/(app)/packaging/schedule-run-form.tsx — CommandForm for
// schedule_packaging_run or an unstarted plan's update_packaging_run over
// the shared SchedulePackagingRunView: the brand
// being packaged and the date commit the run; the source tank is optional here
// (picked later, on the run's own page); outputs are a planned count per
// package of the chosen brand. The model comes from the page's reads through
// toSchedulePackagingRunView; the shared requirement query supplies current shortages.
// The planned date starts on the brewery's today (#1508). `sourceOccupancyId`
// (Ready to package's Schedule link) opens the sheet on that tank and its brand;
// an id that is no longer an occupied tank leaves the sheet closed and blank.
// Saving or closing drops ?schedule=, so a reload does not reopen the sheet.
"use client";

import { useCommandQuery } from "@/components/mgr/query-provider";
import type { PackagingRequirement } from "@/lib/mgr/packaging-actuals";
import { packagingMaterialsWarning } from "@/lib/mgr/production-workflow";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { E } from "@/components/mgr/e";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { SchedulePackagingRunView } from "@/components/mgr/views/schedule-packaging-run";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { plannedPackageQty, scheduleRunReason, scheduleRunSelection, toSchedulePackagingRunView, type ScheduleRunData, type ScheduleRunDraft } from "@/lib/mgr/schedule-packaging-run-view";

export function ScheduleRunForm({ catalogHref, today, sourceOccupancyId, edit, ...data }: ScheduleRunData & { catalogHref: string | null; today: string; sourceOccupancyId?: string; edit?: { runId: string; draft: ScheduleRunDraft } }) {
  const router = useRouter();
  const source = data.occupancies.find((occupancy) => occupancy.occupancy_id === sourceOccupancyId);
  const empty: ScheduleRunDraft = edit?.draft ?? { brandId: source?.brand_id ?? "", occupancyId: source?.occupancy_id ?? "", plannedOn: today, qty: {} };
  const [draft, setDraft] = useState(empty);
  const change = (patch: Partial<ScheduleRunDraft>) => setDraft((prev) => ({ ...prev, ...patch }));
  const model = toSchedulePackagingRunView(data, draft, today, edit?.runId);
  // update_packaging_run can replace a source, but cannot detach an existing one.
  if (edit?.draft.occupancyId) model.sourceOptions = model.sourceOptions.filter(option => option.value !== "");
  const outputs = model.outputs
    .filter((output) => plannedPackageQty(output.qty) > 0)
    .map((output) => ({ skuId: output.key, qtyPlanned: plannedPackageQty(output.qty) }));
  const dropLink = () => { if (sourceOccupancyId) router.replace("/packaging", { scroll: false }); };
  const form = useCommandForm(edit ? "update_packaging_run" : "schedule_packaging_run", {
    target: edit?.runId,
    build: () => edit
      ? { runId: edit.runId, requireUnstarted: true, ...(draft.occupancyId !== edit.draft.occupancyId ? { occupancyId: draft.occupancyId || undefined } : {}), outputs }
      : { brandId: draft.brandId, plannedOn: draft.plannedOn, occupancyId: draft.occupancyId || undefined, outputs },
    reset: () => setDraft(empty),
    defaultOpen: source !== undefined,
    onSuccess: dropLink,
  });
  const materials = useCommandQuery<{ planned: PackagingRequirement[] }>("get_packaging_material_plan", { outputs }, form.open && outputs.length > 0);
  const materialWarning = materials.data && packagingMaterialsWarning(materials.data.planned);
  const select = (field: "brandId" | "occupancyId", value: string) => {
    setDraft(previous => scheduleRunSelection(data, previous, field, value));
    form.setError(null);
  };
  return (
    <CommandForm open={form.open} onOpenChange={open => { form.setOpen(open); if (!open && !form.submitting) dropLink(); }} title={edit ? "Edit packages and tank" : "Schedule run"} trigger={<Button size="sm" variant={edit ? "outline" : "default"}>{edit ? "Edit packages and tank" : "Schedule run"}</Button>}>
      <form onSubmit={(event) => { if (scheduleRunReason(model)) event.preventDefault(); else void form.submit(event); }} className="flex flex-col gap-4">
        <fieldset disabled={form.busy} className="flex flex-col gap-4">
          <SchedulePackagingRunView
            editing={Boolean(edit)}
            catalogHref={catalogHref}
            model={{ ...model, materials: materials.data?.planned.map(row => [row.name, `${row.qty} ${row.unit}`, row.onHand ?? "—", row.short === undefined ? "—" : Math.max(0, row.short)]), materialsMessage: outputs.length ? "Loading material requirements…" : "Choose planned outputs to preview materials.", warning: materialWarning }}
            controls={{
              plannedOn: (plannedOn) => change({ plannedOn }),
              brand: (brandId) => select("brandId", brandId),
              source: (occupancyId) => select("occupancyId", occupancyId),
              qty: (skuId, value) => setDraft((prev) => ({ ...prev, qty: { ...prev.qty, [skuId]: value } })),
            }}
            messages={<CommandFormMessage error={form.error ?? (materials.error instanceof Error ? materials.error.message : null)} />}
            footer={<CommandFormFooter>{E.submit(edit ? "Save changes" : "Save run plan", { submitting: form.submitting, reason: scheduleRunReason(model) })}</CommandFormFooter>}
          />
        </fieldset>
      </form>
    </CommandForm>
  );
}
