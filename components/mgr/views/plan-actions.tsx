"use client";
import { useState } from "react";
import { E } from "@/components/mgr/e";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { submitReason } from "@/lib/mgr/submit-reason";
import { NO_BRAND } from "@/lib/mgr/doc-no";
import { ConfirmDeleteControl } from "./confirm-delete";
import { onlyOccupancy } from "@/lib/mgr/cellar-transfer-view";

/** The one notice a cancelled batch or packaging plan shows in place of its actions. `startedOn` is the day a run
 *  cancelled after its start was started. */
export function PlanCancelled({ startedOn }: { startedOn?: string }) {
  return E.info(startedOn ? `Started ${startedOn}, then cancelled with nothing packaged. This run remains in history and no longer creates demand.`
    : "Cancelled. This plan remains in history and no longer creates demand.");
}

/** Cancels a run that was started by mistake. It sits below the close form, small, and is never the page's main action. */
export function CancelStartedRun({ busy = false, error, onCancel }: { busy?: boolean; error?: string | null; onCancel?: () => Promise<boolean> }) {
  return <div className="flex md:justify-end">
    <ConfirmDeleteControl title="Cancel run" name="Cancel this run? The record stays in history with its start time."
      warning="For a run started by mistake. No stock or beer is moved. A run with recorded physical work cannot be cancelled."
      busy={busy} error={error} onDelete={onCancel} dismissLabel="Keep run" busyLabel="Cancelling…" size="sm" />
  </div>;
}

/** Date changes and cancellation share the same controls for batch and packaging plans. */
export function PlanActions({ plannedOn, busy = false, error, onReschedule, onCancel }: {
  plannedOn: string; busy?: boolean; error?: string | null;
  onReschedule?: (date: string) => void; onCancel?: () => Promise<boolean>;
}) {
  const [date, setDate] = useState(plannedOn);
  return <section className="flex flex-col gap-3" aria-label="Change plan">
    {E.ttl("Change plan")}
    {E.edit("Planned date", date, "date", undefined, { onChange: setDate, disabled: busy, required: true })}
    <CommandFormMessage error={error} />
    {/* Cancel plan stays small beside Reschedule: a destructive verb is never the page's biggest control (#995). */}
    <div className="flex flex-wrap items-center gap-2 md:justify-end">
      {E.submit("Reschedule", { type: "button", size: "sm", disabled: busy, onClick: () => onReschedule?.(date),
        reason: submitReason(date && date !== plannedOn ? [] : ["a different planned date"]) })}
      <ConfirmDeleteControl title="Cancel plan" name="Cancel this plan? The record stays in history."
        warning="No stock or beer is moved. Plans with recorded physical work cannot be cancelled."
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

/** The recipe of a batch that started from a transfer, which saves when picked (set_batch_recipe, with the picked
 *  recipe's latest version). The caller offers it only where set_batch_recipe would accept it (batchRecipeOptions). */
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
