// lib/mgr/cycle-count-view.ts — view-model for a material count: a row's
// Cycle count (one material) and the Count sheet (every material held in one
// bin, #1583). Both send one get_material_count_preview and one
// record_material_count over all their counted lines.
import { canRetireCommandFailure } from "@/lib/commands/failure";
import type { PackName } from "./enums";
import { fromPacks, packNoun, unitWord } from "./pack-qty";
import { plural } from "./plural";
import { isNumber } from "./quantity-input";

// The count RPC replays a completed request before checking pending brews, started
// packaging runs or its revision. Any of these refusals therefore proves even an
// uncertain earlier send did not commit. Other conflicts (including request
// identity mismatches) do not.
export function canRetireMaterialCountFailure(status: number, retrying: boolean, code: string | undefined, message: string) {
  const refusedBeforeWriting = message === "Material stock changed. Preview the count again."
    || message.startsWith("Reconcile ingredients on ")
    || message.startsWith("Close RUN-");
  return (status === 409 && code === "conflict" && refusedBeforeWriting)
    || canRetireCommandFailure(status, retrying, code);
}

/** One material on a count: its counted field, the line summary, and the preview's lot adjustments. */
export type CycleCountLineView = {
  key: string;
  material: string;
  qty: string;
  unitIndex: number;
  units: string[];
  preview: string;
  adjustments?: { key: string; lot: string; expected: number; counted: number; delta: number; unit: string }[];
};

/** `empty` replaces the lines when a Count sheet's bin holds none of its materials. */
export type CycleCountViewModel = {
  lines: CycleCountLineView[];
  empty?: string;
  locationId?: string;
  binId?: string;
  locations?: { id: string; name: string }[];
  bins?: { id: string; name: string }[];
};


export type MaterialCountPreview = {
  revision: string;
  lines: {
    material_id: string; material_name: string; base_uom: string;
    qty_expected: number; qty_counted: number;
    adjustments: { lot_id: string | null; lot_code: string | null; qty_expected: number; qty_counted: number; delta: number }[];
  }[];
};

/** Where a cycle count starts: the bin holding the most of the material
 *  (`onHand` is get_material_on_hand's rows for it), else the first
 *  location's first bin. A row at a location not offered is skipped. */
export function countDefaultBin(
  onHand: { location_id: string; bin_id: string; qty: number | string }[],
  locations: { id: string }[],
  bins: { id: string; location_id: string }[],
): { locationId: string; binId: string } {
  let top: (typeof onHand)[number] | undefined;
  for (const row of onHand) {
    if (Number(row.qty) > Number(top?.qty ?? 0) && locations.some((l) => l.id === row.location_id)) top = row;
  }
  if (top) return { locationId: top.location_id, binId: top.bin_id };
  const locationId = locations[0]?.id ?? "";
  return { locationId, binId: bins.find((b) => b.location_id === locationId)?.id ?? "" };
}

/** `packSize` is base units per purchase pack (materials.purchase_uom_factor) and `packName` the word it is sold by. */
type CountMaterial = { id: string; name: string; uom: string; packSize?: number; packName?: PackName | null };
/** A material can be counted in packs when one pack is more than one base unit: 260 mL bottles, 44 lb boxes. */
const countsInPacks = (material: Pick<CountMaterial, "packSize">) => material.packSize !== undefined && material.packSize !== 1;
/** A typed count in base units: packs times the pack size when the line is counted in packs (`inPacks`). */
const baseQty = (material: Pick<CountMaterial, "packSize">, qty: string, inPacks: boolean | undefined) =>
  inPacks && countsInPacks(material) ? fromPacks(Number(qty), 0, material.packSize!) : Number(qty);
const figure = (value: number, sign: "auto" | "exceptZero" = "auto") =>
  value.toLocaleString("en-US", { maximumFractionDigits: 4, signDisplay: sign });

/** Count sheet: the listed materials with a nonzero balance in this bin, in
 *  list order. `onHand` is get_material_on_hand's rows. */
export function materialsHeldAt<M extends { id: string }>(
  materials: M[],
  onHand: { material_id: string; location_id: string; bin_id: string; qty: number | string }[],
  locationId: string,
  binId: string,
): M[] {
  const held = new Set(onHand.filter((row) => row.location_id === locationId && row.bin_id === binId && Number(row.qty) !== 0).map((row) => row.material_id));
  return materials.filter((material) => held.has(material.id));
}

/** The lines a count sends: each listed material with a quantity typed in
 *  `counts` (keyed by material id), in base units. `inPacks` marks the materials
 *  whose count was typed in packs. Null when none is typed or a typed one is
 *  not a plain-notation number of zero or more, so the form withholds Preview count. */
export function countLines(materials: { id: string; packSize?: number }[], counts: Record<string, string>, inPacks: Record<string, boolean> = {}): { materialId: string; qty: number }[] | null {
  const typed = materials.filter((material) => (counts[material.id] ?? "") !== "");
  const lines = typed.map((material) => ({ materialId: material.id, qty: baseQty(material, counts[material.id], inPacks[material.id]) }));
  const valid = typed.every((material) => isNumber(counts[material.id])) && lines.every((line) => line.qty >= 0);
  return lines.length > 0 && valid ? lines : null;
}

/** One material's line on a count. The system quantity is the preview's once
 *  previewed, else `onHandQty` (the bin's balance); the variance appears once
 *  a count is typed. A material with a pack size offers its pack as a second
 *  unit; `inPacks` says the count is typed in it, and the line then leads with
 *  what those packs come to ("3 bottles = 780 ml"). System and variance stay in base units.
 *  A material counted in "each" and sold by a word reads that word as its one unit. */
export function countLineView(material: CountMaterial, qty: string, onHandQty: number, plan: MaterialCountPreview | null, inPacks = false): CycleCountLineView {
  const planned = qty === "" ? undefined : plan?.lines.find((line) => line.material_id === material.id);
  const system = planned?.qty_expected ?? onHandQty;
  const packed = inPacks && countsInPacks(material);
  const counted = baseQty(material, qty, packed);
  const noun = packNoun(material.packName ?? null);
  const unit = countsInPacks(material) ? material.uom : unitWord(material.uom, material.packName);
  const status = qty === "" ? ""
    : ` · variance ${figure(counted - system, "exceptZero")} ${unit} · ${planned ? "reviewed against current stock" : "preview before recording"}`;
  const comesTo = packed && qty !== "" ? `${plural(Number(qty), material.packName ?? "pack", noun)} = ${figure(counted)} ${material.uom} · ` : "";
  return {
    key: material.id, material: material.name, qty, units: countsInPacks(material) ? [material.uom, noun] : [unit], unitIndex: packed ? 1 : 0,
    preview: `${comesTo}system ${figure(system)} ${unit}${status}`,
    adjustments: planned?.adjustments.map((row) => ({ key: row.lot_id ?? "untracked", lot: row.lot_code ?? "Untracked stock", expected: row.qty_expected, counted: row.qty_counted, delta: row.delta, unit: planned.base_uom })),
  };
}

/** Confirm the recorded lines, naming the bin on a Count sheet. A matching count
 *  changes no stock, so this also confirms counts with no variance. */
export function countRecordedMessage(materials: number, binName?: string, locationName?: string): string {
  const message = materials === 1 ? "Count recorded" : `Count recorded for ${materials} materials`;
  if (binName === undefined) return message;
  return `${message} in ${binName}${locationName === undefined ? "" : ` at ${locationName}`}`;
}
