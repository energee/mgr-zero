import { breweryDate, formatDate } from "@/lib/date-format";
import { sentenceCase } from "./labels";
import { fromTicks, toTicks } from "./quantity-input";

export type InventoryMovement = {
  id: string; sku_id: string; location_id: string; bin_id: string; lot_id: string | null;
  qty: number; bbl: number; package_type: string; type: string; created_at: string; occurred_on: string; note: string | null;
  ref: string | null; source_movement_id: string | null; compensates_id: string | null; reversed_by: string | null;
  ref_label?: string | null;
  /** Which table `ref` names (movementReferences); null when no visible document resolved. */
  ref_kind?: string | null;
  sale_channel_id: string | null; tax_treatment: string | null; dest_state: string | null;
  locations: { name: string; uses: string[] } | null; bins: { name: string } | null; lots: { code: string } | null;
};
/** Whether an entry typed on Record movement, a bin count's adjustment, or a kicked
 *  keg's depletion can be reversed: reverse_inventory_movement's own rule. A
 *  document's or a taproom count's entry carries its ref and is corrected there. */
export function canReverseMovement(m: Pick<InventoryMovement, "type" | "ref" | "source_movement_id" | "compensates_id" | "reversed_by">) {
  return ["adjustment", "loss", "depletion", "destruction", "sample", "festival_removal"].includes(m.type) && !m.ref && !m.source_movement_id && !m.compensates_id && !m.reversed_by;
}
/** The staff page of the document a movement came from, by list_movements'
 *  ref_kind. A weekly count is not a document page: movementCountHref opens it.
 *  Sales reads these movements but cannot open a packaging run, so its number has no address then.
 *  Everyone who reads movements can open the other documents. */
const SOURCE_PATHS: Record<string, string> = {
  order: "/orders/", run: "/packaging/", transfer: "/transfers/", invoice: "/invoices/", delivery: "/work/deliveries/",
};
export function movementSourceHref(m: Pick<InventoryMovement, "ref" | "ref_kind">, canOpenRuns = true): string | undefined {
  if (m.ref_kind === "run" && !canOpenRuns) return undefined;
  const path = m.ref && m.ref_kind ? SOURCE_PATHS[m.ref_kind] : undefined;
  return path && path + m.ref;
}
/** The saved taproom count a movement came from, on Weekly count, where a wrong count is corrected.
 *  None once the location is no longer a taproom: Weekly count opens taprooms only. */
export function movementCountHref(m: Pick<InventoryMovement, "ref" | "ref_kind" | "location_id" | "locations">): string | undefined {
  if (!m.ref || m.ref_kind !== "count" || !m.locations?.uses.includes("taproom")) return undefined;
  return `/taproom?location=${m.location_id}&count=${m.ref}#saved-count`;
}
/** Whether SKU detail's action for this movement is the link to its source
 *  document. That link already names the ref, so the meta line leaves it out.
 *  A correction pair and a shipped sale link elsewhere first. */
export function opensSource(m: Pick<InventoryMovement, "type" | "ref" | "ref_kind" | "compensates_id" | "reversed_by">, canOpenRuns = true): boolean {
  return !m.compensates_id && !m.reversed_by && !(m.type === "sale_removal" && m.ref) && Boolean(movementSourceHref(m, canOpenRuns));
}
/** A movement's type as Finished goods and SKU detail print it. A compensating
 *  entry (a reversal, or a packaging output correction) keeps the original's
 *  type for compliance, so only its label says it is a correction. */
export function movementTypeLabel(m: Pick<InventoryMovement, "type" | "compensates_id">): string {
  return m.compensates_id ? `Correction · ${sentenceCase(m.type)}` : sentenceCase(m.type);
}
/** " · counts on Dec 31, 2026" when a movement is reported on another day than
 *  the one it was recorded (Counted on, Packaged on, Shipped on), else "". */
export function countsOn(m: Pick<InventoryMovement, "created_at" | "occurred_on">, timeZone: string): string {
  return m.occurred_on === breweryDate(timeZone, new Date(m.created_at)) ? "" : ` · counts on ${formatDate(m.occurred_on)}`;
}
export function toInventoryDetailViewProps(input: {
  sku: { id: string; name: string; active: boolean };
  onHand: { location_id: string; qty: number; locations: { name: string } | null }[];
  bins?: { id: string; name: string }[];
  binOnHand?: { location_id: string; bin_id: string; qty: number }[];
  atp: { qty: number; on_tap?: number }[]; movements: InventoryMovement[]; backHref?: string;
  /** breweries.timezone: movement times print in it (#442). */
  timeZone: string;
  /** Whether this person can open a packaging run (movementSourceHref). */
  canOpenRuns?: boolean;
}) {
  const onHand = fromTicks(input.onHand.reduce((total, row) => total + toTicks(Number(row.qty)), 0));
  const atp = input.atp[0] ? Number(input.atp[0].qty) : onHand;
  const onTap = Number(input.atp[0]?.on_tap ?? 0);
  const binNames = new Map(input.bins?.map(bin => [bin.id, bin.name]));
  const locations = input.onHand.map(row => ({
    ...row,
    detail: (input.binOnHand ?? []).filter(bin => bin.location_id === row.location_id && Number(bin.qty) !== 0)
      .sort((a, b) => (binNames.get(a.bin_id) ?? a.bin_id).localeCompare(binNames.get(b.bin_id) ?? b.bin_id))
      .map(bin => `${binNames.get(bin.bin_id) ?? bin.bin_id} ${Number(bin.qty)}`).join(" · "),
  }));
  return { ...input, onHand: locations, onHandTotal: onHand, available: atp, onTap, allocated: fromTicks(toTicks(onHand) - toTicks(atp) - toTicks(onTap)) };
}
export type InventoryDetailViewModel = ReturnType<typeof toInventoryDetailViewProps>;
