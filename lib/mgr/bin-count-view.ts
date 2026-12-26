// lib/mgr/bin-count-view.ts — the Count sheet for the beer in one bin (record_bin_count): which bins it covers,
// its lines from get_bin_move_stock, and the input a typed count sends.
import type { BinMoveStock } from "@/lib/commands/inventory";
import { binStockIdentity } from "./location-bins-view";
import { plural } from "./plural";
import { isNumber } from "./quantity-input";
import { submitReason } from "./submit-reason";

type Bin = { id: string; for_taproom: boolean };

/** Weekly count owns the taproom's beer: its named bin, or every bin at a taproom that names none. */
export function countedWeekly(bin: Bin, bins: Bin[], taproom: boolean): boolean {
  return taproom && (bin.for_taproom || !bins.some(other => other.for_taproom));
}

/** Names the quantity a count was typed against, so a row whose stock moves reads blank and is counted again. */
const countKey = (row: BinMoveStock) => `${row.stock_id}:${row.lot_id ?? ""}:${row.qty}`;

/** `counts` holds what was typed, by each line's `key`. A blank line is not counted and is not sent. `day` is Counted on. */
export function toBinCount(stock: BinMoveStock[], binId: string, counts: Record<string, string>, day: string, today: string) {
  const inBin = stock.filter(row => row.bin_id === binId && row.kind === "sku")
    .sort((a, b) => a.name.localeCompare(b.name) || binStockIdentity(a).localeCompare(binStockIdentity(b)));
  const beer = inBin.map(row => {
    const typed = counts[countKey(row)] ?? "";
    return { row, typed, qty: Number(typed), valid: isNumber(typed) && Number.isInteger(Number(typed)) && Number(typed) >= 0 };
  });
  const counted = beer.filter(line => line.typed !== "");
  const wrong = counted.filter(line => !line.valid);
  return {
    lines: beer.map(({ row, typed, qty, valid }) => ({
      key: countKey(row), name: row.name, unit: row.unit, typed,
      detail: `${binStockIdentity(row)} · MGR has ${row.qty} · ${valid ? differenceText(qty - row.qty) : "not counted"}`,
    })),
    reason: submitReason([
      ...(counted.length ? wrong.map(line => `a whole number for ${line.row.name}`) : ["a count for at least one beer"]),
      ...(day ? [] : ["a counted date"]),
    ]),
    input: {
      binId, ...(day !== today && { countedOn: day }),
      lines: counted.map(({ row, qty }) => ({ skuId: row.stock_id, lotId: row.lot_id, qtyBefore: Number(row.qty), qty })),
    },
  };
}

function differenceText(difference: number): string {
  if (difference === 0) return "matches";
  return `${Math.abs(difference).toLocaleString("en-US")} ${difference > 0 ? "more" : "fewer"}`;
}

/** The toast after a count saves. Matching lines change nothing on the page, so this is the only sign of them. */
export function binCountSaved({ counted, adjusted }: { counted: number; adjusted: number }): string {
  return `Count recorded: ${plural(counted, "line")}, ${adjusted ? `${adjusted} changed stock` : "all matched"}`;
}
