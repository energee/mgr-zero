// Run closed: small-heel batch completion and separate empty-tank release prompts.
import type { PackagingActualDraft, PackagingMaterialRecord } from "./packaging-actuals";
import type { PackagingCloseFieldsModel } from "./close-packaging-run-view";
import { batchLabel } from "./doc-no";
import { bblExact } from "@/lib/volume";

/** A batch left with at most this much across its open tanks after a run holds a small
 *  heel: no more than one half-barrel keg holds, too little to plan another packaging run
 *  for. An owner choice; change it here. Completing stays a person's decision, because it
 *  writes the heel off as loss (brewing-domain.md, batch completion). */
export const HEEL_BBL = 0.5;

/** A list_occupancies row: also the page's source-tank choices, whose fields it includes. */
export type HeelOccupancy = { occupancy_id: string; vessel_name: string | null; batch_id: string; batch_no: number | null; brand_name: string | null; bbl: number };

/** The closed run's prompt to complete its batch, or null. Complete batch writes off the beer
 *  in every open tank of the batch, so the prompt weighs them all (get_packaging_tanks.occupancies, open
 *  occupancies only) against HEEL_BBL. It stays quiet while an unfinished run
 *  (get_packaging_tanks.planned) draws on the batch, since complete_batch refuses then. An ended
 *  occupancy means the batch was completed or the beer moved on: no prompt. */
export function heelPrompt(occupancyId: string | null, occupancies: HeelOccupancy[], unfinishedRuns: { occupancy_id: string | null }[]) {
  const batchId = occupancies.find(o => o.occupancy_id === occupancyId)?.batch_id;
  const tanks = occupancies.filter(o => o.batch_id === batchId);
  const left = tanks.reduce((sum, o) => sum + o.bbl, 0);
  if (!batchId || left > HEEL_BBL) return null;
  if (unfinishedRuns.some(run => tanks.some(o => o.occupancy_id === run.occupancy_id))) return null;
  const { batch_no, brand_name } = tanks[0];
  const label = batchLabel(batch_no, brand_name);
  const withBeer = tanks.filter(o => o.bbl > 0);
  const holding = withBeer.length ? withBeer : tanks;
  const names = holding.map(o => o.vessel_name ?? "a tank").join(" and ");
  return {
    batch: { id: batchId, label },
    text: `${names} still ${holding.length > 1 ? "hold" : "holds"} ${bblExact(left, 3)} of ${label}. If that is only the heel, complete the batch to free the ${tanks.length > 1 ? "tanks" : "tank"}. Completing writes what is left off as loss.`,
  };
}

/** Free only this empty stay; completing its batch would also remove beer elsewhere. */
export function emptyTankPrompt(occupancyId: string | null, occupancies: HeelOccupancy[], unfinishedRuns: { occupancy_id: string | null }[]) {
  const source = occupancies.find(o => o.occupancy_id === occupancyId);
  if (!source || source.bbl !== 0) return null;
  if (!occupancies.some(o => o.batch_id === source.batch_id && o.bbl > 0)) return null;
  if (unfinishedRuns.some(run => run.occupancy_id === occupancyId)) return null;
  return source;
}

export type PackagingCountCorrectionRecord = {
  id: string; created_at: string; reason: string;
  previous_bbl_drawn: number; replacement_bbl_drawn: number;
  previous_outputs: { sku_id: string; qty_actual: number }[];
  replacement_outputs: { sku_id: string; qty_actual: number }[];
};

export type RunClosedViewModel = {
  backHref?: string;
  backTo?: string;
  /** "RUN-0031 · Hazy IPA". */
  title: string;
  /** The badge beside the title. */
  state: string;
  /** The tank it drew from, or "No source yet". */
  source: string;
  plannedOn: string;
  /** packaging_runs.closed_at, an instant printed as its day in timeZone. */
  closedAt: string;
  bblDrawn?: number | null;
  /** Tank-release or batch-completion guidance above the run's facts and actions. */
  heel?: string;
  lot?: { id: string; code: string; packaged_on: string; best_by: string | null } | null;
  outputs?: { sku_id: string; sku_name: string | null; qty_actual: number | null; bbl: number | null }[];
  records?: PackagingMaterialRecord[];
  countHistory?: PackagingCountCorrectionRecord[];
  /** breweries.timezone: a record's created_at is printed as the day it falls on there. */
  timeZone: string;
  correction?: Pick<PackagingCloseFieldsModel, "plan" | "locations" | "bins"> & { rows: PackagingActualDraft[]; reason: string };
};
