// tests/repack-view.test.ts — toRepackView: the live Repack sheet derives the
// outbound leg from the parent's composition; nobody types both halves.
import { describe, expect, it } from "vitest";
import { REPACK_UNAVAILABLE, repackChildQuantity, soleRepackLot, toRepackView } from "@/lib/mgr/repack-view";

const base = { parent: "Hazy IPA · case · 24×16oz", unit: "case", location: "Warehouse · Walk-in", qty: "1" };

describe("toRepackView", () => {
  it("derives the child leg from composition and conserves the parent's bbl", () => {
    const model = toRepackView({ ...base, composition: { childLabel: "four-pack", quantity: 6, parentBbl: 0.096774 } });
    expect(model.tape[0]).toEqual(["−1 case · repack", "0.096774 bbl"]);
    expect(model.tape[1]).toEqual(["+6 four-pack · repack", "derived from the case total"]);
    expect(model.unavailable).toBeUndefined();
  });

  it("derives exact decimal children for both the submitted quantity and preview", () => {
    expect(repackChildQuantity(0.1, 6)).toBe(0.6);
    expect(repackChildQuantity(0.1, 1.5)).toBe(0.15);
    const model = toRepackView({ ...base, qty: "0.1", composition: { childLabel: "four-pack", quantity: 6, parentBbl: 0.096774 } });
    expect(model.tape[1][0]).toBe("+0.6 four-pack · repack");
    expect(model.unavailable).toBeUndefined();
    expect(repackChildQuantity(9999999999.99, 1)).toBe(9999999999.99);
    expect(repackChildQuantity(0.01, 0.333333)).toBeNull();
    expect(repackChildQuantity(9999999999.99, 0.999999)).toBeNull();
  });

  it("does not promise a conserving movement for an invalid parent quantity", () => {
    const model = toRepackView({ ...base, qty: "1.0001", composition: { childLabel: "four-pack", quantity: 6, parentBbl: 0.096774 } });
    expect(model.tape).toEqual([]);
    expect(model.preview).toBe("Enter a valid package quantity to preview this repack.");
  });

  it("withholds confirmation when the component quantity cannot fit the ledger", () => {
    for (const quantity of [0.333333, 1000000]) {
      const model = toRepackView({ ...base, qty: "999999.99", composition: { childLabel: "four-pack", quantity, parentBbl: 0.096774 } });
      expect(model.unavailable).toMatch(/component quantity/i);
    }
  });

  it("shows nothing to derive, and no refusal, before a parent is picked", () => {
    const model = toRepackView({ parent: "", unit: "", location: "", qty: "", composition: null });
    expect(model.tape).toEqual([]);
    expect(model.unavailable).toBeUndefined();
  });

  it("is unavailable when the parent has no single composition row", () => {
    const model = toRepackView({ ...base, composition: null });
    expect(model.unavailable).toBe(REPACK_UNAVAILABLE);
  });
});

describe("soleRepackLot", () => {
  const row = (lot: string | null, over: Partial<{ stock_id: string; bin_id: string }> = {}) =>
    ({ bin_id: "b1", kind: "sku" as const, stock_id: "case", lot_id: lot, keg_size: null, name: "case", unit: "case", lot_code: lot, qty: 5, ...over });

  it("picks the lot when the bin holds exactly one lot of the parent and no untracked stock", () => {
    expect(soleRepackLot([row("L1"), row("L2", { stock_id: "other" }), row("L3", { bin_id: "b2" })], "case", "b1")).toBe("L1");
  });
  it("leaves the choice empty with two lots, or a lot beside untracked stock, or nothing", () => {
    expect(soleRepackLot([row("L1"), row("L2")], "case", "b1")).toBe("");
    expect(soleRepackLot([row("L1"), row(null)], "case", "b1")).toBe("");
    expect(soleRepackLot([], "case", "b1")).toBe("");
  });
});
