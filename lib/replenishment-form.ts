// lib/replenishment-form.ts — the pure rules behind the Replenishment page's
// forms: what Set taproom par / Set standing allocation and Create
// replenishment order still need, and which order lines are sent.
import { hasAtMostTwoDecimals, numberNotationError } from "@/lib/mgr/quantity-input";
import { submitReason } from "@/lib/mgr/submit-reason";

/** Matches the quantity columns' numeric(12,2) range, without banning the
 * command's fractional inputs: storage rounds them to two decimal places. */
export function replenishmentQuantityError(qty: string): string | undefined {
  const notation = numberNotationError(qty);
  if (notation) return notation;
  const value = Number(qty);
  if (!qty.trim() || !Number.isFinite(value) || value < 0) return "Enter a quantity of zero or more.";
  if (value > 9999999999.99) return "Enter a quantity no greater than 9,999,999,999.99.";
}

/** Par and standing allocation need a SKU and a finite quantity of zero or
 *  more. Empty input must not silently become zero and release a reservation. */
export function replenishmentQuantityReason(skuId: string, qty: string): string | null {
  const missing: string[] = [];
  if (!skuId) missing.push("a SKU");
  if (replenishmentQuantityError(qty)) missing.push("a quantity of zero or more");
  return submitReason(missing);
}

/** A replenishment order needs a source location and at least one positive line.
 *  The command refuses a line with more than two decimals. */
export function replenishReason(fromLocationId: string, lines: ReturnType<typeof replenishmentLines>): string | null {
  const missing: string[] = [];
  if (!fromLocationId) missing.push("a location to send from");
  if (lines.length === 0) missing.push("a transfer quantity above zero");
  if (!lines.every(line => hasAtMostTwoDecimals(line.qty))) missing.push("transfer quantities with at most two decimal places");
  return submitReason(missing);
}

/** The order's lines: only positive quantities. Blank or zero rows are left
 * out, so an all-zero table has nothing to submit rather than an empty `lines`
 * the command refuses (#447). */
export function replenishmentLines(suggestions: readonly { skuId: string }[], qtys: Record<string, string>) {
  return suggestions
    .filter((s) => Number(qtys[s.skuId] ?? 0) > 0)
    .map((s) => ({ skuId: s.skuId, qty: Number(qtys[s.skuId]) }));
}
