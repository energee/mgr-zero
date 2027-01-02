// lib/mgr/cellar-addition-view.ts — view-model and preview rule for the Cellar
// addition sheet (record_batch_addition): a post-knockout dry hop, fruit or
// adjunct against an open occupancy. Inventory renders a fixture, live renders
// list_occupancies + list_materials + list_material_lots through the same view.
import { occupancyIdentity, type TransferOccupancy } from "./cellar-transfer-view";
import { isNumber, MATERIAL_QTY_MAX } from "./quantity-input";
import { submitReason } from "./submit-reason";

export type AdditionMaterial = { id: string; name: string; category: string; base_uom: string; lot_tracked: boolean };
/** A list_batch_additions row. `added_on` is the brewery's day; `lot_code` is null for a material with no lot. */
export type BatchAddition = { id: string; added_on: string; stage: string; vessel_name: string | null; material_name: string; unit: string; lot_code: string | null; qty: number };
export type AdditionLot = { lot_id: string; lot_code: string; crop_year?: number | null; qty: number; received_on: string | null };

/** A lot in the Lot pick: its code, its crop year when recorded, and what is on hand ("AUGA-1402 · 2025 crop · 44 lb"). */
export const lotOptionLabel = (lot: Pick<AdditionLot, "lot_code" | "crop_year" | "qty">, unit: string) =>
  [lot.lot_code, lot.crop_year ? `${lot.crop_year} crop` : "", `${lot.qty} ${unit}`].filter(Boolean).join(" · ");
/** Post-knockout stages only: mash, boil and whirlpool happen on brew day. Values are the visible Stage toggle labels, so they are sentence case. */
export const ADDITION_STAGES = { dry_hop: "Dry hop", fermentation: "Fermentation", other: "Other" } as const;
export type AdditionStage = keyof typeof ADDITION_STAGES;
/** The stages record_batch_addition accepts: the ones the sheet offers. */
export const ADDITION_STAGE_IDS = Object.keys(ADDITION_STAGES) as AdditionStage[];

export type CellarAdditionViewModel = {
  occupancies: TransferOccupancy[]; materials: AdditionMaterial[]; lotsByMaterial: Record<string, AdditionLot[]>;
  occupancyId: string; materialId: string; lotId: string; stage: AdditionStage; qty: string;
  /** The day the material went in, and the brewery's date: the default and the latest day allowed. */
  on: string; today: string;
};

/** What the sheet will write, or the one thing it still needs (`need`, a
 *  submitReason item). The form's submit gate and the view read the same
 *  answer. `error` marks a quantity above its storage limit or available lot. */
export function additionPreview(m: CellarAdditionViewModel) {
  const occupancy = m.occupancies.find((o) => o.occupancy_id === m.occupancyId);
  const material = m.materials.find((x) => x.id === m.materialId);
  const qty = Number(m.qty);
  if (!occupancy) return { valid: false as const, need: "a tank" };
  if (!material) return { valid: false as const, need: "a material" };
  if (!m.on || m.on > m.today) return { valid: false as const, need: "a day no later than today" };
  if (!isNumber(m.qty) || qty <= 0) return { valid: false as const, need: "a quantity above zero" };
  if (qty > MATERIAL_QTY_MAX) {
    const maximum = `${MATERIAL_QTY_MAX.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${material.base_uom}`;
    return { valid: false as const, need: `a quantity no greater than ${maximum}`, error: `Enter a quantity no greater than ${maximum}` };
  }
  const lot = (m.lotsByMaterial[m.materialId] ?? []).find((l) => l.lot_id === m.lotId);
  if (material.lot_tracked && !lot) return { valid: false as const, need: `a lot (${material.name} is lot-tracked)` };
  if (lot && qty > lot.qty) return { valid: false as const, need: `at most ${lot.qty} ${material.base_uom} of ${lot.lot_code}`, error: `Only ${lot.qty} ${material.base_uom} of ${lot.lot_code} on hand` };
  return { valid: true as const, qty, text: `Preview: −${qty} ${material.base_uom} ${material.name}${lot ? ` · ${lot.lot_code}` : ""} · consumption · ${ADDITION_STAGES[m.stage]} · ${occupancyIdentity(occupancy)}. This cannot be undone.` };
}

/** The Still needed sentence beside Record addition, or null once the sheet can post. */
export const additionReason = (preview: ReturnType<typeof additionPreview>) => preview.valid ? null : submitReason([preview.need]);
