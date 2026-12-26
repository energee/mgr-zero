// lib/mgr/late-packaging-form.ts — the late packaging form's rules without React:
// what is still missing, what to send for review, and when material edits survive.
import type { LatePackagingPlan, LatePackagingSource } from "./late-packaging";
import { hasAtMostTwoDecimals } from "./quantity-input";
import { packageQtyError, plannedDrawBbl, type ScheduleRunData } from "./schedule-packaging-run-view";
import { submitReason } from "./submit-reason";

export type LatePackagingDraft = { brandId: string; packagedOn: string; qty: Record<string, string> };

/** An unposted residual needs review, but only an existing loss root can be acknowledged as reclassified loss. */
export function latePackagingConfirmationReason(source: Pick<LatePackagingSource, "lossId">, reason: string, reviewed: boolean, confirmLoss: boolean): string | null {
  if (!reason.trim()) return "Enter a reason for this packaging record.";
  if (!reviewed) return "Confirm the updated loss and yield preview.";
  if (source.lossId && !confirmLoss) return "Explicitly confirm the previously recorded loss being reclassified.";
  return null;
}

/** Validate the package counts before asking the server for its authoritative loss, yield and material preview.
 *  A brand set on the batch after the form opened replaces the form's own pick. */
export function latePackagingDraft(source: LatePackagingSource, draft: LatePackagingDraft, skus: ScheduleRunData["skus"]) {
  const brandId = source.brandId ?? draft.brandId;
  const selected = skus.filter(sku => sku.brand_id === brandId);
  const invalid = selected.some(sku => packageQtyError(draft.qty[sku.id] ?? "", sku.formats?.package_type === "keg"));
  const outputs = selected.filter(sku => Number(draft.qty[sku.id]) > 0).map(sku => ({ skuId: sku.id, qtyActual: Number(draft.qty[sku.id]) }));
  const addedBbl = plannedDrawBbl(outputs.map(output => ({
    qty: output.qtyActual,
    bblPerUnit: selected.find(sku => sku.id === output.skuId)?.format_volume?.bbl_per_unit ?? undefined,
  })));
  const reason = submitReason([
    ...(brandId ? [] : ["a brand"]),
    ...(outputs.length ? [] : ["at least one positive package count"]),
    ...(invalid ? ["valid package counts (whole numbers for kegs)"] : []),
    ...(outputs.some(output => !hasAtMostTwoDecimals(output.qtyActual)) ? ["package counts with at most two decimal places"] : []),
    ...(addedBbl === undefined || !Number.isFinite(addedBbl) ? ["a known volume for every package"] : []),
    ...(source.kind !== "pending" && addedBbl !== undefined && addedBbl > source.availableBbl + 1e-8 ? ["package counts within the available source volume"] : []),
    ...(draft.packagedOn ? [] : ["a packaged-on date"]),
    ...(source.kind === "pending" && draft.packagedOn !== source.endedOn ? ["packaging dated on the day the vessel was emptied"] : []),
    ...(source.kind !== "pending" && (draft.packagedOn < source.startedOn || draft.packagedOn > source.endedOn) ? ["a packaging date within the original stay"] : []),
  ]);
  return {
    input: { occupancyId: source.occupancyId, lossId: source.lossId ?? undefined, brandId, outputs, packagedOn: draft.packagedOn },
    addedBbl, reason,
  };
}

export type LatePackagingInput = ReturnType<typeof latePackagingDraft>["input"];

/** Material edits belong to the brand, counts and material plan last reviewed. A new date alone keeps them. */
export function keepsMaterialEdits(
  previous: { input: LatePackagingInput; plan: Pick<LatePackagingPlan, "revision"> } | null, input: LatePackagingInput, revision: string,
): boolean {
  return previous !== null && previous.plan.revision === revision && previous.input.brandId === input.brandId
    && JSON.stringify(previous.input.outputs) === JSON.stringify(input.outputs);
}
