import { fromTicks, isNumber, MATERIAL_QTY_MAX, toTicks } from "./quantity-input";
import { materialSourceKey, restoreSources } from "./material-source";
import { submitReason } from "./submit-reason";
import { plannedPackageQty } from "./schedule-packaging-run-view";

export type PackagingMaterial = { id: string; name: string; unit: string; lotTracked: boolean };
export type PackagingActualDraft = {
  key: string; materialId: string; locationId: string; binId: string; lotId: string | null;
  used: string; loss: string; unused: string;
};

/** Confirm every planned material at one row per source, with enough stock for used plus lost. */
export function packagingActualsReady(rows: PackagingActualDraft[], materials: PackagingMaterial[], requiredIds: string[], stock: PackagingSource[]) {
  if (requiredIds.some(id => !rows.some(row => row.materialId === id))) return false;
  const sources = new Set<string>();
  return rows.every(row => {
    const material = materials.find(item => item.id === row.materialId);
    if (!material || !row.locationId || !row.binId || (material.lotTracked ? !row.lotId && [row.used,row.loss,row.unused].some(value => Number(value) !== 0) : Boolean(row.lotId))) return false;
    const source = materialSourceKey(row);
    if (sources.has(source)) return false;
    sources.add(source);
    const available = stock.find(item => materialSourceKey(item) === source)?.qty ?? 0;
    if (toTicks(Number(row.used)) + toTicks(Number(row.loss)) > toTicks(available)) return false;
    return [row.used, row.loss, row.unused].every(value => {
      if (!isNumber(value)) return false;
      const quantity = Number(value);
      return quantity >= 0 && quantity <= MATERIAL_QTY_MAX && Number(quantity.toFixed(4)) === quantity
        && (material.unit !== "each" || Number.isInteger(quantity));
    });
  });
}

export type PackagingRequirement = { materialId: string; name: string; unit: string; lotTracked: boolean; qty: number; onHand?: number; onOrder?: number; short?: number;
  /** How much one unit of each package on the run takes. */
  bom: { skuId: string; qtyPerUnit: number }[] };
export type PackagingSource = { materialId: string; locationId: string; binId: string; lotId: string | null; qty: number };
export type PackagingClosePlan = {
  revision: string; planned: PackagingRequirement[]; sources: PackagingSource[]; materials: PackagingMaterial[];
  lots: { id: string; materialId: string; code: string }[];
};
export type PackagingMaterialRecord = {
  id: string; created_at: string; corrects_id: string | null; correction_reason: string | null; planned: PackagingRequirement[];
  actuals: { material_id: string; location_id: string; bin_id: string; lot_id: string | null; material_name: string; unit: string; location_name: string; bin_name: string; lot_code: string | null; qty_used: number; qty_loss: number; qty_unused: number }[];
};

/** False for a run closed with no planned materials and no actuals: nothing to show or correct. */
export const hasPackagingMaterials = (record: PackagingMaterialRecord) => record.planned.length > 0 || record.actuals.length > 0;

/** A blank source row the person fills in; `materialId` starts it on a planned material (Add source).
 *  Used starts blank, so an untouched row is never read as a 0 somebody entered. */
export const emptyPackagingActual = (materialId = ""): PackagingActualDraft => ({ key: crypto.randomUUID(), materialId, locationId: "", binId: "", lotId: null, used: "", loss: "0", unused: "0" });

/** A material quantity for reading, up to four decimals; "—" when it is not known. */
export const materialQty = (value: number | undefined) => value === undefined ? "—" : value.toLocaleString("en-US", { maximumFractionDigits: 4 });

type SourceLocation = { id: string; name: string };
type SourceBin = { id: string; location_id: string; name: string };

/** One Source option per bin, "Location · Bin", so one pick chooses both. Grouped by location in the order of
 *  `locations` (list_bins orders by bin name across locations); a bin whose location is not listed is not offered. */
export const binSourceOptions = (locations: SourceLocation[], bins: SourceBin[]) =>
  locations.flatMap(location => bins.filter(bin => bin.location_id === location.id).map(bin => ({ value: bin.id, label: `${location.name} · ${bin.name}` })));

/** The row patch for a picked bin: the bin and its location, or both empty for a bin not in the list. */
export function sourceOfBin(bins: SourceBin[], binId: string) {
  const bin = bins.find(item => item.id === binId);
  return { locationId: bin?.location_id ?? "", binId: bin?.id ?? "" };
}

/** A material row's detail line. The first row of a planned material states its plan and any known stock; any other row is an extra source. */
export function materialRowDetail(requirement: PackagingRequirement | undefined, first: boolean) {
  if (!requirement || !first) return "Extra source";
  const parts = [`Planned ${materialQty(requirement.qty)} ${requirement.unit}`];
  // A correction's recorded plan carries no stock figures, so on hand is left out rather than shown as "—".
  if (requirement.onHand !== undefined) parts.push(`${materialQty(requirement.onHand)} on hand`);
  if ((requirement.onOrder ?? 0) > 0) parts.push(`${materialQty(requirement.onOrder)} on order`);
  if ((requirement.short ?? 0) > 0) parts.push(`short ${materialQty(requirement.short)}`);
  return parts.join(" · ");
}

/** Planned materials that no source row names yet, so the list can still show them. */
export const unsourcedRequirements = (planned: PackagingRequirement[], rows: PackagingActualDraft[]) =>
  planned.filter(requirement => !rows.some(row => row.materialId === requirement.materialId));

/** Gives `rows` with no source picked and nothing used, lost or returned the finished goods bin. The close record needs
 *  a bin on every row, and a zero row moves no stock, so there is no source to ask for. */
export const zeroRowsAt = (rows: PackagingActualDraft[], locationId: string, binId: string) => rows.map(row =>
  !row.binId && [row.used, row.loss, row.unused].every(value => isNumber(value) && Number(value) === 0) ? { ...row, locationId, binId } : row);

/** Draft rows in the command's wire shape. */
export const packagingActualPayload = (rows: PackagingActualDraft[]) => rows.map(row => ({
  materialId: row.materialId, locationId: row.locationId, binId: row.binId, lotId: row.lotId,
  used: Number(row.used), loss: Number(row.loss), unused: Number(row.unused),
}));

export const patchActual = (rows: PackagingActualDraft[], key: string, patch: Partial<PackagingActualDraft>) => rows.map(row => row.key === key ? { ...row, ...patch } : row);
export const removeActual = (rows: PackagingActualDraft[], key: string) => rows.filter(row => row.key !== key);

/** A correction needs a reason and a complete set of replacement actuals against its restored plan. */
export function packagingCorrectionReason(reason: string, rows: PackagingActualDraft[], plan: PackagingClosePlan) {
  const complete = packagingActualsReady(rows, plan.materials, plan.planned.map(row => row.materialId), plan.sources);
  return submitReason([
    ...(reason.trim() ? [] : ["a correction reason"]),
    ...(complete ? [] : ["complete material actuals within source stock for every planned material"]),
  ]);
}

/** What the typed `counts` (by SKU) need of each planned material. The amounts follow packaging_material_plan: a counted
 *  material rounds up per package. `counted` is false while a package using the material has no count. */
export function countedRequirements(planned: PackagingRequirement[], counts: Record<string, string>) {
  return planned.map(material => {
    const needs = material.bom.map(({ skuId, qtyPerUnit }) => {
      const need = plannedPackageQty(counts[skuId]) * qtyPerUnit;
      // Drop float noise first, so 10 at 1.1 each needs 11 and not 12.
      return toTicks(material.unit === "each" ? Math.ceil(Number(need.toFixed(8))) : need);
    });
    return { ...material, qty: fromTicks(needs.reduce((sum, ticks) => sum + ticks, 0)), counted: material.bom.every(({ skuId }) => Boolean(counts[skuId]?.trim())) };
  });
}

/** The material rows after a count changes. A material in `edited` keeps its rows, every other one takes its `suggested`
 *  rows in the same place, and a newly planned one joins at the end. */
export function followSuggestions(rows: PackagingActualDraft[], edited: string[], suggested: PackagingActualDraft[]) {
  const placed = [...new Set(rows.map(row => row.materialId))];
  const fresh = suggested.filter(row => !edited.includes(row.materialId));
  return [
    ...rows.flatMap((row, index) => {
      if (edited.includes(row.materialId)) return [row];
      const first = rows.findIndex(item => item.materialId === row.materialId) === index;
      return first ? fresh.filter(item => item.materialId === row.materialId) : [];
    }),
    ...fresh.filter(row => !placed.includes(row.materialId)),
  ];
}

/** Suggest FEFO sources, retaining unmet planned quantity visibly for review. Used starts blank for a material at 0 unless
 *  its packages were `counted` at 0, because nothing else says how much was used. */
export function suggestedPackagingActuals(plan: { planned: (PackagingRequirement & { counted?: boolean })[]; sources: PackagingSource[] }): PackagingActualDraft[] {
  return plan.planned.flatMap(material => {
    const startingUse = (ticks: number) => material.qty === 0 && !material.counted ? "" : String(fromTicks(ticks));
    let remaining = toTicks(material.qty);
    const sources = plan.sources.filter(source => source.materialId === material.materialId);
    if (!sources.length) return [{ key: material.materialId, materialId: material.materialId, locationId: "", binId: "", lotId: null, used: startingUse(remaining), loss: "0", unused: "0" }];
    const rows: PackagingActualDraft[] = [];
    for (const [index, source] of sources.entries()) {
      const used = index === sources.length - 1 ? remaining : Math.min(remaining, toTicks(source.qty));
      rows.push({ key: `${material.materialId}-${index}`, materialId: material.materialId, locationId: source.locationId, binId: source.binId, lotId: source.lotId, used: startingUse(used), loss: "0", unused: "0" });
      remaining -= used;
      if (remaining <= 0) break;
    }
    return rows;
  });
}

/** Replacement stock includes the exact movements the current revision reverses. */
export function packagingCorrectionPlan(plan: PackagingClosePlan, record: PackagingMaterialRecord): PackagingClosePlan {
  const reversed = record.actuals.map(row => ({
    source: { materialId: row.material_id, locationId: row.location_id, binId: row.bin_id, lotId: row.lot_id, qty: 0 },
    qty: fromTicks(toTicks(row.qty_used) + toTicks(row.qty_loss)),
  }));
  return { ...plan, planned: record.planned, sources: restoreSources(plan.sources, reversed, materialSourceKey) };
}
