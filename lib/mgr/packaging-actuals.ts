import { fromTicks, isNumber, MATERIAL_QTY_MAX, toTicks } from "./quantity-input";
import { materialSourceKey, restoreSources } from "./material-source";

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

export type PackagingRequirement = { materialId: string; name: string; unit: string; lotTracked: boolean; qty: number; onHand?: number; onOrder?: number; short?: number };
export type PackagingSource = { materialId: string; locationId: string; binId: string; lotId: string | null; qty: number };
export type LabelLeftover = "keep" | "discard";
export type PackagingLabelDecision = { choice?: LabelLeftover; confirmDiscard?: boolean; defer?: boolean };
export type PackagingLabelPlan = {
  materialId: string; name: string; onHand: number;
  bom: { skuId: string; qtyPerUnit: number }[];
  otherRunQty: number | null; openLabelPo: { id: string; number: string } | null;
};
export type PackagingClosePlan = {
  revision: string; planned: PackagingRequirement[]; sources: PackagingSource[]; materials: PackagingMaterial[];
  lots: { id: string; materialId: string; code: string }[];
  label?: PackagingLabelPlan;
};

/** Labels are used up to stock; only the remaining stock can be kept or discarded. */
export function labelActual(source: { qty: number }, cansPackaged: number, choice: LabelLeftover): { used: number; loss: number; unused: number } {
  const used = Math.min(source.qty, cansPackaged);
  const rest = source.qty - used;
  return { used, loss: choice === "discard" ? rest : 0, unused: choice === "keep" ? rest : 0 };
}

/** Match close's two-decimal output storage and ceiling per SKU, not across the run. */
export function labelCansPackaged(bom: PackagingLabelPlan["bom"], outputs: { id: string; qty: string }[]): number {
  return bom.reduce((total, item) => {
    const output = outputs.find(row => row.id === item.skuId);
    if (!output || !isNumber(output.qty) || Number(output.qty) < 0) return total;
    // Shift the decimal in the text before rounding, avoiding float multiplication at half a hundredth.
    const hundredths = Math.round(Number(`${output.qty.trim()}e2`));
    return total + Math.ceil(hundredths * item.qtyPerUnit / 100);
  }, 0);
}
export type PackagingMaterialRecord = {
  id: string; created_at: string; corrects_id: string | null; correction_reason: string | null; planned: PackagingRequirement[];
  actuals: { material_id: string; location_id: string; bin_id: string; lot_id: string | null; material_name: string; unit: string; location_name: string; bin_name: string; lot_code: string | null; qty_used: number; qty_loss: number; qty_unused: number }[];
};

/** False for a run closed with no planned materials and no actuals: nothing to show or correct. */
export const hasPackagingMaterials = (record: PackagingMaterialRecord) => record.planned.length > 0 || record.actuals.length > 0;

/** A blank source row the person fills in; `materialId` starts it on a planned material (Add source). */
export const emptyPackagingActual = (materialId = ""): PackagingActualDraft => ({ key: crypto.randomUUID(), materialId, locationId: "", binId: "", lotId: null, used: "0", loss: "0", unused: "0" });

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

/** Draft rows in the command's wire shape. */
export const packagingActualPayload = (rows: PackagingActualDraft[]) => rows.map(row => ({
  materialId: row.materialId, locationId: row.locationId, binId: row.binId, lotId: row.lotId,
  used: Number(row.used), loss: Number(row.loss), unused: Number(row.unused),
}));

export const patchActual = (rows: PackagingActualDraft[], key: string, patch: Partial<PackagingActualDraft>) => rows.map(row => row.key === key ? { ...row, ...patch } : row);
export const removeActual = (rows: PackagingActualDraft[], key: string) => rows.filter(row => row.key !== key);

/** A correction needs a reason and a complete set of replacement actuals against its restored plan. */
export const packagingCorrectionReady = (reason: string, rows: PackagingActualDraft[], plan: PackagingClosePlan) =>
  reason.trim() !== "" && packagingActualsReady(rows, plan.materials, plan.planned.map(row => row.materialId), plan.sources);

/** Suggest FEFO sources, retaining unmet planned quantity visibly for review. */
export function suggestedPackagingActuals(plan: Pick<PackagingClosePlan, "planned" | "sources">): PackagingActualDraft[] {
  return plan.planned.flatMap(material => {
    let remaining = toTicks(material.qty);
    const sources = plan.sources.filter(source => source.materialId === material.materialId);
    if (!sources.length) return [{ key: material.materialId, materialId: material.materialId, locationId: "", binId: "", lotId: null, used: String(fromTicks(remaining)), loss: "0", unused: "0" }];
    const rows: PackagingActualDraft[] = [];
    for (const [index, source] of sources.entries()) {
      const used = index === sources.length - 1 ? remaining : Math.min(remaining, toTicks(source.qty));
      rows.push({ key: `${material.materialId}-${index}`, materialId: material.materialId, locationId: source.locationId, binId: source.binId, lotId: source.lotId, used: String(fromTicks(used)), loss: "0", unused: "0" });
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
