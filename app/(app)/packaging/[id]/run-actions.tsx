// app/(app)/packaging/[id]/run-actions.tsx — the packaging run's next verb,
// by state: Start run (update_packaging_run stamping startedAt, with the source
// tank in the same call when none was picked at scheduling — starting needs a
// tank), or close it (close_packaging_run: actual outputs, lot, packaged date,
// and the finished-goods location + bin). Barrels drawn starts from the
// planned outputs' draw, and the finished-goods location and bin start on the
// only one; Close re-reads the material plan before it sends (#1508). Add package
// saves a package nobody planned, so it can be counted on the same run.
"use client";

import { PackagingSourcePicker, type PackagingSourceOccupancy as Occupancy } from "@/components/mgr/views/plan-actions";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { PackagingCloseFields } from "@/components/mgr/views/close-packaging-run";
import { emptyPackagingActual, packagingActualPayload, patchActual, removeActual, suggestedPackagingActuals, unsourcedRequirements, zeroRowsAt, type PackagingClosePlan } from "@/lib/mgr/packaging-actuals";
import { useBrewery, useCommandContext } from "@/lib/brewery-provider";
import { command } from "@/lib/commands/client";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { finishedGoodsStart, onlyBinIn, packagingCloseReason } from "@/lib/mgr/close-packaging-run-view";
import { plannedDrawBbl } from "@/lib/mgr/schedule-packaging-run-view";

type Output = { id: string; sku_id: string; qty_planned: number; qty_actual: number | null; sku_name: string | null; whole: boolean; bbl_per_unit: number | null };
type Location = { id: string; name: string };
type Bin = { id: string; location_id: string; name: string };

export function PickAndStartForm({ runId, occupancies }: { runId: string; occupancies: Occupancy[] }) {
  const { busy, error, run } = useCommandAction();
  return <PackagingSourcePicker occupancies={occupancies} busy={busy} error={error}
    onPick={occupancyId => { void run("update_packaging_run", { runId, occupancyId, startedAt: new Date().toISOString() }); }} />;
}

export function StartRunButton({ runId }: { runId: string }) {
  const { busy, error, run } = useCommandAction();
  return (
    <div className="flex flex-col gap-2">
      <CommandFormMessage error={error} />
      <Button className="w-full md:w-fit md:self-end" disabled={busy} onClick={() => run("update_packaging_run", { runId, startedAt: new Date().toISOString() })}>Start run</Button>
    </div>
  );
}

/** The materials the planned packages need, with their amounts, as one string to compare two reads of a plan. */
const plannedAmounts = (plan: PackagingClosePlan) => plan.planned.filter(row => row.qty > 0).map(row => `${row.materialId} ${row.qty}`).sort().join();
const PLAN_CHANGED = "The material plan changed. Check the material actuals against it, then close again.";

/** Recheck the packages and material plan before submitting the close. `packages` are the active packages of the run's brand. */
export function CloseRunForm({ runId, outputs, packages, locations, bins, today, initialPlan }: { runId: string; outputs: Output[]; packages: { id: string; name: string }[]; locations: Location[]; bins: Bin[]; today: string; initialPlan: PackagingClosePlan }) {
  const breweryId = useBrewery();
  const context = useCommandContext();
  const router = useRouter();
  const draw = plannedDrawBbl(outputs.map(row => ({ qty: row.qty_planned, bblPerUnit: row.bbl_per_unit ?? undefined })));
  // close_packaging_run records the draw to three decimals.
  const [fields, setFields] = useState({ bblDrawn: draw === undefined ? "" : String(Number(draw.toFixed(3))), lotCode: "", packagedOn: today, bestBy: "", ...finishedGoodsStart(locations, bins) });
  // A package planned at 0 was added after the start, so its count starts blank rather than as a 0 nobody counted.
  const [quantities, setQuantities] = useState(Object.fromEntries(outputs.map(row => [row.sku_id, row.qty_planned ? String(row.qty_planned) : ""])));
  const [plan, setPlan] = useState(initialPlan);
  const [actuals, setActuals] = useState(() => suggestedPackagingActuals(initialPlan));
  const { busy, blocked, pending, error, setError, run } = useCommandAction(runId);
  const [reviewing, setReviewing] = useState(false);
  const inFlight = useRef(false);
  const retry = pending?.name === "close_packaging_run" && !busy;
  const model = { ...fields, outputs: outputs.map(row => ({ id: row.sku_id, name: row.sku_name ?? row.sku_id, qty: quantities[row.sku_id] ?? "", planned: row.qty_planned, recorded: row.qty_actual, whole: row.whole })), plan, actuals, locations, bins };
  /** Show a re-read plan. Its new materials join the rows already being filled in. */
  function showPlan(current: PackagingClosePlan) {
    setPlan(current);
    setActuals(previous => [...previous, ...suggestedPackagingActuals({ planned: unsourcedRequirements(current.planned, previous), sources: current.sources })]);
  }
  /** Save an unplanned package at 0 planned. update_packaging_run replaces every output, so the saved ones are read
   *  again and sent back with it. 0 planned adds no amounts, so different planned amounts mean the plan changed since
   *  the page loaded. */
  async function addPackage(skuId: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setReviewing(true); setError(null);
    try {
      const saved = await command(breweryId, "get_packaging_run", { runId }, undefined, context) as { outputs: Output[] };
      const planned = saved.outputs.filter(row => row.sku_id !== skuId).map(row => ({ skuId: row.sku_id, qtyPlanned: row.qty_planned }));
      if (!await run("update_packaging_run", { runId, outputs: [...planned, { skuId, qtyPlanned: 0 }] })) return;
      const current = await command(breweryId, "get_packaging_close_plan", { runId }, undefined, context) as PackagingClosePlan;
      showPlan(current);
      if (plannedAmounts(current) !== plannedAmounts(plan)) setError(PLAN_CHANGED);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add the package");
    } finally {
      inFlight.current = false;
      setReviewing(false);
    }
  }
  /** Re-read the material plan and packages, then close against them. A plan that changed since the page loaded is shown
   *  instead of sent, so the actuals are reviewed against it first; close_packaging_run would refuse the old revision
   *  anyway. It would record a package this form does not list as 0, so changed packages reload the page instead. */
  async function reviewAndClose() {
    if (inFlight.current) return;
    inFlight.current = true;
    setReviewing(true); setError(null);
    try {
      const [current, saved] = await Promise.all([
        command(breweryId, "get_packaging_close_plan", { runId }, undefined, context),
        command(breweryId, "get_packaging_run", { runId }, undefined, context),
      ]) as [PackagingClosePlan, { outputs: Output[] }];
      showPlan(current);
      if (saved.outputs.length !== outputs.length || saved.outputs.some(row => !outputs.some(shown => shown.sku_id === row.sku_id))) {
        router.refresh();
        setError("The packages on this run changed. Check the counts and material actuals, then close again.");
        return;
      }
      if (current.revision !== plan.revision) {
        setError(PLAN_CHANGED);
        return;
      }
      if (packagingCloseReason({ ...model, plan: current })) {
        setError("The available material stock changed. Check the current sources and actuals, then close again.");
        return;
      }
      await run("close_packaging_run", {
        runId, ...fields, bblDrawn: Number(fields.bblDrawn), bestBy: fields.bestBy || undefined,
        outputs: outputs.map(row => ({ skuId: row.sku_id, qtyActual: Number(quantities[row.sku_id]) })),
        planRevision: current.revision, actuals: packagingActualPayload(zeroRowsAt(actuals, fields.locationId, fields.binId)),
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not review material plan");
    } finally {
      inFlight.current = false;
      setReviewing(false);
    }
  }
  return <PackagingCloseFields model={model}
    disabled={busy || blocked || reviewing} retry={retry}
    onField={(field, value) => setFields(previous => ({ ...previous, [field]: value, ...(field === "locationId" ? { binId: onlyBinIn(bins, value) } : {}) }))}
    addable={packages.filter(sku => !outputs.some(row => row.sku_id === sku.id)).map(sku => ({ value: sku.id, label: sku.name }))}
    onAddPackage={addPackage}
    onOutput={(id, value) => setQuantities(previous => ({ ...previous, [id]: value }))}
    onActual={(key, patch) => setActuals(previous => patchActual(previous, key, patch))}
    onAdd={materialId => setActuals(previous => [...previous, emptyPackagingActual(materialId)])}
    onRemove={key => setActuals(previous => removeActual(previous, key))}
    onSubmit={() => {
      if (busy || reviewing) return;
      if (retry) { void run(pending.name, pending.input, undefined, { requestId: pending.requestId }); return; }
      if (blocked || packagingCloseReason(model)) return;
      void reviewAndClose();
    }}
    messages={<CommandFormMessage error={error} />} />;
}
