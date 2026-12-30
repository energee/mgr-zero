// tests/contract-units.test.ts — #465: contract balances (received, on order,
// available) are in PURCHASE units, so the Contract sheet must label them with
// the material's purchase unit, never its base unit. #1494: an end date
// before the start date is refused in the sheet and by the command.
import { describe, expect, it } from "vitest";
import { contractBalanceFields, contractDateError, contractMaterialOptions, contractPurchaseUnit, contractSubmitReason, initialContractVendor } from "../lib/mgr/contract-view";
import { getCommandDefinition } from "@/lib/commands/registry";
import "@/lib/commands/all";

describe("contract balance labels (#465)", () => {
  it("labels received / on order / available with the purchase unit", () => {
    expect(contractBalanceFields({ qty_received: 10, qty_on_order: 5, qty_available: 25, purchase_uom: "bag" })).toEqual({
      received: "10 bag · read-only",
      onOrder: "5 bag · read-only",
      available: "25 bag",
    });
  });

  it("leaves fields blank for a new contract and omits a missing unit", () => {
    expect(contractBalanceFields(undefined)).toEqual({ received: "", onOrder: "", available: "" });
    expect(contractBalanceFields({ qty_received: 3, qty_on_order: 0, qty_available: 7 })).toEqual({
      received: "3 · read-only", onOrder: "0 · read-only", available: "7",
    });
  });
});

describe("contract material choices", () => {
  const active = [{ id: "a", name: "Pale malt" }];
  const saved = { material_id: "b", material_name: "Roast malt" };

  it("keeps the inactive selection on its own contract, not on new contracts", () => {
    expect(contractMaterialOptions(saved, active)).toEqual([
      { id: "a", label: "Pale malt" }, { id: "b", label: "Roast malt · inactive" },
    ]);
    expect(contractMaterialOptions(undefined, active)).toEqual([{ id: "a", label: "Pale malt" }]);
    expect(contractMaterialOptions(saved, [])).toEqual([{ id: "b", label: "Roast malt · inactive" }]);
  });

  it("does not duplicate or mark an active selection inactive", () => {
    expect(contractMaterialOptions({ material_id: "a", material_name: "Pale malt" }, active))
      .toEqual([{ id: "a", label: "Pale malt" }]);
  });
});

describe("selected contract purchase unit", () => {
  const active = [{ id: "hop", purchase_uom: "each", pack_name: "box" as const }, { id: "malt", purchase_uom: "lb" }];
  const saved = { material_id: "inactive", purchase_uom: "each", pack_name: "bag" as const };

  it("uses the selected active material and its sold-by word", () => {
    expect(contractPurchaseUnit("hop", active, saved)).toBe("boxes");
    expect(contractPurchaseUnit("malt", active, saved)).toBe("lb");
  });

  it("keeps an inactive saved material's unit, never for a different selection", () => {
    expect(contractPurchaseUnit("inactive", active, saved)).toBe("bags");
    expect(contractPurchaseUnit("other", active, saved)).toBeUndefined();
    expect(contractPurchaseUnit("", active, saved)).toBeUndefined();
    expect(contractPurchaseUnit("hop", active)).toBe("boxes");
  });

  it("names saved balance amounts by the same purchase pack word", () => {
    expect(contractBalanceFields({ qty_received: 2, qty_on_order: 1, qty_available: 7, purchase_uom: "each", pack_name: "box" })).toEqual({
      received: "2 boxes · read-only", onOrder: "1 boxes · read-only", available: "7 boxes",
    });
  });
});

describe("contract vendor default", () => {
  it("selects a vendor only when a new contract has exactly one choice", () => {
    expect(initialContractVendor(undefined, [])).toBe("");
    expect(initialContractVendor(undefined, [{ id: "only" }])).toBe("only");
    expect(initialContractVendor(undefined, [{ id: "first" }, { id: "second" }])).toBe("");
  });

  it("keeps an edited contract's vendor even when the available options differ", () => {
    expect(initialContractVendor({ vendor_id: "saved" }, [{ id: "other" }])).toBe("saved");
    expect(initialContractVendor({ vendor_id: "saved" }, [])).toBe("saved");
  });
});

describe("contract date order (#1494)", () => {
  const filled = { vendorId: "v", materialId: "m", quantity: "10", unitCost: "" };

  it("names an end date before the start date, inline and as the save reason", () => {
    expect(contractDateError("2026-10-20", "2026-10-10")).toBe("Enter an end date on or after the start date.");
    expect(contractSubmitReason({ ...filled, starts: "2026-10-20", ends: "2026-10-10" })).toBe("Still needed: an end date on or after the start date.");
  });

  it("accepts equal dates or a blank date", () => {
    for (const [starts, ends] of [["2026-10-20", "2026-10-20"], ["2026-10-20", ""], ["", "2026-10-10"], ["", ""]]) {
      expect(contractDateError(starts, ends)).toBeUndefined();
      expect(contractSubmitReason({ ...filled, starts, ends })).toBeNull();
    }
  });

  it("the command refuses an end date before the start date for API callers", () => {
    const input = getCommandDefinition("upsert_material_contract")!.input;
    const base = { vendorId: crypto.randomUUID(), materialId: crypto.randomUUID(), qtyCommitted: 1.5 };
    const refused = input.safeParse({ ...base, startsOn: "2026-10-20", endsOn: "2026-10-10" });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map(issue => issue.path)).toEqual([["endsOn"]]);
    expect(input.safeParse({ ...base, startsOn: "2026-10-20", endsOn: "2026-10-20" }).success).toBe(true);
    expect(input.safeParse({ ...base, endsOn: "2026-10-10" }).success).toBe(true);
  });
});
