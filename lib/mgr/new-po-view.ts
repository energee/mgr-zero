// lib/mgr/new-po-view.ts — view-model for New PO and Edit PO, its per-line
// field errors, its Expected prefill and the note saying where it came from,
// line and PO totals, what its Save draft still needs, and how its label lines
// start and read against the label quantity break.
import { addBusinessDays } from "@/lib/mgr/business-days";
import { centsPer1000, decimalsError, dollarsInput, per1000, PRICE_DECIMALS, toCents } from "@/lib/mgr/money";
import { fromPacks } from "@/lib/mgr/pack-qty";
import { plural } from "@/lib/mgr/plural";
import { MATERIAL_QTY_MAX, MATERIAL_QTY_MIN, numberNotationError, PG_INT_MAX } from "@/lib/mgr/quantity-input";
import { submitReason } from "@/lib/mgr/submit-reason";
import { isPastDay } from "@/lib/date-format";

export type NewPoLineView = {
  key: string;
  qty: number | string;
  materialId: string;
  cost: string;
  lot?: string;
  contractNote?: string;
  contractWarning?: string;
};

export type NewPoViewModel = {
  /** The heading: "New PO" unless given; Edit PO names the draft (#1584). */
  title?: string;
  vendor: string;
  vendors: { id: string; name: string }[];
  /** `label`: the material is a beer's label (list_materials), so its cost box shows the price per 1,000. */
  materials: { id: string; name: string; purchase_uom: string; purchase_uom_factor?: number; lot_tracked: boolean; label?: boolean }[];
  expected: string;
  /** Under Expected, while it still holds the vendor's lead-time prefill (leadTimeNote). */
  expectedNote?: string;
  /** The brewery's day (breweryDate), so a past Expected date warns. */
  today?: string;
  lines: NewPoLineView[];
  /** Edit PO's note that its label lines are priced against the quantity break (labelBreakNote). */
  breakNote?: string;
};

/** Expected once a vendor is picked: the brewery's `today` plus the vendor's
 *  typed lead time in business days, or blank when it has none (#1584). Still editable. */
export function expectedFromLeadTime(today: string, leadDays: number | null): string {
  return leadDays === null ? "" : addBusinessDays(today, leadDays);
}

/** Where Expected came from, while it still holds the prefill expectedFromLeadTime gave
 *  the picked vendor; undefined once the date is changed or the vendor has no lead time. */
export function leadTimeNote(today: string, expected: string, vendor: { name: string; lead_time_days: number | null } | undefined): string | undefined {
  if (!vendor || vendor.lead_time_days === null || expected !== expectedFromLeadTime(today, vendor.lead_time_days)) return undefined;
  return `Today plus ${plural(vendor.lead_time_days, "business day")}: the lead time set on ${vendor.name}.`;
}

/** A line's cost once its material changes. A cost the user typed stays. A blank cost, or one
 *  the old material's contract filled in (`oldContractCost`), takes the new material's
 *  contract cost, which is "" without one. */
export function costOnMaterialPick(cost: string, oldContractCost: string, newContractCost: string): string {
  return cost === "" || cost === oldContractCost ? newContractCost : cost;
}

/** The cost a line starts at for a material: the price of the one contract in force (onlyActiveContract), else,
 *  for a beer's label, the label's own typed price, else blank. Other materials start blank without a contract. */
export function prefillCost(contractCents: number | null | undefined, material: { label?: boolean; purchase_unit_cost_cents: number | null } | undefined): string {
  return dollarsInput(contractCents ?? (material?.label ? material.purchase_unit_cost_cents : null));
}

/** The brewery's label prices (get_brewery), all in whole cents per 1,000 labels; the break is both or neither. */
export type LabelPrices = { label_price_per_1000_cents: number | null; label_break_qty: number | null; label_break_price_per_1000_cents: number | null };

/** A note when an order's label lines are priced against the quantity break, counted across every label line as
 *  the vendor counts it: under the break, the lines priced at the break price; at or over it, the lines priced
 *  above it. Undefined with no break, or when every label line's price matches its side of the break.
 *  Quantities and costs are in purchase units. An unpriced line counts toward the break but not as mispriced. */
export function labelBreakNote(prices: LabelPrices, lines: { qty: number; costCents: number | null | undefined; label?: boolean; factor?: number }[]): string | undefined {
  const { label_price_per_1000_cents: regular, label_break_qty: breakQty, label_break_price_per_1000_cents: breakPrice } = prices;
  if (regular === null || breakQty === null || breakPrice === null) return undefined;
  let total = 0, atBreak = 0, aboveBreak = 0;
  for (const { label, qty, costCents, factor = 1 } of lines) {
    if (!label) continue;
    if (Number.isFinite(qty)) total = fromPacks(qty, total, factor);
    const price = centsPer1000(costCents, factor);
    if (price === breakPrice) atBreak++;
    if (price !== undefined && price > breakPrice) aboveBreak++;
  }
  const under = total < breakQty;
  const count = under ? atBreak : aboveBreak;
  if (!count) return undefined;
  const lead = `${total.toLocaleString("en-US", { maximumFractionDigits: 4 })} labels is`;
  const at = `the ${breakQty.toLocaleString("en-US")} break`;
  const linesPriced = `${plural(count, "line")} ${count === 1 ? "is" : "are"} priced`;
  return under
    ? `${lead} under ${at}. ${linesPriced} at the break price; the regular price is ${per1000(regular / 1000)}.`
    : `${lead} at or over ${at}. ${linesPriced} above the break price of ${per1000(breakPrice / 1000)}.`;
}

/** A line's amount in cents (quantity × unit cost), or undefined until both are typed and valid. */
export function poLineCents(line: { qty: number | string; cost: string }): number | undefined {
  // Quantity in ten-thousandths times price in ten-thousandths of a cent is an
  // exact BigInt in hundred-millionths of a cent, rounded once (half up) to the cent.
  const ticks = Number(`${String(line.qty).trim()}e4`);
  const cents = toCents(line.cost, PRICE_DECIMALS);
  if (!Number.isFinite(ticks) || ticks <= 0 || cents === undefined || !Number.isFinite(cents) || cents < 0) return undefined;
  const units = BigInt(Math.round(ticks)) * BigInt(Math.round(cents * 1e4));
  return Number((units + BigInt(5e7)) / BigInt(1e8));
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
  return isPastDay(date, today) ? "This date is in the past. You can still save the PO." : undefined;
}

/** A typed value the PO cannot take, shown under its own field. A blank field
 *  is not an error: the quantity is then missing (newPoReason), and the cost
 *  is optional. Decimals stay valid: quantities are fractional purchase units.
 *  A PO line or receipt passes PRICE_DECIMALS, so its cost may carry four
 *  places of a cent and no more; a contract's cost, stored as int cents,
 *  passes nothing and rounds to cents. The limits are the columns' storage
 *  bounds: qty_ordered and qty_committed are numeric(14,4) above zero, a cost
 *  at most PG_INT_MAX cents. */
export function poLineErrors(line: { qty: number | string; cost: string }, costDecimals?: typeof PRICE_DECIMALS): { qty?: string; cost?: string } {
  const qty = Number(line.qty);
  const cost = Number(line.cost);
  let qtyError: string | undefined;
  if (line.qty !== "" && !(qty > 0)) qtyError = "Enter a quantity above zero.";
  else if (line.qty !== "" && qty < MATERIAL_QTY_MIN) qtyError = "Enter a quantity of at least 0.0001: quantities are stored to four decimal places.";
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
  else if (lines.some(line => poLineErrors(line).qty)) missing.push("a quantity from 0.0001 to 9,999,999,999.9999 on each line");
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

export type PoContract = { id: string; vendor_id: string; material_id: string; unit_cost_cents: number | null; starts_on: string | null; ends_on: string | null; contract_no: string | null; qty_available: number; purchase_uom: string | null };

/** The contract a New PO line draws down and takes its cost from: the one
 *  contract for this vendor and material in force on `today` (open ends
 *  count). Null when none is, or when several are and the line must not guess. */
export function onlyActiveContract<C extends PoContract>(contracts: C[], vendorId: string, materialId: string, today: string): C | null {
  const active = contracts.filter((c) => c.vendor_id === vendorId && c.material_id === materialId
    && (c.starts_on == null || c.starts_on <= today) && (c.ends_on == null || c.ends_on >= today));
  return active.length === 1 ? active[0] : null;
}
