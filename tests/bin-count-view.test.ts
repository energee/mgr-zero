// tests/bin-count-view.test.ts — the Count sheet for one bin: which bins it covers, and what a typed count sends.
import { expect, it } from "vitest";
import { binCountSaved, countedWeekly, toBinCount } from "@/lib/mgr/bin-count-view";
import type { BinMoveStock } from "@/lib/commands/inventory";

const beer = (over: Partial<BinMoveStock>): BinMoveStock => ({ bin_id: "cold", kind: "sku", stock_id: "pils", lot_id: null, keg_size: null, name: "Pils case", unit: "case", lot_code: null, qty: 10, ...over });
const stock = [beer({ lot_id: "l1", lot_code: "L-1" }), beer({ qty: 4 }), beer({ stock_id: "stout", name: "Stout case", qty: 6 }),
  beer({ kind: "material", stock_id: "malt" }), beer({ bin_id: "dry", stock_id: "other" })];
const today = "2026-12-31";

it("leaves the taproom's beer to Weekly count: its named bin, or every bin when none is named", () => {
  const cold = { id: "cold", for_taproom: false }, tap = { id: "tap", for_taproom: true };
  expect(countedWeekly(cold, [cold], false)).toBe(false);
  expect(countedWeekly(cold, [cold, tap], true)).toBe(false);
  expect(countedWeekly(tap, [cold, tap], true)).toBe(true);
  expect(countedWeekly(cold, [cold], true)).toBe(true);
});

it("lists this bin's beer only and sends the lines typed, zero included", () => {
  const sheet = toBinCount(stock, "cold", { "pils:l1:10": "8", "stout::6": "0" }, today);
  expect(sheet.lines.map(line => [line.name, line.detail])).toEqual([
    ["Pils case", "Lot L-1 · MGR has 10 · 2 fewer"], ["Pils case", "Untracked stock · MGR has 4 · not counted"], ["Stout case", "Untracked stock · MGR has 6 · 6 fewer"]]);
  expect(sheet.reason).toBeNull();
  expect(sheet.input).toEqual({ binId: "cold", countedOn: today, lines: [{ skuId: "pils", lotId: "l1", qtyBefore: 10, qty: 8 }, { skuId: "stout", lotId: null, qtyBefore: 6, qty: 0 }] });
  expect(toBinCount(stock, "cold", { "pils:l1:10": "12" }, "2026-12-30")).toMatchObject({ input: { countedOn: "2026-12-30" }, lines: [{ detail: "Lot L-1 · MGR has 10 · 2 more" }, {}, {}] });
  expect(toBinCount(stock, "cold", { "pils:l1:10": "10" }, today).lines[0].detail).toBe("Lot L-1 · MGR has 10 · matches");
});

it("holds the count until a whole number and a day are entered", () => {
  expect(toBinCount(stock, "cold", {}, today).reason).toBe("Still needed: a count for at least one beer.");
  expect(toBinCount(stock, "cold", { "stout::6": "5.5" }, today).reason).toBe("Still needed: a whole number for Stout case.");
  expect(toBinCount(stock, "cold", { "stout::6": "-1" }, today).reason).toMatch(/whole number/);
  expect(toBinCount(stock, "cold", { "stout::6": "5" }, "").reason).toBe("Still needed: a counted date.");
});

it("lists beer by name, then lot, however the stock was read", () => {
  const keys = (rows: typeof stock) => toBinCount(rows, "cold", {}, today).lines.map(line => line.key);
  const older = { ...stock.find(row => row.stock_id === "pils")!, lot_id: "l0", lot_code: "A-0" };
  const rows = [...stock, older];
  expect(keys(rows)).toEqual(keys([...rows].reverse()));
  expect(keys(rows)[0]).toBe("pils:l0:10");
});

it("blanks only the row whose stock moved while the sheet was open", () => {
  const counts = { "pils:l1:10": "8", "stout::6": "6" };
  const moved = stock.map(row => row.stock_id === "stout" ? { ...row, qty: 5 } : row);
  expect(toBinCount(moved, "cold", counts, today).lines.map(line => line.typed)).toEqual(["8", "", ""]);
});

it("marks a beer that cannot be counted now, in every lot, and sends nothing for it", () => {
  const reason = "Pils case is on a transfer that is not finished.";
  const sheet = toBinCount(stock, "cold", { "pils:l1:10": "8", "stout::6": "5" }, today, [{ sku_id: "pils", reason }]);
  expect(sheet.lines.map(line => [line.name, line.detail, line.blocked])).toEqual([
    ["Pils case", "Lot L-1 · MGR has 10", reason], ["Pils case", "Untracked stock · MGR has 4", reason], ["Stout case", "Untracked stock · MGR has 6 · 1 fewer", undefined]]);
  expect(sheet.input.lines).toEqual([{ skuId: "stout", lotId: null, qtyBefore: 6, qty: 5 }]);
  expect(toBinCount(stock, "cold", { "pils:l1:10": "8.5" }, today, [{ sku_id: "pils", reason }]).reason).toBe("Still needed: a count for at least one beer.");
});

it("says how many lines changed stock", () => {
  expect(binCountSaved({ counted: 3, adjusted: 2 })).toBe("Count recorded: 3 lines, 2 changed stock");
  expect(binCountSaved({ counted: 1, adjusted: 0 })).toBe("Count recorded: 1 line, all matched");
});
