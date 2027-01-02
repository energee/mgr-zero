// lib/replenishment-form.ts — the pure rules behind the Replenishment page's
// forms: what Set taproom par / Set standing allocation and Create
// replenishment order still need, which order lines are sent, and what they
// would leave short.
import { lineShortage } from "@/lib/mgr/confirm-order-view";
import { hasAtMostTwoDecimals, numberNotationError } from "@/lib/mgr/quantity-input";
import type { ReplenishmentStock } from "@/lib/mgr/replenishment-view";
import { submitReason } from "@/lib/mgr/submit-reason";

/** What set_taproom_par, set_standing_allocation and their numeric(12,2) columns accept. */
export function replenishmentQuantityError(qty: string): string | undefined {
  const notation = numberNotationError(qty);
  if (notation) return notation;
  const value = Number(qty);
  if (!qty.trim() || !Number.isFinite(value) || value < 0) return "Enter a quantity of zero or more.";
  if (value > 9999999999.99) return "Enter a quantity no greater than 9,999,999,999.99.";
  if (!hasAtMostTwoDecimals(value)) return "Enter at most two decimal places.";
}

/** Par and standing allocation need a SKU and a finite quantity of zero or
 *  more. Empty input must not silently become zero and release a reservation. */
export function replenishmentQuantityReason(skuId: string, qty: string): string | null {
  const missing: string[] = [];
  if (!skuId) missing.push("a SKU");
  if (replenishmentQuantityError(qty)) missing.push("a quantity of zero or more, with at most two decimal places");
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

/** What the order would leave short, or null. It names each beer the source holds less of than its line
 *  (`atSource`), then each other beer that would be promised beyond what is available. Only a warning:
 *  an order may be placed ahead of a packaging run. */
export function replenishmentShortage(
  lines: ReturnType<typeof replenishmentLines>,
  suggestions: readonly { skuId: string; sku: string }[],
  stock: ReplenishmentStock[] | undefined,
  source: { id: string; name: string } | undefined,
): { atSource: boolean; note: string } | null {
  if (!stock || !source) return null;
  const short: string[] = [], oversold: string[] = [];
  for (const { skuId, qty } of lines) {
    const name = suggestions.find(s => s.skuId === skuId)?.sku ?? skuId;
    const held = stock.find(row => row.skuId === skuId);
    // No entry means the source has none.
    const there = held?.elsewhere.find(row => row.locationId === source.id)?.qty ?? 0;
    const over = lineShortage(qty, there, held?.available);
    if (over.short) short.push(`${name} (${there} there)`);
    else if (over.oversold) oversold.push(name);
  }
  const note = [
    ...(short.length ? [`Short at ${source.name}: ${short.join(", ")}.`] : []),
    ...(oversold.length ? [`This promises more than is available for ${oversold.join(", ")}.`] : []),
  ].join(" ");
  return note ? { atSource: short.length > 0, note } : null;
}
