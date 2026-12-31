// app/(app)/packaging/[id]/run-actions.tsx — the packaging run's next verb,
// by state: Start run (update_packaging_run stamping startedAt, with the source
// tank in the same call when none was picked at scheduling — starting needs a
// tank), or close it (close_packaging_run: actual outputs, lot, packaged date,
// and the finished-goods location + bin). Barrels drawn and each material's
// Used follow the typed counts until someone changes them, and the
// finished-goods location and bin start on the only one; Close re-reads the
// material plan before it sends (#1508). Unfinished close entries stay in this
// tab per person, brewery and run. Add package saves a package nobody planned,
// so it can be counted on the same run.
"use client";

import { PackagingSourcePicker, type PackagingSourceOccupancy as Occupancy } from "@/components/mgr/views/plan-actions";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { PackagingCloseFields } from "@/components/mgr/views/close-packaging-run";
import { countedRequirements, emptyPackagingActual, followSuggestions, packagingActualPayload, patchActual, removeActual, suggestedPackagingActuals, zeroRowsAt, type PackagingActualDraft, type PackagingClosePlan } from "@/lib/mgr/packaging-actuals";
import { useBrewery, useCommandContext } from "@/lib/brewery-provider";
import { command } from "@/lib/commands/client";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { finishedGoodsStart, onlyBinIn, packagingCloseReason, suggestedDrawBbl } from "@/lib/mgr/close-packaging-run-view";
import { plannedDrawBbl, plannedPackageQty } from "@/lib/mgr/schedule-packaging-run-view";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { packagingCloseDraftKey, readPackagingCloseDraft, writePackagingCloseDraft, type PackagingCloseChoices } from "@/lib/mgr/packaging-close-draft";

const RESTORED = "Restored what you had entered. Check it before you close the run.";
const MATERIALS_CHANGED = "Restored your counts and lot details. The material plan changed, so material entries start over. Check them before closing.";
const NOT_KEPT = "What you enter could not be kept in this tab. It is lost if you leave before closing the run.";

/** A terminal run has no unfinished close, including when a saved request closed it on another page. */
export function ClearCloseRunDraft({ runId }: { runId: string }) {
  const key = packagingCloseDraftKey(useCommandContext(), runId);
  useEffect(() => {
    try { sessionStorage.removeItem(key); }
    catch { toast.error("The unfinished close entries could not be removed from this tab."); }
  }, [key]);
  return null;
}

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
const STOCK_CHANGED = "The available material stock changed. Check the current sources and actuals, then close again.";

/** Recheck the packages and material plan before submitting the close. `packages` are the active packages of the run's brand. */
export function CloseRunForm({ runId, outputs, packages, locations, bins, today, initialPlan }: { runId: string; outputs: Output[]; packages: { id: string; name: string }[]; locations: Location[]; bins: Bin[]; today: string; initialPlan: PackagingClosePlan }) {
  const breweryId = useBrewery();
  const context = useCommandContext();
  const router = useRouter();
  const key = packagingCloseDraftKey(context, runId);
  const [initial] = useState((): PackagingCloseChoices => ({
    typed: { lotCode: "", packagedOn: null, bestBy: "", ...finishedGoodsStart(locations, bins) },
    // A package added after the start has no count yet.
    quantities: Object.fromEntries(outputs.map(row => [row.sku_id, row.qty_planned ? String(row.qty_planned) : ""])),
    typedDraw: null,
    changed: { rows: [], edited: [""] },
  }));
  const [choices, setChoices] = useState(initial);
  const { typed, quantities, typedDraw, changed } = choices;
  const [plan, setPlan] = useState(initialPlan);
  // A refresh after adding a package must not restore over entries already being edited.
  const [loaded] = useState(() => ({ revision: initialPlan.revision, locations, bins }));
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    function restore() {
      try {
        const kept = readPackagingCloseDraft(sessionStorage.getItem(key), loaded.revision, loaded.locations, loaded.bins);
        if (kept) {
          setChoices(kept.choices);
          setNotice(kept.planChanged ? MATERIALS_CHANGED : RESTORED);
        }
      } catch { setNotice("What you had entered could not be restored. Enter it again."); }
    }
    restore();
  }, [key, loaded]);
  function keep(next: PackagingCloseChoices, revision: string) {
    try {
      sessionStorage.removeItem(key);
      if (JSON.stringify(next) !== JSON.stringify(initial)) writePackagingCloseDraft(sessionStorage, key, revision, next);
      if (notice === NOT_KEPT) setNotice(null);
    } catch { setNotice(NOT_KEPT); }
  }
  function change(patch: Partial<PackagingCloseChoices>) {
    const next = { ...choices, ...patch };
    setChoices(next);
    keep(next, plan.revision);
  }
  function clearDraft() {
    try { sessionStorage.removeItem(key); }
    catch { setNotice("The unfinished close entries could not be removed from this tab."); }
  }
  function startOver() {
    try {
      sessionStorage.removeItem(key);
      setChoices(initial);
      setNotice(null);
      setError(null);
    } catch { setNotice("The unfinished close entries could not be removed from this tab."); }
  }
  const { busy, blocked, pending, error, setError, run } = useCommandAction(runId);
  const [reviewing, setReviewing] = useState(false);
  const inFlight = useRef(false);
  const retry = pending?.name === "close_packaging_run" && !busy;
  // The beer in the packages counted so far, not the planned ones.
  const draw = plannedDrawBbl(outputs.map(row => ({ qty: plannedPackageQty(quantities[row.sku_id]), bblPerUnit: row.bbl_per_unit ?? undefined })));
  const fields = { ...typed, packagedOn: typed.packagedOn ?? today, bblDrawn: typedDraw ?? (draw === undefined ? "" : String(suggestedDrawBbl(draw))) };
  const rowsFrom = (sources: PackagingClosePlan["sources"]) => followSuggestions(changed.rows, changed.edited, suggestedPackagingActuals({ planned: countedRequirements(plan.planned, quantities), sources }));
  const actuals = rowsFrom(plan.sources);
  /** Save rows changed by hand. Their materials stop following the counts. */
  function changeActuals(rows: PackagingActualDraft[], ...materialIds: (string | undefined)[]) {
    change({ changed: { rows, edited: [...changed.edited, ...materialIds.filter(id => id !== undefined)] } });
  }
  const materialOf = (key: string) => actuals.find(row => row.key === key)?.materialId;
  const model = { ...fields, packagedBbl: draw, outputs: outputs.map(row => ({ id: row.sku_id, name: row.sku_name ?? row.sku_id, qty: quantities[row.sku_id] ?? "", planned: row.qty_planned, recorded: row.qty_actual, whole: row.whole })), plan, actuals, locations, bins };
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
      setPlan(current);
      keep(choices, current.revision);
      if (plannedAmounts(current) !== plannedAmounts(plan)) setError(PLAN_CHANGED);
      // New stock can suggest other lots for the rows already on the form.
      else if (JSON.stringify(rowsFrom(current.sources)) !== JSON.stringify(actuals)) setError(STOCK_CHANGED);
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
      // Show the re-read plan only with a message to check it: new stock can suggest other lots than the rows reviewed.
      const askAgain = (message: string) => { setPlan(current); setError(message); };
      if (saved.outputs.length !== outputs.length || saved.outputs.some(row => !outputs.some(shown => shown.sku_id === row.sku_id))) {
        router.refresh();
        askAgain("The packages on this run changed. Check the counts and material actuals, then close again.");
        return;
      }
      if (current.revision !== plan.revision) {
        askAgain(PLAN_CHANGED);
        return;
      }
      if (packagingCloseReason({ ...model, plan: current })) {
        askAgain(STOCK_CHANGED);
        return;
      }
      await run("close_packaging_run", {
        runId, ...fields, bblDrawn: Number(fields.bblDrawn), bestBy: fields.bestBy || undefined,
        outputs: outputs.map(row => ({ skuId: row.sku_id, qtyActual: Number(quantities[row.sku_id]) })),
        planRevision: current.revision, actuals: packagingActualPayload(zeroRowsAt(actuals, fields.locationId, fields.binId)),
      }, clearDraft);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not review material plan");
    } finally {
      inFlight.current = false;
      setReviewing(false);
    }
  }
  return <PackagingCloseFields model={model}
    disabled={busy || blocked || reviewing} retry={retry}
    onField={(field, value) => field === "bblDrawn" ? change({ typedDraw: value }) : change({ typed: { ...typed, [field]: value, ...(field === "locationId" ? { binId: onlyBinIn(bins, value) } : {}) } })}
    addable={packages.filter(sku => !outputs.some(row => row.sku_id === sku.id)).map(sku => ({ value: sku.id, label: sku.name }))}
    onAddPackage={addPackage}
    onOutput={(id, value) => change({ quantities: { ...quantities, [id]: value } })}
    onActual={(key, patch) => changeActuals(patchActual(actuals, key, patch), materialOf(key), patch.materialId)}
    onAdd={materialId => changeActuals([...actuals, emptyPackagingActual(materialId)], materialId)}
    onRemove={key => changeActuals(removeActual(actuals, key), materialOf(key))}
    onSubmit={() => {
      if (busy || reviewing) return;
      if (retry) { void run(pending.name, pending.input, clearDraft, { requestId: pending.requestId }); return; }
      if (blocked || packagingCloseReason(model)) return;
      void reviewAndClose();
    }}
    messages={<>
      {notice && !busy && !blocked && !reviewing ? <DraftNotice onStartOver={notice === RESTORED || notice === MATERIALS_CHANGED ? startOver : undefined}>{notice}</DraftNotice> : null}
      <CommandFormMessage error={error} />
    </>} />;
}
