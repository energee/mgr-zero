// lib/mgr/close-packaging-run-view.ts — view-model for Close packaging run.
import { bblExact } from "@/lib/volume";
import { isNumber, isPositive } from "./quantity-input";
import { packagingActualsReady, zeroRowsAt, type PackagingActualDraft, type PackagingClosePlan } from "./packaging-actuals";
import { submitReason } from "./submit-reason";
import { packageQtyError } from "./schedule-packaging-run-view";
export type ClosePackagingRunViewModel = {
  backHref?: string;
  backTo?: string;
  /** "RUN-0031 · Hazy IPA". */
  title: string;
  /** The badge beside the title: Scheduled, Started or Cancelled. */
  state: string;
  plannedOn?: string;
  /** A cancelled plan shows only its planned facts and the cancelled notice. */
  cancelled?: boolean;
  /** The day the run was started, which a cancelled run's notice keeps. */
  startedOn?: string;
  plannedOutputs?: [string, string | number, string | number][];
  source?: string;
};

export type PackagingCloseFieldsModel = {
  packagedBbl?: number;
  /** whole: a keg output, counted in whole kegs (#1477). */
  bblDrawn: string; outputs: { id: string; name: string; qty: string; planned: number; recorded: number | null; whole?: boolean }[];
  lotCode: string; packagedOn: string; bestBy: string; locationId: string; binId: string;
  locations: { id: string; name: string }[]; bins: { id: string; location_id: string; name: string }[];
  plan: PackagingClosePlan; actuals: PackagingActualDraft[];
};

/** Use the same three-decimal suggestion in the input and the balance, including half-thousandths. */
export const suggestedDrawBbl = (packaged: number) => Number(packaged.toFixed(3));

export function packagingBalance(packaged: number | undefined, drawn: string | number | null | undefined) {
  if (packaged === undefined) return "Packaged volume unavailable";
  const volume = suggestedDrawBbl(packaged);
  const label = `Packaged ${bblExact(volume, 3)}`;
  if (drawn == null || (typeof drawn === "string" && !isNumber(drawn)) || Number(drawn) < 0) return label;
  const gap = Math.round(Number(drawn) * 1000) / 1000 - volume;
  return gap < 0
    ? `${label} · ${bblExact(-gap, 3)} packaged above the draw`
    : `${label} · ${bblExact(gap, 3)} drawn but not packaged on this run`;
}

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

/** What the output counts still need: one typed for every output, each valid for its package. */
const countNeeds = (outputs: PackagingCloseFieldsModel["outputs"]) => [
  ...(outputs.every(row => row.qty.trim()) ? [] : ["an actual count for every output"]),
  ...(outputs.some(row => packageQtyError(row.qty, row.whole)) ? ["valid actual counts (whole numbers for kegs, at most two decimal places for the rest)"] : []),
];

/** What the finished goods destination still needs. */
const binNeeds = (model: { locationId: string; binId: string }) => [
  ...(model.locationId ? [] : ["a finished goods location"]),
  ...(model.binId ? [] : ["a finished goods bin"]),
];

/** Correct counts on a closed run. `choosesBin` is true only for a run that never made stock; any other keeps its bin. */
export type PackagingCountCorrectionModel = Pick<PackagingCloseFieldsModel, "bblDrawn" | "outputs" | "locationId" | "binId" | "locations" | "bins"> & {
  reason: string; choosesBin: boolean;
};

/** Why Correct counts is withheld, or null when it may submit. A run with nothing filled may draw 0. */
export function countCorrectionReason(model: PackagingCountCorrectionModel): string | null {
  return submitReason([
    ...(model.reason.trim() ? [] : ["a correction reason"]),
    ...countNeeds(model.outputs),
    ...(isNumber(model.bblDrawn) && Number(model.bblDrawn) >= 0 ? [] : ["barrels drawn of zero or more"]),
    ...(model.choosesBin ? binNeeds(model) : []),
  ]);
}

/** Why Close packaging run is withheld, or null when the whole form may submit. Barrels drawn and every actual output must
 *  be typed, not blank (#433; an explicit 0 output is allowed), with the lot, date and finished goods bin, and confirmed
 *  material actuals for every planned material. */
export function packagingCloseReason(model: PackagingCloseFieldsModel): string | null {
  return submitReason([
    ...(isNumber(model.bblDrawn) && isPositive(model.bblDrawn) ? [] : ["barrels drawn above zero"]),
    ...countNeeds(model.outputs),
    ...(model.lotCode.trim() ? [] : ["a lot code"]),
    ...(model.packagedOn ? [] : ["a packaged-on date"]),
    ...binNeeds(model),
    ...(packagingActualsReady(zeroRowsAt(model.actuals, model.locationId, model.binId), model.plan.materials, model.plan.planned.map(row => row.materialId), model.plan.sources) ? [] : ["complete material actuals within source stock for every planned material"]),
  ]);
}
