// lib/mgr/return-credit-view.ts — view-model for Return and credit, and what
// Return shipment still needs (#1485).
import { docNo } from "./doc-no";
import { money } from "./money";
import { orderLineCents } from "./order-view";
import { fromTicks, isNumber, numberNotationError, toTicks } from "./quantity-input";
import { submitReason } from "./submit-reason";
import type { ReturnSource } from "@/lib/commands/orders";

export type ReturnCreditSourceView = { id: string; label: string; shipped: number; maxReturning: number; step: string };

export type ReturnCreditLineView = {
  key: string;
  name: string;
  detail: string;
  qty: number;
  shipped: number;
  maxReturning: number;
  kind: "sku" | "keg_deposit";
  sources?: ReturnCreditSourceView[];
  /** Whole kegs and deposits use 1; other beer and legacy fractional kegs use 0.01. */
  step: string;
};

export type ReturnCreditViewModel = {
  backTo: string;
  backHref?: string;
  title: string;
  refusedHref?: string;
  qtyRefused: number;
  lines: ReturnCreditLineView[];
  reasons: string[];
  returnTo: string;
  returnToId: string;
  returnToOptions: { id: string; label: string }[];
  reason: number;
  returningBeer: boolean;
  creditInfo: string;
  tape: [string, string][];
  note: string;
};

export type ReturnCreditSnapshot = {
  refusedDeliveryId?: string;
  refusedHref?: string;
  backHref?: string;
  order?: {
    id: string;
    order_no: number | null;
    from_location_id: string;
  };
  returnLocationId?: string;
  invoice: { invoice_no: number | null };
  lines: {
    id: string;
    qty_shipped: number | null;
    qty_returning: number;
    qty_returnable?: number;
    qty_refused?: number;
    unit_price_cents: number;
    skus: { name: string } | null;
    /** A keg_deposit invoice line refunds its deposit (whole kegs, no
     *  inventory); omitted or "sku" is a beer line that comes back as stock. */
    kind?: "sku" | "keg_deposit";
    isKeg?: boolean;
    sources?: Pick<ReturnSource, "id" | "qty" | "qty_returnable" | "package_type" | "lots" | "bins">[];
    /** The frozen per-keg fee return_shipment credits with refused beer. Only a refused check-in sets it. */
    one_way_fee_cents?: number;
  }[];
  locations: { id: string; name: string }[];
  reason?: "damaged" | "wrong_item" | "unsold" | "";
};

export type ReturnDeposit = { id: string; matches: boolean; qtyReturnable: number };

/** Only typed values live in state. Never suggest a mismatched charge, but
 * count refunds staff enter on that order line against its warning. */
export function returnQuantities(lines: { id: string; deposit?: ReturnDeposit }[], typed: Record<string, string>) {
  let quantities = typed;
  let unmatched = 0;
  for (const { id, deposit } of lines) {
    if (!deposit) continue;
    const qty = Number(typed[id]);
    if (!Number.isInteger(qty) || qty <= 0) continue;
    const entered = typed[deposit.id];
    if (!deposit.matches) {
      const invalid = returnQuantityError(entered ?? "", { step: "1", maxReturning: deposit.qtyReturnable });
      const refunded = invalid ? 0 : Number(entered ?? 0);
      unmatched += Math.max(0, qty - refunded);
    } else if (entered === undefined) {
      if (quantities === typed) quantities = { ...typed };
      quantities[deposit.id] = String(Math.min(qty, deposit.qtyReturnable));
    }
  }
  let warning;
  if (unmatched === 1) warning = "1 keg comes back but its deposit is not refunded";
  if (unmatched > 1) warning = `${unmatched} kegs come back but their deposits are not refunded`;
  return { quantities, warning };
}

/** The command value and the chip label for each return reason, in chip order.
 *  The label carries the consequence because the reason decides whether the
 *  returned beer restocks or is written to loss in the same call. One table, so
 *  the chip index stays an implementation detail here instead of a contract
 *  spelled out again in every caller. */
export const RETURN_REASONS = [
  { id: "damaged", label: "Damaged · written to loss" },
  { id: "wrong_item", label: "Wrong item · back to stock" },
  { id: "unsold", label: "Unsold · back to stock" },
] as const;

/** What is wrong with a typed return quantity, shown under it: a negative or
 *  non-number, more than the line can return, or finer than its step (whole
 *  kegs, or hundredths of other beer and legacy fractional kegs). Blank or zero is not an
 *  error: that line is not returned. return_shipment checks the same again. */
export function returnQuantityError(qty: string, line: Pick<ReturnCreditLineView, "maxReturning" | "step">): string | undefined {
  if (qty.trim() === "") return undefined;
  const notation = numberNotationError(qty);
  if (notation) return notation;
  const n = Number(qty);
  const whole = line.step === "1";
  const fine = whole ? Number.isInteger(n) : (qty.trim().split(".")[1]?.length ?? 0) <= 2;
  if (isNumber(qty) && n >= 0 && n <= line.maxReturning && fine) return undefined;
  return whole ? `Enter a whole number of kegs from 0 to ${line.maxReturning}.` : `Enter a quantity from 0 to ${line.maxReturning}, with at most two decimal places.`;
}

/** Only beer needs a disposition; empty-keg check-in needs a destination but
 * a refund on its own asks for neither. `returning` is the lines about to be
 * sent (buildReturnLines): return_shipment refuses one whose shipped sources do
 * not add up to its quantity, so that line's beer is named here first. */
export function returnCreditReason({ lines, quantities, returning = [], reason, locationId, binMissing, returnEmptyKegs = false }: {
  lines: ReturnCreditLineView[]; quantities: Record<string, string>; returning?: { invoiceLineId: string; qty: number; sources?: { movementId?: string; qty: number }[] }[];
  reason: string; locationId: string; binMissing: boolean; returnEmptyKegs?: boolean;
}): string | null {
  const invalid = lines.filter(line => returnQuantityError(quantities[line.key] ?? "", line));
  const missing = invalid.map(line => `a valid quantity for ${line.name}`);
  if (!missing.length && !lines.some(line => Number(quantities[line.key]) > 0)) missing.push("a quantity to return");
  const returningBeer = lines.some(line => line.kind === "sku" && Number(quantities[line.key]) > 0);
  if (returningBeer && !reason) missing.push("a reason");
  if ((returningBeer || returnEmptyKegs) && !locationId) missing.push("a return location");
  if ((returningBeer || returnEmptyKegs) && binMissing) missing.push("a return bin");
  for (const line of lines) {
    const sent = returning.find(item => item.invoiceLineId === line.key);
    if (!sent?.sources || invalid.includes(line)) continue;
    const badSource = sent.sources.some(source => {
      const original = line.sources?.find(item => item.id === source.movementId);
      return original && returnQuantityError(String(source.qty), original);
    });
    if (badSource) missing.push(`valid shipped source quantities for ${line.name}`);
    const sourceTicks = sent.sources.reduce((ticks, source) => ticks + toTicks(source.qty), 0);
    if (sourceTicks !== toTicks(sent.qty)) missing.push(`shipped source quantities that add up to ${sent.qty} for ${line.name}`);
  }
  return submitReason(missing);
}

/** Map get_order / get_invoice plus the return qty onto ReturnCreditView. Beer
 *  lines come back as stock (and, when damaged, go to loss); keg deposit lines
 *  refund whole kegs' deposits in the same credit memo and move no stock. */
export function toReturnCreditViewProps({
  order, invoice, lines, locations, reason = "damaged", backHref, returnLocationId, refusedDeliveryId, refusedHref }: ReturnCreditSnapshot): ReturnCreditViewModel {
  const destinationId = returnLocationId ?? order?.from_location_id ?? "";
  const from = locations.find((l) => l.id === destinationId);
  const returnToOptions = locations.map(l => ({ id: l.id, label: l.id === order?.from_location_id ? `${l.name} · original fulfillment source` : l.name }));
  const destName = from?.name ?? "—";
  const inv = docNo("INV", invoice.invoice_no, "Invoice");
  const creditCents = lines.reduce((n, l) => n + orderLineCents(Number(l.qty_returning), Number(l.unit_price_cents) + (l.one_way_fee_cents ?? 0)), 0);
  const returningBeer = lines.some(line => line.kind !== "keg_deposit" && Number(line.qty_returning) > 0);
  const refunding = lines.some(line => line.kind === "keg_deposit" && line.qty_returning > 0);
  const tape: [string, string][] = [];
  for (const l of lines) {
    const qty = Number(l.qty_returning);
    if (qty <= 0) continue;
    const short = l.skus?.name ?? "Line";
    if (l.kind === "keg_deposit") {
      tape.push([`${qty} ${short} · deposit refund`, money(-orderLineCents(qty, Number(l.unit_price_cents)))]);
      continue;
    }
    if (refunding) tape.push([`${qty} ${short} · beer credit`, money(-orderLineCents(qty, l.unit_price_cents))]);
    if (reason) tape.push([`+${qty} ${short} · return in`, destName]);
    if (l.one_way_fee_cents) tape.push([`${qty} ${short} · one-way keg fee`, money(-orderLineCents(qty, l.one_way_fee_cents))]);
    if (reason === "damaged") tape.push([`−${qty} ${short} · loss · damaged`, "not sellable"]);
  }
  tape.push(["Credit memo (number assigned on save)", money(-creditCents)]);
  return {
    backTo: order ? docNo("ORD", order.order_no, "Order") : inv,
    backHref,
    title: refusedDeliveryId ? "Refused beer return" : "Beer return",
    refusedHref,
    qtyRefused: fromTicks(lines.reduce((total, line) => total + toTicks(line.qty_refused ?? 0), 0)),
    lines: lines.map((l) => {
      const shipped = Number(l.qty_shipped ?? 0);
      const maxReturning = Number(l.qty_returnable ?? shipped);
      const deposit = l.kind === "keg_deposit";
      const sources = l.sources?.map(source => {
        const shipped = -Number(source.qty);
        const maxReturning = Number(source.qty_returnable);
        return {
          id: source.id,
          label: `${source.lots?.code ?? "Untracked / legacy stock"} · shipped from ${source.bins?.name ?? "—"}`,
          shipped, maxReturning,
          step: source.package_type === "keg" && Number.isInteger(maxReturning) ? "1" : "0.01",
        };
      });
      const fractionalSource = sources?.some(source => source.step === "0.01");
      const original = deposit ? `deposit on ${shipped} kegs` : `shipped ${shipped}`;
      const refused = l.qty_refused ? ` · ${l.qty_refused} refused at delivery` : "";
      return {
        key: l.id,
        name: l.skus?.name ?? "Line",
        detail: `${original}${refused} · ${maxReturning} remaining to ${deposit ? "refund" : "return"}`,
        qty: Number(l.qty_returning),
        shipped,
        maxReturning,
        kind: l.kind ?? "sku",
        sources,
        step: deposit || (l.isKeg && Number.isInteger(maxReturning) && !fractionalSource) ? "1" : "0.01",
      };
    }),
    reasons: RETURN_REASONS.map(entry => entry.label),
    returnTo: returnToOptions.find(option => option.id === destinationId)?.label ?? destName,
    returnToId: destinationId,
    returnToOptions,
    reason: RETURN_REASONS.findIndex(entry => entry.id === reason),
    returningBeer,
    creditInfo: `Credited at the price on ${inv}, not today’s price group.`,
    tape: returningBeer && !reason && !refunding ? [] : tape,
    note: `${refusedDeliveryId ? "Refused beer only. Return accepted beer from the invoice. " : ""}Full-keg shells post Returned up to the customer's recorded holding for that pool and size; beer credit is unchanged. If a shell marked Lost is back in the bin but missing from its count, ask Admin or Warehouse to record Found.`,
  };
}
