// Schedule and edit packaging plans from brands, packaging tanks, SKUs,
// unfinished packaging runs and the form's draft.
import { nameWithAlias } from "./labels";
import { batNo, runNo, NO_BRAND } from "@/lib/mgr/doc-no";
import { formatVolume } from "@/lib/volume";
import { isPastDay } from "@/lib/date-format";
import { submitReason } from "./submit-reason";
import { hasAtMostTwoDecimals, isNumber, numberNotationError } from "./quantity-input";
import { packagedBbl } from "./packaging-runs-view";

type Option = { value: string; label: string };

export type SchedulePackagingRunViewModel = {
  plannedOn: string;
  brandId: string;
  brandOptions: Option[];
  /** "" = no source tank yet; the first option says so. */
  occupancyId: string;
  sourceOptions: Option[];
  /** The chosen tank and what is in it; both "" with no source. */
  source: string;
  sourceDetail: string;
  alreadyPlanned?: string[];
  /** One row per package of the chosen brand. `listed` is absent where the
   *  wholesale-list flag cannot be saved (schedule_packaging_run takes none). */
  outputs: { key: string; title: string; detail: string; qty: string; whole?: boolean; listed?: boolean }[];
  /** Absent without an available source or when this or another run's volume is unknown. */
  leftLabel?: string;
  leftInSource?: string;
  /** Current material requirement projection for the draft outputs. */
  materials?: [material: string, planned: string, onHand: string | number, short: string | number][];
  materialsMessage?: string;
  warning?: string;
  sourceWarning?: string;
  sourceUnavailable?: string;
  dateWarning?: string;
};

export type ScheduleRunData = {
  brands: { id: string; name: string; alias?: string | null }[];
  occupancies: { occupancy_id: string; vessel_name: string | null; brand_id?: string | null; brand_name: string | null; batch_no: number | null; bbl: number }[];
  skus: { id: string; name: string; brand_id: string; formats?: { package_type: string | null } | null; format_volume: { bbl_per_unit: number | null } | null }[];
  runs?: { id: string; run_no: number; occupancy_id: string | null; closed_at: string | null; cancelled_at: string | null; planned?: { bbl: number | null }[] }[];
};

export type ScheduleRunDraft = { brandId: string; occupancyId: string; plannedOn: string; qty: Record<string, string> };

const bblPerUnit = (sku: ScheduleRunData["skus"][number]) =>
  sku.format_volume?.bbl_per_unit == null ? undefined : Number(sku.format_volume.bbl_per_unit);

/** A typed package count, planned (Schedule) or actual (Close), or 0 when the field is blank, not a number, or finer than the column stores. */
export const plannedPackageQty = (value: string | undefined) => {
  const qty = Number(value);
  return value && isNumber(value) && qty > 0 && hasAtMostTwoDecimals(qty) ? qty : 0;
};

/** A package count's error, planned (Schedule) or actual (Close, #1477): plain
 *  notation, zero or more, whole kegs, and within qty_planned / qty_actual's
 *  numeric(12,2). Blank is no error here; each form says whether a blank is
 *  allowed. */
export function packageQtyError(value: string, whole = false): string | undefined {
  if (!value.trim()) return undefined;
  const notation = numberNotationError(value);
  if (notation) return notation;
  if (!isNumber(value) || Number(value) < 0) return "Enter a quantity of zero or more.";
  if (Number(value) > 9_999_999_999.99) return "Enter a quantity no greater than 9,999,999,999.99.";
  if (whole && !Number.isInteger(Number(value))) return "Enter a whole number of kegs.";
  if (!hasAtMostTwoDecimals(Number(value))) return "Enter at most two decimal places.";
}

export function scheduleRunReason(model: Pick<SchedulePackagingRunViewModel, "brandId" | "plannedOn" | "outputs">): string | null {
  const missing: string[] = [];
  if (!model.brandId) missing.push("a brand");
  if (!model.plannedOn) missing.push("a planned date");
  const invalid = model.outputs.some(output => packageQtyError(output.qty, output.whole));
  if (!invalid && !model.outputs.some((output) => plannedPackageQty(output.qty) > 0)) missing.push("a positive planned output quantity");
  if (invalid) missing.push("valid planned quantities (whole numbers for kegs, at most two decimal places for the rest)");
  return submitReason(missing);
}

type PlannedPackage = { qty: number; bblPerUnit: number | undefined };

/** Barrels one package count draws: 0 for none, undefined when its volume is unknown. */
const packageBbl = ({ qty, bblPerUnit }: PlannedPackage) => qty === 0 ? 0 : bblPerUnit === undefined ? undefined : qty * bblPerUnit;

/** The barrels a run's typed package counts draw, or undefined when a counted package's volume is unknown.
 *  Schedule run passes planned counts to show what is left in the tank. Close packaging run passes the actual
 *  counts, so Barrels drawn follows them (#1508). */
export function plannedDrawBbl(rows: PlannedPackage[]): number | undefined {
  const bbl = rows.map(packageBbl);
  return bbl.every((value) => value !== undefined) ? bbl.reduce<number>((sum, value) => sum + value!, 0) : undefined;
}

/** Keep the brand and source compatible while allowing a tank without a brand. */
export function scheduleRunSelection(data: ScheduleRunData, draft: ScheduleRunDraft, field: "brandId" | "occupancyId", value: string): ScheduleRunDraft {
  if (field === "occupancyId") {
    const source = data.occupancies.find(row => row.occupancy_id === value);
    return { ...draft, occupancyId: value, brandId: source?.brand_id ?? draft.brandId };
  }
  const source = data.occupancies.find(row => row.occupancy_id === draft.occupancyId);
  return { ...draft, brandId: value, occupancyId: source?.brand_id && source.brand_id !== value ? "" : draft.occupancyId };
}

export function toSchedulePackagingRunView(data: ScheduleRunData, draft: ScheduleRunDraft, today?: string, editingRunId?: string): SchedulePackagingRunViewModel {
  const skus = data.skus.filter((sku) => sku.brand_id === draft.brandId);
  const occupancy = data.occupancies.find(o => o.occupancy_id === draft.occupancyId && (!draft.brandId || !o.brand_id || o.brand_id === draft.brandId));
  const unavailable = Boolean(editingRunId && draft.occupancyId && !occupancy);
  const tank = (o: ScheduleRunData["occupancies"][number]) => `${o.vessel_name ?? "—"} · ${o.brand_name ?? NO_BRAND}`;
  const unavailableLabel = unavailable ? "Keep planned source (unavailable)" : "";
  const rows = skus.map((sku) => ({ qty: plannedPackageQty(draft.qty[sku.id]), bblPerUnit: bblPerUnit(sku) }));
  const planned = rows.map(packageBbl);
  const drawn = plannedDrawBbl(rows);
  const otherRuns = occupancy ? (data.runs ?? []).filter(run => run.occupancy_id === occupancy.occupancy_id && !run.closed_at && !run.cancelled_at && run.id !== editingRunId) : [];
  const loads = otherRuns.map(run => run.planned ? packagedBbl(run.planned) : undefined);
  const reserved = loads.every(bbl => bbl !== undefined) ? loads.reduce<number>((sum, bbl) => sum + bbl!, 0) : undefined;
  const left = occupancy && drawn !== undefined && reserved !== undefined ? occupancy.bbl - reserved - drawn : undefined;
  const shortageWarning = reserved && reserved > 0
    ? "The runs planned from this tank need more beer than it holds. You can still save it."
    : "This plan needs more beer than the tank holds. You can still save it.";
  return {
    plannedOn: draft.plannedOn,
    brandId: draft.brandId,
    brandOptions: data.brands.map((brand) => ({ value: brand.id, label: nameWithAlias(brand) })),
    occupancyId: draft.occupancyId,
    sourceOptions: [{ value: "", label: "No source yet" }, ...data.occupancies.filter(o => !draft.brandId || !o.brand_id || o.brand_id === draft.brandId).map((o) => ({ value: o.occupancy_id, label: `${tank(o)} · ${formatVolume(o.bbl)}` })), ...(unavailable ? [{ value: draft.occupancyId, label: unavailableLabel }] : [])],
    source: occupancy ? tank(occupancy) : unavailableLabel,
    sourceUnavailable: unavailable ? "The planned tank is no longer available for this brand. You can change packages without changing the source, or choose another tank." : undefined,
    sourceDetail: occupancy ? `${batNo(occupancy.batch_no)} · ${formatVolume(occupancy.bbl)}` : "",
    alreadyPlanned: otherRuns.map((run, i) => loads[i] === undefined ? `${runNo(run.run_no)} · volume unknown` : `${formatVolume(loads[i]!, 3)} (${runNo(run.run_no)})`),
    outputs: skus.map((sku, i) => ({ key: sku.id, title: sku.name, detail: planned[i] ? formatVolume(planned[i], 3) : "", qty: draft.qty[sku.id] ?? "", ...(sku.formats?.package_type === "keg" ? { whole: true } : {}) })),
    ...(left !== undefined
      ? { leftLabel: `Left in ${occupancy?.vessel_name ?? "the tank"}`, leftInSource: formatVolume(left, 3) }
      : {}),
    // Compared as shown, to three decimals: a format's rounded volume is not a shortage.
    sourceWarning: left !== undefined && Number(left.toFixed(3)) < 0 ? shortageWarning : undefined,
    dateWarning: isPastDay(draft.plannedOn, today)
      ? "This date is in the past. Saving a plan does not record packaging."
      : undefined,
  };
}
