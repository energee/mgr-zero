"use client";
import { useState, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { plannedBarrelsError } from "@/lib/mgr/schedule-batch-view";
import { submitReason } from "@/lib/mgr/submit-reason";
import { NO_BRAND } from "@/lib/mgr/doc-no";
import { ConfirmDeleteControl } from "./confirm-delete";
import { onlyOccupancy } from "@/lib/mgr/cellar-transfer-view";

/** The one notice a cancelled batch or packaging plan shows in place of its actions. `startedOn` is the day a run
 *  cancelled after its start was started. */
export function PlanCancelled({ startedOn }: { startedOn?: string }) {
  return E.info(startedOn ? `Started ${startedOn}, then cancelled with nothing packaged.`
    : "Cancelled. It no longer creates demand.");
}

/** Cancels a run that was started by mistake. It sits below the close form, small, and is never the page's main action. */
export function CancelStartedRun({ busy = false, error, onCancel }: { busy?: boolean; error?: string | null; onCancel?: () => Promise<boolean> }) {
  return <div className="flex md:justify-end">
    <ConfirmDeleteControl title="Cancel run" name="Cancel this run?"
      warning="No stock or beer moves. The run stays in history with its start time."
      busy={busy} error={error} onDelete={onCancel} dismissLabel="Keep run" busyLabel="Cancelling…" size="sm" />
  </div>;
}

/** Date changes and cancellation share the same controls for batch and packaging plans. A batch passes `plannedBbl`,
 *  which adds a Planned barrels field; onReschedule then gets the new barrels, or undefined when they did not change. */
export function PlanActions({ plannedOn, plannedBbl, busy = false, error, onReschedule, onCancel, edit }: {
  plannedOn: string; plannedBbl?: number; busy?: boolean; error?: string | null; edit?: ReactNode;
  onReschedule?: (date: string, plannedBbl?: number) => void; onCancel?: () => Promise<boolean>;
}) {
  const [date, setDate] = useState(plannedOn), [bbl, setBbl] = useState(String(plannedBbl ?? ""));
  const isBatch = plannedBbl !== undefined;
  const bblError = isBatch ? plannedBarrelsError(bbl) : undefined;
  const newBbl = isBatch && Number(bbl) !== plannedBbl ? Number(bbl) : undefined;
  const unchanged = date === plannedOn && newBbl === undefined;
  const needs = [
    ...(!date ? ["a planned date"] : []),
    ...(bblError ? ["planned barrels above zero"] : []),
    ...(date && !bblError && unchanged ? [isBatch ? "a different planned date or barrels" : "a different planned date"] : []),
  ];
  return <section className="flex flex-col gap-3" aria-label="Change plan">
    {E.ttl("Change plan")}
    {edit}
    {E.edit("Planned date", date, "date", undefined, { onChange: setDate, disabled: busy, required: true })}
    {isBatch && E.edit("Planned barrels", bbl, "number", undefined, { onChange: setBbl, disabled: busy, required: true, min: "0", step: "any", error: bblError })}
    <CommandFormMessage error={error} />
    {/* Cancel plan stays small beside Reschedule: a destructive verb is never the page's biggest control (#995). */}
    <div className="flex flex-wrap items-center gap-2 md:justify-end">
      {E.submit(isBatch ? "Save plan" : "Reschedule", { type: "button", size: "sm", disabled: busy, onClick: () => onReschedule?.(date, newBbl), reason: submitReason(needs) })}
      <ConfirmDeleteControl title="Cancel plan" name="Cancel this plan?"
        warning="No stock or beer moves. The plan stays in history."
        busy={busy} error={error} onDelete={onCancel} dismissLabel="Keep plan" busyLabel="Cancelling…" size="sm" />
    </div>
  </section>;
}

/** A batch's brand, which saves when picked (set_batch_brand). Once the batch is packaged or completed the caller
 *  offers it only while the brand is empty, with the packaged brand as the one option (batchBrandOptions). */
export function BatchBrandPick({ brandId, options, busy = false, error, onChange }: {
  brandId: string; options: { value: string; label: string }[]; busy?: boolean; error?: string | null;
  onChange?: (brandId: string) => void;
}) {
  return <div className="flex flex-col gap-1 md:max-w-sm">
    {E.pick("Brand", brandId, options, { onChange, disabled: busy, placeholder: "No brand yet" })}
    <CommandFormMessage error={error} />
  </div>;
}

/** The recipe of a planned batch, or of one that started from a transfer, which saves when picked (set_batch_recipe,
 *  with the picked recipe's latest version). The caller offers it only where set_batch_recipe would accept it (batchRecipeOptions). */
export function BatchRecipePick({ recipeId, options, busy = false, error, onChange }: {
  recipeId: string; options: { value: string; label: string }[]; busy?: boolean; error?: string | null;
  onChange?: (recipeId: string) => void;
}) {
  return <div className="flex flex-col gap-1 md:max-w-sm">
    {E.pick("Recipe", recipeId, options, { onChange, disabled: busy, placeholder: "No recipe yet" })}
    <CommandFormMessage error={error} />
  </div>;
}

export type PackagingSourceOccupancy = { occupancy_id: string; vessel_name: string | null; brand_name: string | null; bbl: number };

/** The unsourced run's one step: choose the source tank (the only
 *  open one is already chosen) and Start run, which picks the tank and starts the run together (#1508). */
export function PackagingSourcePicker({ occupancies, busy = false, error, onPick }: {
  occupancies: PackagingSourceOccupancy[]; busy?: boolean; error?: string | null;
  onPick?: (occupancyId: string) => void;
}) {
  const [occupancyId, setOccupancyId] = useState(onlyOccupancy(occupancies));
  return <div className="flex flex-col gap-3">
    {E.pick("Source tank", occupancyId, occupancies.map(occupancy => ({ value: occupancy.occupancy_id, label: `${occupancy.vessel_name ?? "—"} · ${occupancy.brand_name ?? NO_BRAND} · ${Number(occupancy.bbl)} bbl` })), { onChange: setOccupancyId, disabled: busy, required: true, placeholder: "Choose tank" })}
    <CommandFormMessage error={error} />
    {E.pin(E.submit("Start run", { type: "button", disabled: busy, onClick: () => onPick?.(occupancyId), reason: submitReason(occupancyId ? [] : ["a source tank"]) }))}
  </div>;
}
