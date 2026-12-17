// lib/mgr/close-packaging-run-view.ts — view-model for Close packaging run.
import { isNumber, isPositive } from "./quantity-input";
import { labelActual, labelCansPackaged, packagingActualsReady, type PackagingActualDraft, type PackagingClosePlan, type PackagingLabelDecision } from "./packaging-actuals";
import { submitReason } from "./submit-reason";
import { packageQtyError } from "./schedule-packaging-run-view";
export type ClosePackagingRunViewModel = {
  backHref?: string;
  backTo?: string;
  title: string;
  brand?: string;
  plannedOn?: string;
  /** A cancelled plan shows only its planned facts and the cancelled notice. */
  cancelled?: boolean;
  plannedOutputs?: [string, string | number, string | number][];
  source?: string;
};

export type PackagingCloseFieldsModel = {
  /** whole: a keg output, counted in whole kegs (#1477). */
  bblDrawn: string; outputs: { id: string; name: string; qty: string; planned: number; recorded: number | null; whole?: boolean }[];
  lotCode: string; packagedOn: string; bestBy: string; locationId: string; binId: string;
  locations: { id: string; name: string }[]; bins: { id: string; location_id: string; name: string }[];
  plan: PackagingClosePlan; actuals: PackagingActualDraft[];
  label?: PackagingLabelDecision; canReceiveLabels?: boolean;
};

type FinishedGoodsBin = PackagingCloseFieldsModel["bins"][number];

/** A location's only bin, or "" when it has none or several, so a chosen location fills its bin only when there is no choice (#1508). */
export function onlyBinIn(bins: FinishedGoodsBin[], locationId: string): string {
  const here = bins.filter(bin => bin.location_id === locationId);
  return here.length === 1 ? here[0].id : "";
}

/** Where Close packaging run's finished goods start: the only location and its only bin; "" where there is a choice (#1508). */
export function finishedGoodsStart(locations: { id: string }[], bins: FinishedGoodsBin[]): { locationId: string; binId: string } {
  const locationId = locations.length === 1 ? locations[0].id : "";
  return { locationId, binId: onlyBinIn(bins, locationId) };
}

/** Why Close packaging run is withheld, or null when the whole form may submit. Barrels drawn and every actual output must
 *  be typed, not blank (#433; an explicit 0 output is allowed), with the lot, date and finished goods bin, and confirmed
 *  material actuals for every planned material. */
export function packagingCloseReason(model: PackagingCloseFieldsModel): string | null {
  const label = model.plan.label;
  const cans = label ? labelCansPackaged(label.bom, model.outputs) : 0;
  const left = label ? labelActual({ qty: label.onHand }, cans, "keep").unused : 0;
  return submitReason([
    ...(isNumber(model.bblDrawn) && isPositive(model.bblDrawn) ? [] : ["barrels drawn above zero"]),
    ...(model.outputs.every(row => row.qty.trim()) ? [] : ["an actual count for every output"]),
    ...(model.outputs.some(row => packageQtyError(row.qty, row.whole)) ? ["valid actual counts (whole numbers for kegs)"] : []),
    ...(model.lotCode.trim() ? [] : ["a lot code"]),
    ...(model.packagedOn ? [] : ["a packaged-on date"]),
    ...(model.locationId ? [] : ["a finished goods location"]),
    ...(model.binId ? [] : ["a finished goods bin"]),
    ...(packagingActualsReady(model.actuals, model.plan.materials, model.plan.planned.map(row => row.materialId), model.plan.sources) ? [] : ["complete material actuals within source stock for every planned material"]),
    ...(label && label.onHand > 0 && !model.label?.choice ? [`a Keep or Discard choice for ${label.name} labels`] : []),
    ...(label?.openLabelPo && cans > label.onHand && !model.label?.defer ? [`receive ${label.openLabelPo.number}, or close without recording ${label.name} labels`] : []),
    ...(label && model.label?.choice === "discard" && left > 0 && (label.otherRunQty === null || label.otherRunQty > 0) && !model.label.confirmDiscard ? [`confirmation to discard ${label.name} labels that other open runs may need`] : []),
  ]);
}
