// lib/mgr/new-po-view.ts — view-model for New PO and Edit PO, its per-line
// field errors, its Expected prefill and the note saying where it came from,
// line and PO totals, and what its Save draft still needs.
import { decimalsError, PRICE_DECIMALS, toCents } from "@/lib/mgr/money";
import { plural } from "@/lib/mgr/plural";
import { fromTicks, MATERIAL_QTY_MAX, numberNotationError, PG_INT_MAX } from "@/lib/mgr/quantity-input";
import { submitReason } from "@/lib/mgr/submit-reason";
import { isPastDay } from "@/lib/date-format";

export type NewPoLineView = {
  key: string;
  qty: number | string;
  materialId: string;
  cost: string;
  lot?: string;
};

export type NewPoViewModel = {
  /** The heading: "New PO" unless given; Edit PO names the draft (#1584). */
  title?: string;
  vendor: string;
  vendors: { id: string; name: string }[];
  materials: { id: string; name: string; purchase_uom: string; lot_tracked: boolean }[];
  expected: string;
  /** Under Expected, while it still holds the vendor's lead-time prefill (leadTimeNote). */
  expectedNote?: string;
  /** The brewery's day (breweryDate), so a past Expected date warns. */
  today?: string;
  lines: NewPoLineView[];
};

/** Expected once a vendor is picked: the brewery's `today` plus the vendor's
 *  typed lead time, or blank when it has none (#1584). Still editable. */
export function expectedFromLeadTime(today: string, leadDays: number | null): string {
  if (leadDays === null) return "";
  const day = new Date(`${today}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + leadDays);
  return day.toISOString().slice(0, 10);
}

/** Where Expected came from, while it still holds the prefill expectedFromLeadTime gave
 *  the picked vendor; undefined once the date is changed or the vendor has no lead time. */
export function leadTimeNote(today: string, expected: string, vendor: { name: string; lead_time_days: number | null } | undefined): string | undefined {
  if (!vendor || vendor.lead_time_days === null || expected !== expectedFromLeadTime(today, vendor.lead_time_days)) return undefined;
  return `Today plus ${plural(vendor.lead_time_days, "day")}: the lead time set on ${vendor.name}.`;
}

/** A line's cost once its material changes. A cost the user typed stays. A blank cost, or one
 *  the old material's contract filled in (`oldContractCost`), takes the new material's
 *  contract cost, which is "" without one. */
export function costOnMaterialPick(cost: string, oldContractCost: string, newContractCost: string): string {
  return cost === "" || cost === oldContractCost ? newContractCost : cost;
}

/** A line's amount in cents (quantity × unit cost), or undefined until both are typed and valid. */
export function poLineCents(line: { qty: number | string; cost: string }): number | undefined {
  // Shift the decimal before parsing, as in toCents. The stored quantity
  // rounds to four places and the price to four places of a cent; the line
  // amount rounds once, to the cent. The exact product has at most eight
  // decimals, so fixing it to eight places only removes binary noise: a
  // product that should land on half a cent is not rounded down, and
  // 0.49999999 is not rounded up.
  const ticks = Number(`${String(line.qty).trim()}e4`);
  const cents = toCents(line.cost, PRICE_DECIMALS);
  if (!Number.isFinite(ticks) || ticks <= 0 || cents === undefined || !Number.isFinite(cents) || cents < 0) return undefined;
  return Math.round(Number(fromTicks(Math.round(ticks) * cents).toFixed(8)));
}

/** The PO's total in cents, or undefined while any line has no amount (poLineCents). */
export function poTotalCents(lines: { qty: number | string; cost: string }[]): number | undefined {
  let total = 0;
  for (const line of lines) {
    const cents = poLineCents(line);
    if (cents === undefined) return undefined;
    total += cents;
  }
  return total;
}

/** A past Expected date still saves; the draft says so rather than saving it silently (#1489). */
export function pastExpectedWarning(date: string, today?: string): string | undefined {
  return isPastDay(date, today) ? "This expected date is in the past for your brewery. You can still save the PO." : undefined;
}

/** A typed value the PO cannot take, shown under its own field. A blank field
 *  is not an error: the quantity is then missing (newPoReason), and the cost
 *  is optional. Decimals stay valid: quantities are fractional purchase units.
 *  A PO line or receipt passes PRICE_DECIMALS, so its cost may carry four
 *  places of a cent and no more; a contract's cost, stored as int cents,
 *  passes nothing and rounds to cents. The maximums are the columns' storage
 *  bounds: qty_ordered and qty_committed are numeric(14,4), a cost at most
 *  PG_INT_MAX cents. */
export function poLineErrors(line: { qty: number | string; cost: string }, costDecimals?: typeof PRICE_DECIMALS): { qty?: string; cost?: string } {
  const qty = Number(line.qty);
  const cost = Number(line.cost);
  let qtyError: string | undefined;
  if (line.qty !== "" && !(qty > 0)) qtyError = "Enter a quantity above zero.";
  else if (qty > MATERIAL_QTY_MAX) qtyError = "Enter a quantity no greater than 9,999,999,999.9999.";
  let costError: string | undefined;
  if (line.cost !== "" && !(cost >= 0)) costError = "Enter a cost of zero or more.";
  else if (costDecimals) costError = decimalsError(line.cost, costDecimals);
  if (!costError && (toCents(line.cost, costDecimals) ?? 0) > PG_INT_MAX) costError = "Enter a cost no greater than $21,474,836.47.";
  return { ...(qtyError && { qty: qtyError }), ...(costError && { cost: costError }) };
}

/** What Save draft waits for: a vendor and, on every line, a material, a
 *  quantity above zero, a unit cost of zero or more to six decimal places,
 *  both within their column limits and typed without exponent notation. */
export function newPoReason({ vendor, lines }: { vendor: string; lines: { materialId?: string; qty: number | string; cost: string }[] }): string | null {
  const missing: string[] = [];
  if (!vendor) missing.push("a vendor");
  if (lines.some(line => !line.materialId)) missing.push("a material on each line");
  if (lines.some(line => numberNotationError(String(line.qty)) || numberNotationError(line.cost))) missing.push("decimal numbers, not exponent notation");
  if (lines.some(line => !(Number(line.qty) > 0))) missing.push("a quantity above zero on each line");
  else if (lines.some(line => poLineErrors(line).qty)) missing.push("a quantity no greater than 9,999,999,999.9999 on each line");
  if (lines.some(line => poLineErrors(line, PRICE_DECIMALS).cost)) missing.push("a unit cost from $0 to $21,474,836.47, with at most six decimal places");
  return submitReason(missing);
}

/** The material picker's order once a vendor is chosen: materials whose
 *  default vendor it is come first, then the rest, each in the given
 *  (alphabetical) order. Nothing is hidden: any material may go on any PO. */
export function vendorMaterialsFirst<M extends { default_vendor_id: string | null }>(materials: M[], vendorId: string): M[] {
  if (!vendorId) return materials;
  return [...materials.filter((m) => m.default_vendor_id === vendorId), ...materials.filter((m) => m.default_vendor_id !== vendorId)];
}

export type PoContract = { id: string; vendor_id: string; material_id: string; unit_cost_cents: number | null; starts_on: string | null; ends_on: string | null };

/** The contract a New PO line draws down and takes its cost from: the one
 *  contract for this vendor and material in force on `today` (open ends
 *  count). Null when none is, or when several are and the line must not guess. */
export function onlyActiveContract<C extends PoContract>(contracts: C[], vendorId: string, materialId: string, today: string): C | null {
  const active = contracts.filter((c) => c.vendor_id === vendorId && c.material_id === materialId
    && (c.starts_on == null || c.starts_on <= today) && (c.ends_on == null || c.ends_on >= today));
  return active.length === 1 ? active[0] : null;
}
