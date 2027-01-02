// tests/form-feedback.test.ts — the three shared form-feedback primitives:
// a withheld submit names what is missing (#1122, #1128), an empty picker says
// where to add the record (#1123), and a bad value is marked at its field
// (#1121). Pure reason builders first, then the shared controls' aria wiring.
import { ReplenishmentQuantityView } from "@/components/mgr/views/replenishment-quantity";
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { E } from "@/components/mgr/e";
import { submitReason } from "@/lib/mgr/submit-reason";
import { draftLineErrors, orderFormReadiness, orderLineError, orderLineErrors } from "@/lib/order-form-rules";
import { scheduleBatchReason } from "@/lib/mgr/schedule-batch-view";
import { newPoReason, poLineErrors } from "@/lib/mgr/new-po-view";
import { checkedTransferLines, emptyKegOptions, linesForLocation, newTransferReason, transferDraftLines, transferLineError, transferPayloadLines } from "@/lib/mgr/new-transfer-view";
import { withoutLine } from "@/lib/mgr/touched-lines";
import { PrintButton } from "@/app/(app)/pick/print-button";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { NewTransferView } from "@/components/mgr/views/new-transfer";
import { NewPoForm } from "@/app/(app)/purchase-orders/new-po-form";
import { BreweryProvider } from "@/lib/brewery-provider";
import { ReplenishForm } from "@/app/(app)/replenishment/replenish-form";
import { RepackView } from "@/components/mgr/views/repack";
import { repackCase } from "./fixtures/packaging";
import { NewOrderView } from "@/components/mgr/views/new-order";
import { newOrderDraft } from "./fixtures/orders";
import { routeReason } from "@/lib/mgr/route-view";
import { repackReason } from "@/lib/mgr/repack-view";
import { replenishmentQuantityReason, replenishReason } from "@/lib/replenishment-form";
import { pickSheetPrintReason } from "@/lib/mgr/pick-sheet-view";
import { vesselCapacityError, vesselReason } from "@/lib/mgr/vessel-detail-view";
import { VesselDetailView } from "@/components/mgr/views/vessel-detail";
import { VesselForm } from "@/app/(app)/batches/vessel-form";
import { vesselFv3 } from "./fixtures/production";
import { ContractView } from "@/components/mgr/views/contract";
import { contractEdit } from "./fixtures/purchasing";
import { prepReason, timelineReason, type BrewIngredient, type BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";
import { packagingCloseReason } from "@/lib/mgr/close-packaging-run-view";
import { kegEventReason } from "@/lib/mgr/keg-fleet-view";
import { additionReason, mashStepReason, stageReason } from "@/lib/mgr/recipe-process-view";
import { defaultShipAllocations, shipmentSourceNeeds, type ShippingSnapshot } from "@/app/(app)/orders/[id]/ship-form";
import { defaultRefusedEntries, refusedReturnReason } from "@/components/mgr/views/refused-return";
import { vendorReason } from "@/lib/mgr/vendor-view";

// The live forms render without a router or a command round trip.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandAction: () => ({ busy: false, succeeded: null, error: null, fieldErrors: {}, run: () => {} }),
  useCommandForm: () => ({ open: true, setOpen: () => {}, submit: () => {}, submitting: false, error: null, fieldErrors: {} }),
}));

const html = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));

it("changing PO vendors replaces contract prices, clears unmatched ones and keeps overrides", () => {
  const vendors = ["old", "new"].map(id => ({ id, name: id, lead_time_days: null }));
  const materials = ["malt", "hops"].map(id => ({ id, name: id, purchase_uom: "lb", purchase_uom_factor: 1, lot_tracked: false, default_vendor_id: null, purchase_unit_cost_cents: null, label: false }));
  const contract = { id: "old-malt", vendor_id: "old", material_id: "malt", starts_on: null, ends_on: null, unit_cost_cents: 200, contract_no: null, qty_available: 100 };
  const contracts = [contract, { ...contract, id: "old-hops", material_id: "hops" }, { ...contract, id: "new-malt", vendor_id: "new", unit_cost_cents: 300 }];
  const line = { materialId: "malt", cost: "2.00", qty: "10", lot: "" };
  const draft = { id: "po", title: "Edit PO", vendorId: "old", expectedOn: "", lines: [line, { ...line, materialId: "hops" }, { ...line, cost: "4.00" }] };
  function ChangeVendor() {
    const form = NewPoForm({ vendors, materials, contracts, today: "2026-10-23", draft });
    const { model, controls } = form.props.children.props;
    if (model.vendor === "old") controls.vendor("new");
    return form;
  }
  const markup = html(createElement(BreweryProvider, { id: "brewery", actorId: "actor" }, createElement(ChangeVendor)));
  expect(markup).toContain("Line total $30.00");
  expect(markup).toContain("Line total $40.00");
  expect(markup).not.toContain("Line total $20.00");
  expect(markup).not.toContain("PO total");
});

describe("submitReason", () => {
  it("names what is missing as one sentence, or null when nothing is", () => {
    expect(submitReason([])).toBeNull();
    expect(submitReason(["a vendor"])).toBe("Still needed: a vendor.");
    expect(submitReason(["a vendor", "a quantity"])).toBe("Still needed: a vendor and a quantity.");
  });

  it("is the conjunction the order hint already used", () => {
    const hint = orderFormReadiness({ kind: "wholesale", canCreateCustomer: true, customerId: "", shipToId: "", fromLocationId: "", toLocationId: "", lines: [], catalog: { customers: 0, locations: 0, skus: 0 } }).hint;
    expect(hint).toBe("Before creating an order, add a customer, a location, and a SKU.");
  });
});

describe("per-form reasons", () => {
  it("Schedule batch needs a date and planned barrels above zero", () => {
    expect(scheduleBatchReason({ date: "", plannedBbl: "" })).toBe("Still needed: a date and planned barrels above zero.");
    expect(scheduleBatchReason({ date: "2026-10-22", plannedBbl: "-1" })).toBe("Still needed: planned barrels above zero.");
    expect(scheduleBatchReason({ date: "2026-10-22", plannedBbl: "1.5" })).toBeNull();
  });

  it("New PO needs a vendor and, on each line, a material, a quantity above zero and no negative cost", () => {
    expect(newPoReason({ vendor: "", lines: [{ materialId: "", qty: "", cost: "" }] }))
      .toBe("Still needed: a vendor, a material on each line, and a quantity above zero on each line.");
    expect(newPoReason({ vendor: "v", lines: [{ materialId: "m", qty: "0.5", cost: "" }] })).toBeNull();
    expect(newPoReason({ vendor: "v", lines: [{ materialId: "m", qty: "4", cost: "-3" }] })).toBe("Still needed: a unit cost from $0 to $21,474,836.47, with at most six decimal places.");
  });

  it("New PO marks a bad quantity or cost on its own field, never a blank one", () => {
    expect(poLineErrors({ qty: "", cost: "" })).toEqual({});
    expect(poLineErrors({ qty: "-4", cost: "-3" })).toEqual({ qty: "Enter a quantity above zero.", cost: "Enter a cost of zero or more." });
    expect(poLineErrors({ qty: 0.5, cost: "0" })).toEqual({});
  });

  it("New transfer needs both ends and a complete line, and refuses an entered line it cannot send", () => {
    const ends = { fromId: "a", toId: "b", fromBinId: "a1", toBinId: "b1" };
    expect(newTransferReason({ fromId: "", toId: "", fromBinId: "", toBinId: "", lines: [{ skuId: "", qty: "" }] }))
      .toBe("Still needed: a From location, a To location, and a SKU with a quantity above zero (at most two decimals) on each line.");
    // The form picks a location's first bin, so a missing bin means the location has none.
    expect(newTransferReason({ ...ends, toBinId: "", lines: [{ skuId: "s", qty: "2" }] })).toBe("Still needed: a To location that has a bin.");
    expect(newTransferReason({ ...ends, toId: "a", lines: [{ skuId: "s", qty: "2" }] })).toBe("Still needed: a To location other than the From location.");
    expect(newTransferReason({ ...ends, lines: [{ skuId: "s", qty: "2" }, { skuId: "", qty: "" }] })).toBeNull();
    // A typed line that cannot be sent blocks the save instead of being dropped (#1121).
    expect(newTransferReason({ ...ends, lines: [{ skuId: "s", qty: "2" }, { skuId: "t", qty: "-2" }] })).toBe("Still needed: a SKU with a quantity above zero (at most two decimals) on each line.");
  });

  it("the transfer payload keeps every entered line, even one that cannot be sent, and drops only blank spare rows", () => {
    expect(transferPayloadLines([{ skuId: "s", qty: "2" }, { skuId: "", qty: "" }, { skuId: "t", qty: "-2" }], "a1", "b1")).toEqual([
      { skuId: "s", qty: 2, fromBinId: "a1", toBinId: "b1" },
      { skuId: "t", qty: -2, fromBinId: "a1", toBinId: "b1" },
    ]);
  });

  it("a transfer line can be empty kegs the From location holds, up to what the From bin has (#2705)", () => {
    const kegs = { pool_id: "p", pool_name: "Owned", keg_size: "half_bbl", location_id: "tap", bin_id: "cooler", bin_name: "Cooler", qty: 12 };
    const stock = [kegs, { ...kegs, bin_id: "dry", bin_name: "Dry", qty: 3 }, { ...kegs, bin_id: "wh", location_id: "warehouse", qty: 20 }, { ...kegs, keg_size: "sixth_bbl", qty: 0 }];
    const [option, ...others] = emptyKegOptions(stock, "tap");
    expect(option.label).toBe("Empty kegs · Owned ½ bbl · 12 in Cooler, 3 in Dry");
    expect(others).toEqual([]);
    expect(transferPayloadLines([{ skuId: option.id, qty: "3" }], "dry", "b1")).toEqual([{ kegPoolId: "p", kegSize: "half_bbl", qty: 3, fromBinId: "dry", toBinId: "b1" }]);

    const beer = { id: "sku-id", label: "Pils", whole: "kegs" as const };
    const check = (bin: string, ...quantities: string[]) => checkedTransferLines(quantities.map(qty => ({ skuId: option.id, qty })), [beer], stock, bin);
    const errors = (lines: ReturnType<typeof check>) => lines.map((line, index) => transferLineError(line, index, lines.length).qty);
    expect(errors(check("dry", "3"))).toEqual([undefined]);
    expect(errors(check("dry", "1.5"))).toEqual(["Line 1: Enter whole kegs."]);
    expect(errors(check("dry", "4"))).toEqual(["Line 1: the From bin holds 3 of these kegs. Enter fewer, or choose another From bin."]);
    expect(errors(check("walk-in", "1"))[0]).toContain("holds 0 of these kegs");
    // Two lines of the same kegs draw on the same bin.
    expect(errors(check("dry", "2", "1"))).toEqual([undefined, undefined]);
    expect(errors(check("dry", "2", "2")).every(error => error?.includes("holds 3 of these kegs"))).toBe(true);

    const lines = checkedTransferLines([{ skuId: "sku-id", qty: "2" }, { skuId: option.id, qty: "3" }], [beer], stock, "dry");
    expect(transferDraftLines(lines, [beer, option], new Map([["sku-id", 5]]), "Dry")).toEqual([
      { sku: "sku-id", title: "Pils", qty: "2", whole: "kegs", stockNote: "5 on hand in Dry" },
      { sku: option.id, title: option.label, qty: "3", whole: "kegs", emptyKegs: { held: 3, asked: 3 } },
    ]);
    const entered = [{ skuId: "sku-id", qty: "2" }, { skuId: option.id, qty: "3" }];
    expect(linesForLocation(entered, stock, "warehouse")).toEqual(entered);
    expect(linesForLocation(entered, stock, "elsewhere")).toEqual([entered[0], { skuId: "", qty: "3" }]);
    const ends = { fromId: "tap", toId: "warehouse", fromBinId: "dry", toBinId: "b1" };
    expect(newTransferReason({ ...ends, lines })).toBeNull();
    const refused = [check("dry", "4"), check("dry", "1.5"), check("dry", "2", "2"), checkedTransferLines([{ skuId: "sku-id", qty: "1.5" }], [beer], stock, "dry")];
    for (const lines of refused) expect(newTransferReason({ ...ends, lines })).toBe("Still needed: whole kegs, and no more empty kegs than the From bin holds.");
  });

  it("each order or transfer line marks the field that is wrong: the SKU, the quantity, or both", () => {
    expect(orderLineError({ skuId: "s", qty: "2" }, 0, 3)).toEqual({});
    expect(orderLineError({ skuId: "", qty: "" }, 2, 3)).toEqual({});
    for (const qty of ["", "0", "-2", "not a number", "1e3", "99999999999"]) {
      expect(orderLineError({ skuId: "s", qty }, 1, 3)).toEqual({ qty: expect.any(String) });
    }
    expect(orderLineError({ skuId: "", qty: "2" }, 1, 3)).toEqual({ sku: expect.any(String) });
    expect(orderLineError({ skuId: "", qty: "-2" }, 0, 1)).toEqual({ sku: expect.any(String), qty: expect.any(String) });
    expect(orderLineErrors([{ skuId: "s", qty: "2" }, { skuId: "", qty: "" }])).toEqual([]);
    expect(orderLineErrors([{ skuId: "s", qty: "2" }, { skuId: "t", qty: "-2" }])).toHaveLength(1);
    expect(orderLineErrors([{ skuId: "s", qty: "2" }, { skuId: "", qty: "-2" }])).toHaveLength(2);
  });

  it("New order names what Save draft still needs", () => {
    const base = { kind: "wholesale" as const, customerId: "c", shipToId: "st", fromLocationId: "l", toLocationId: "", lines: [{ skuId: "s", qty: "2" }], availableSkuIds: ["s"], catalog: { customers: 1, locations: 1, skus: 1 } };
    expect(orderFormReadiness(base)).toEqual({ submittable: true, reason: null, hint: null, goTo: [] });
    expect(orderFormReadiness({ ...base, customerId: "", shipToId: "", fromLocationId: "", lines: [{ skuId: "", qty: "" }] }).reason)
      .toBe("Still needed: a customer, a source location, and a SKU with a quantity above zero (at most two decimals) on each line.");
    expect(orderFormReadiness({ ...base, shipToId: "" }).reason).toBe("Still needed: a ship-to.");
    expect(orderFormReadiness({ ...base, kind: "taproom_transfer" }).reason).toBe("Still needed: a destination location.");
    expect(orderFormReadiness({ ...base, lines: [{ skuId: "gone", qty: "2" }] })).toMatchObject({ submittable: false, reason: "Still needed: an available SKU on each line." });
  });

  it("Edit draft marks the SKU or the quantity of each line it cannot save", () => {
    for (const qty of ["0.01", "1.5", "9999999999.99"]) {
      expect(draftLineErrors([{ skuId: "a", qty }], ["a"])).toEqual([{}]);
    }
    for (const qty of ["", "0", "0.001", "-2", "not a number", "1e3", "99999999999"]) {
      expect(draftLineErrors([{ skuId: "a", qty }], ["a"])).toEqual([{ qty: expect.any(String) }]);
    }
    expect(draftLineErrors([{ skuId: "gone", qty: "2" }], ["a"])).toEqual([{ sku: expect.any(String) }]);
    expect(draftLineErrors([{ skuId: "gone", qty: "0" }], ["a"])).toEqual([{ sku: expect.any(String), qty: expect.any(String) }]);
    expect(draftLineErrors([{ skuId: "a", qty: "2" }, { skuId: "a", qty: "3" }], ["a"]))
      .toEqual([{}, { sku: expect.any(String) }]);
  });

  it("a removed line takes its touched mark with it, and later lines move up", () => {
    expect([...withoutLine(new Set([0, 1, 3]), 1)]).toEqual([0, 2]);
  });

  it("Route needs a delivery date and a stop", () => {
    expect(routeReason({ date: "", selection: {} })).toBe("Still needed: a delivery date and a stop.");
    expect(routeReason({ date: "2026-10-22", selection: { o: 1 } })).toBeNull();
  });

  it("Repack needs a SKU to break, a location, a bin and a quantity above zero", () => {
    expect(repackReason({ parentSkuId: "", locationId: "", binId: "", qty: "" })).toBe("Still needed: a SKU to break, a location, a bin, and a quantity above zero.");
    expect(repackReason({ parentSkuId: "p", locationId: "l", binId: "b", qty: "2" })).toBeNull();
  });

  it("par and standing allocation need a SKU and a quantity of zero or more", () => {
    expect(replenishmentQuantityReason("sku", "0")).toBeNull();
    expect(replenishmentQuantityReason("sku", "2.5")).toBeNull();
    for (const qty of ["", " ", "-1", "NaN", "Infinity"]) expect(replenishmentQuantityReason("sku", qty)).toBe("Still needed: a quantity of zero or more, with at most two decimal places.");
    expect(replenishmentQuantityReason("", "1")).toBe("Still needed: a SKU.");
  });

  it("a replenishment order needs a source location and a positive line", () => {
    expect(replenishReason("", [])).toBe("Still needed: a location to send from and a transfer quantity above zero.");
    expect(replenishReason("w", [{ skuId: "s", qty: 1 }])).toBeNull();
    expect(replenishReason("w", [{ skuId: "s", qty: 1.25 }])).toBeNull();
    expect(replenishReason("w", [{ skuId: "s", qty: 1 }, { skuId: "t", qty: 1.234 }])).toBe("Still needed: transfer quantities with at most two decimal places.");
  });

  it("Save vessel needs a name and a capacity above zero (#1116)", () => {
    expect(vesselReason({ name: " ", capacity: "" })).toBe("Still needed: a name and a valid capacity.");
    expect(vesselReason({ name: "FV9", capacity: "0" })).toBe("Still needed: a valid capacity.");
    expect(vesselReason({ name: "FV9", capacity: "15.5" })).toBeNull();
  });

  it("Save vessel on a saved vessel needs a change to one of its facts", () => {
    const saved = { name: "FV9", type: "Fermenter", capacity: "15.5" };
    expect(vesselReason(saved, saved)).toBe("Still needed: a change to the vessel.");
    // The same capacity typed another way is no change.
    expect(vesselReason({ ...saved, capacity: "15.50" }, saved)).toBe("Still needed: a change to the vessel.");
    for (const change of [{ name: "FV10" }, { type: "Brite" }, { capacity: "20" }]) expect(vesselReason({ ...saved, ...change }, saved)).toBeNull();
    // What is missing is named before an unchanged form.
    expect(vesselReason({ ...saved, name: "" }, saved)).toBe("Still needed: a name.");
  });

  it("Vessel capacity marks a typed value that is not above zero, never a blank one (#1116)", () => {
    expect(vesselCapacityError("")).toBeUndefined();
    for (const capacity of ["0", "-2", "0.0001"]) expect(vesselCapacityError(capacity)).toBe("Capacity must be at least 0.001 bbl.");
    expect(vesselCapacityError("abc")).toBe("Enter a valid capacity in bbl.");
    expect(vesselCapacityError("0.5")).toBeUndefined();
  });

  it("Pick sheet print is withheld while the sheet is empty (#1128)", () => {
    expect(pickSheetPrintReason({ groups: [], empty: { title: "Nothing confirmed to pick" } })).toBe("Nothing to print yet.");
    expect(pickSheetPrintReason({ groups: [{ key: "d", title: "d", rows: [], totals: [] }] })).toBeNull();
  });

  const malt: BrewIngredient = { key: "m", name: "Pils malt", materialId: "malt", stage: "mash", plan: 100, unit: "lb", packSize: 1, source: null, packs: "100", loose: "0" };
  const sourcedMalt: BrewIngredient = { ...malt, source: { materialId: "malt", locationId: "l", binId: "b", lotId: null, lot: null, bin: "Malt room / A1" } };
  const maltStock = { material_id: "malt", material_name: "Pils malt", unit: "lb", location_id: "l", location_name: "Malt room", bin_id: "b", bin_name: "A1", lot_id: null, lot_code: null, qty: 300 };

  it("Done pulling names the ingredient without a source or with a bad amount (#1122)", () => {
    const prep = { title: "B1", vesselId: "", vessels: [], ingredients: [malt], later: [] };
    expect(prepReason(prep)).toBe("Still needed: a source for Pils malt.");
    expect(prepReason({ ...prep, ingredients: [{ ...sourcedMalt, packs: "-1" }] })).toBe("Still needed: pulled amounts of zero or more for Pils malt.");
    expect(prepReason({ ...prep, ingredients: [sourcedMalt] })).toBeNull();
  });

  it("Record brew day names unconfirmed and unsourced rows, the stock, the empty confirmation and the knockout fields (#1122)", () => {
    const timeline: BrewTimelineViewModel = {
      startingGravity: { text: "", unit: "plato" },
      title: "B1", ingredients: [{ ...sourcedMalt, confirmed: true }], targets: {}, later: [], process: {}, sources: [maltStock],
      vesselId: "fv1", vessels: [{ id: "fv1", name: "FV1", kind: "fermenter", capacity_bbl: 20 }], initialBbl: "10", brewedOn: "2026-10-25",
    };
    expect(timelineReason(timeline)).toBeNull();
    expect(timelineReason({ ...timeline, ingredients: [{ ...malt, confirmed: true }] })).toBe("Still needed: a source for Pils malt.");
    expect(timelineReason({ ...timeline, ingredients: [sourcedMalt] })).toBe("Still needed: every ingredient confirmed.");
    expect(timelineReason({ ...timeline, sources: [{ ...maltStock, qty: 50 }] })).toBe("Still needed: a smaller pull or another source for Pils malt.");
    expect(timelineReason({ ...timeline, ingredients: [] })).toBe("Still needed: a pulled ingredient or Confirm no ingredients used.");
    expect(timelineReason({ ...timeline, ingredients: [], confirmEmpty: true })).toBeNull();
    expect(timelineReason({ ...timeline, vesselId: "", initialBbl: "0", brewedOn: "" }))
      .toBe("Still needed: a knockout vessel, knockout barrels above zero, and a brew date.");
  });

  it("Close packaging run names every missing field and the material actuals (#1122)", () => {
    const plan = { revision: "r", planned: [], sources: [], materials: [], lots: [] };
    const output = { id: "a", name: "Hazy case", planned: 60, recorded: null, qty: "60" };
    const filled = { bblDrawn: "3.5", outputs: [output], lotCode: "L1", packagedOn: "2026-10-25", bestBy: "", locationId: "loc", binId: "bin", locations: [], bins: [], plan, actuals: [] };
    expect(packagingCloseReason(filled)).toBeNull();
    expect(packagingCloseReason({ ...filled, bblDrawn: "", outputs: [{ ...output, qty: "" }], lotCode: " ", packagedOn: "", locationId: "", binId: "" }))
      .toBe("Still needed: barrels drawn above zero, an actual count for every output, a lot code, a packaged-on date, a finished goods location, and a finished goods bin.");
    const planned = { ...plan, planned: [{ materialId: "cans", name: "Cans", unit: "each", lotTracked: false, qty: 240, bom: [] }], materials: [{ id: "cans", name: "Cans", unit: "each", lotTracked: false }] };
    expect(packagingCloseReason({ ...filled, plan: planned })).toBe("Still needed: complete material actuals within source stock for every planned material.");
  });

  it("Record keg event withholds submit for missing choices or invalid counts (#1122)", () => {
    const value = { poolId: "p", kegSize: "half_bbl" as const, reason: "shipped" as const, locationId: "l", binId: "b", customerId: "c", qty: "2", note: "" };
    expect(kegEventReason(value)).toBeNull();
    expect(kegEventReason({ ...value, poolId: "", locationId: "", binId: "", customerId: "", qty: "0" }))
      .toBeTruthy();
    expect(kegEventReason({ ...value, reason: "found", customerId: "" })).toBeNull();
    for (const qty of ["1.5", "1e1", "9007199254740992"]) {
      expect(kegEventReason({ ...value, qty })).toBeTruthy();
    }
  });

  it("the recipe schedule sheets name a blank name, temperature, duration or amount (#1122)", () => {
    expect(stageReason({ name: "", kind: "primary", tempF: "", days: "0" })).toBe("Still needed: a stage name, a temperature from 25 to 212 °F, and a duration above zero.");
    expect(stageReason({ name: "Primary", kind: "primary", tempF: "66", days: "7" })).toBeNull();
    expect(mashStepReason({ name: " ", kind: "infusion", tempF: "152", minutes: "" })).toBe("Still needed: a step name and a whole number of minutes above zero.");
    expect(mashStepReason({ name: "Sacch", kind: "infusion", tempF: "152", minutes: "60" })).toBeNull();
    expect(additionReason({ materialId: "", qty: "", unit: "g", stage: "mash" })).toBe("Still needed: a material and an amount above zero.");
    expect(additionReason({ materialId: "gypsum", qty: "5", unit: "g", stage: "mash" })).toBeNull();
    expect(additionReason({ materialId: "gypsum", qty: "1e1", unit: "g", stage: "mash" })).toBe("Still needed: an amount above zero.");
  });

  it("Ship order names each line with a quantity and no source (#1122)", () => {
    const lines: ShippingSnapshot["lines"] = [
      { id: "a", sku_id: "sku-a", qty_ordered: 3, qty_picked: 3, qty_shipped: null, skus: { name: "Hazy IPA case" } },
      { id: "b", sku_id: "sku-b", qty_ordered: 2, qty_picked: 2, qty_shipped: null, skus: { name: "Pils keg" } },
    ];
    const available = { bins: [], destinationBins: [], stock: [
      { stock_id: "sku-a", bin_id: "bin", lot_id: null, kind: "sku" as const, keg_size: null, name: "Hazy IPA case", unit: "case", lot_code: null, qty: 3 },
    ] };
    expect(shipmentSourceNeeds(lines, { a: "3", b: "0" }, {}, available, false)).toHaveLength(1);
    expect(submitReason(shipmentSourceNeeds(lines, { a: "3", b: "0" }, { a: [{ key: "bin:", qty: "3", toBinId: "" }] }, available, false))).toBeNull();
  });

  it("Ship prefills a line's source only when one bin and lot covers it, and names a line no bin holds (#1504)", () => {
    const line = (id: string, picked: number) => ({ id, sku_id: `sku-${id}`, qty_ordered: picked, qty_picked: picked, qty_shipped: null, skus: { name: `SKU ${id}` } });
    const stock = (sku: string, bin: string, qty: number) => ({ stock_id: `sku-${sku}`, bin_id: bin, lot_id: "lot", kind: "sku" as const, keg_size: null, name: sku, unit: "case", lot_code: "L1", qty });
    const lines: ShippingSnapshot["lines"] = [line("a", 3), line("b", 2), line("c", 4), line("d", 1)];
    const available = { bins: [], destinationBins: [{ id: "tap", name: "Tap cooler", location_id: "taproom" }], stock: [
      stock("a", "cold", 5),                     // one row covers 3: prefilled
      stock("b", "cold", 2), stock("b", "dock", 2), // two rows cover 2: the user picks
      stock("c", "cold", 1),                     // one row, too little: the user picks
    ] };
    const qtys = { a: "3", b: "2", c: "4", d: "1" };
    const defaults = defaultShipAllocations(lines, qtys, available);
    expect(defaults).toEqual({ a: [{ key: "cold:lot", qty: "3", toBinId: "tap" }], b: [], c: [], d: [] });
    expect(shipmentSourceNeeds(lines, qtys, defaults, available, true)).toEqual([
      "a source bin and lot for SKU b", "a source bin and lot for SKU c", "recorded stock of SKU d in a bin at the ship-from location",
    ]);
    expect(defaultShipAllocations(lines, qtys, { ...available, destinationBins: [...available.destinationBins, { id: "keg", name: "Keg room", location_id: "taproom" }] }))
      .toEqual({ a: [{ key: "cold:lot", qty: "3", toBinId: "" }], b: [], c: [], d: [] });
  });
});

describe("E.submit", () => {
  it("withholds the button and ties the visible reason to it", () => {
    const markup = html(E.submit("Save draft", { reason: "Still needed: a vendor.", id: "po-save" }));
    expect(markup).toMatch(/<button[^>]*id="po-save"[^>]*disabled=""/);
    expect(markup).toMatch(/aria-describedby="po-save-reason"/);
    expect(markup).toMatch(/<p id="po-save-reason"[^>]*>Still needed: a vendor\.<\/p>/);
  });

  it("is enabled with no reason, and says the busy label while submitting", () => {
    expect(html(E.submit("Save draft", {}))).not.toContain('disabled=""');
    expect(html(E.submit("Save draft", { reason: null }))).not.toContain("aria-describedby");
    expect(html(E.submit("Create transfer", { submitting: true, busy: "Creating…" }))).toMatch(/disabled=""[^>]*>Creating…</);
  });
});

describe("other withheld buttons", () => {
  it("Print is a plain button, withheld with its reason linked (#1128)", () => {
    const markup = html(createElement(PrintButton, { reason: "Nothing to print yet." }));
    const id = markup.match(/<p id="([^"]+)"[^>]*>Nothing to print yet\.<\/p>/)?.[1];
    expect(id).toBeTruthy();
    expect(markup).toMatch(new RegExp(`<button[^>]*type="button"[^>]*disabled=""[^>]*aria-describedby="${id}"`));
    expect(html(createElement(PrintButton, { reason: null }))).not.toContain('disabled=""');
  });

  it("an irreversible submit prints its reason too", () => {
    const markup = html(createElement(IrreversibleSubmit, { label: "Confirm repack", reason: "Still needed: a bin." }));
    expect(markup).toContain("Still needed: a bin.");
    expect(markup).toMatch(/<button[^>]*type="submit"[^>]*disabled=""[^>]*aria-describedby="[^"]+-reason"/);
  });
});

describe("E.pick and E.searchPick empty", () => {
  const empty = { text: "No vendors yet.", label: "Add a vendor", href: "/vendors" };

  it("says so and links to where the record is made when only the placeholder is offered", () => {
    const markup = html(E.pick("Vendor", "", [{ value: "", label: "Select vendor" }], { id: "v", empty }));
    expect(markup).toContain("No vendors yet.");
    const link = markup.match(/<a [^>]*>Add a vendor<\/a>/)?.[0];
    expect(link).toContain('href="/vendors"');
    expect(markup).toMatch(/aria-describedby="v-empty"/);
  });

  it("says nothing when there are real options", () => {
    expect(html(E.pick("Vendor", "", [{ value: "", label: "Select vendor" }, { value: "a", label: "Acme" }], { empty }))).not.toContain("No vendors yet.");
  });

  it("an inventory link stays inert", () => {
    expect(html(E.pick("Vendor", "", [], { empty: { ...empty, href: undefined } }))).toMatch(/href="#"/);
  });

  it("searchPick with no options never says no match, even without a note", () => {
    const markup = html(E.searchPick("Material", "", [], { id: "m" }));
    expect(markup).not.toContain("No matching");
  });

  it("searchPick shows the same note outside its trigger", () => {
    const markup = html(E.searchPick("Material", "", [], { empty: { text: "No materials yet.", label: "Add a material", href: "/materials" } }));
    expect(markup).toContain("No materials yet.");
    expect(markup).toMatch(/href="\/materials"/);
  });
});

describe("field error", () => {
  it("E.edit marks the field and links its message", () => {
    for (const type of ["text", "number"]) {
      const markup = html(E.edit("Unit cost", "-3", type, undefined, { id: "cost", onChange: () => {}, error: "Enter a cost of zero or more." }));
      expect(markup).toMatch(/aria-invalid="true"/);
      expect(markup).toMatch(/aria-describedby="cost-error"/);
      expect(markup).toMatch(/id="cost-error"[^>]*>Enter a cost of zero or more\.</);
      expect(markup).not.toMatch(/ error="/);
    }
  });

  it("E.edit describes the field with its note, until an error replaces it", () => {
    for (const type of ["text", "number"]) {
      const field = (error?: string) => html(E.edit("Quantity", "5", type, undefined, { id: "qty", onChange: () => {}, note: "In purchase units.", error }));
      expect(field()).toMatch(/<input[^>]*aria-describedby="qty-note"/);
      expect(field()).toMatch(/<p[^>]*id="qty-note"[^>]*>In purchase units\.</);
      expect(field("Enter a quantity.")).toMatch(/<input[^>]*aria-describedby="qty-error"/);
      expect(field("Enter a quantity.")).not.toContain("In purchase units.");
    }
  });

  it("marks a required field the same with an ⓘ beside its label", () => {
    // globals.css prints "(required)" after the label it finds; an ⓘ moves the label one level down, into [data-help].
    const css = readFileSync("app/globals.css", "utf8");
    const marked = css.slice(0, css.indexOf('content: " (required)"')).split("}").at(-1)!;
    for (const field of ['[data-slot="field"]:has(:required)', '[data-slot="field"][data-required="true"]']) {
      for (const beside of ["", " > [data-help]"]) expect(marked).toContain(`${field}${beside} > [data-slot="field-label"]::after`);
    }
    expect(html(E.edit("Terms", "", "text", undefined, { required: true, help: "Days until due." }))).toMatch(/data-slot="field"[^>]*><div[^>]*data-help[^>]*><label[^>]*data-slot="field-label"/);
  });

  it("E.pick marks the field and links its message", () => {
    const pick = html(E.pick("Customer", "", ["a"], { id: "c", error: "Choose a customer." }));
    expect(pick).toMatch(/aria-invalid="true"/);
    expect(pick).toMatch(/aria-describedby="c-error"/);
    expect(pick).toContain("Choose a customer.");
  });

  it("a date links its message from the picker", () => {
    const markup = html(E.edit("Expected", "", "date", undefined, { id: "d", onChange: () => {}, error: "Enter a date." }));
    expect(markup).toMatch(/aria-describedby="d-error"/);
    expect(markup).toMatch(/id="d-error"[^>]*>Enter a date\.</);
  });

  it("no error, no marking", () => {
    expect(html(E.edit("Unit cost", "3", "text", undefined, { id: "cost" }))).not.toMatch(/aria-invalid="|cost-error/);
  });
});

describe("line errors in the views", () => {
  const transfer = { from: "Brewery", fromOptions: ["Brewery"], fromBin: "Cold", fromBinOptions: ["Cold"], to: "Taproom", toOptions: ["Taproom"], toBin: "Walk-in", toBinOptions: ["Walk-in"], skuOptions: [], lines: [{ sku: "", title: "", qty: "2" }] };

  it("a drawn transfer line with a quantity and no SKU marks the SKU, not the quantity, with the message under the row", () => {
    const markup = html(createElement(NewTransferView, { model: transfer }));
    expect(markup).toMatch(/aria-label="Line 1 SKU"(?=[^>]*aria-invalid="true")(?=[^>]*aria-describedby="[^"]*-0-sku-error\b)/);
    expect(markup).toMatch(/aria-label="Line 1 qty"(?![^>]*aria-invalid="true")/);
    expect(markup).toMatch(/id="[^"]*-0-sku-error"[^>]*>Line 1: select a SKU\.</);
  });

  it("a drawn order line marks both its SKU picker and its quantity, each linked to its own message", () => {
    const model = { ...newOrderDraft, lines: [{ name: "", skuId: "", qty: "-2" }] };
    const markup = html(createElement(NewOrderView, { model }));
    const skuControl = markup.match(/<button[^>]*aria-describedby="[^"]*-line-0-sku-error[^"]*"[^>]*>/)?.[0];
    const quantityControl = markup.match(/<[^>]*aria-label="Line 1 quantity"[^>]*>/)?.[0];
    const messageIds = [...markup.matchAll(/<[^>]*data-slot="field-error"[^>]*>/g)]
      .map(([tag]) => tag.match(/\bid="([^"]+)"/)?.[1]);
    const skuErrorId = messageIds.find(id => id?.endsWith("-line-0-sku-error"));
    const quantityErrorId = messageIds.find(id => id?.endsWith("-line-0-qty-error"));
    expect(skuControl).toContain('aria-invalid="true"');
    expect(quantityControl).toContain('aria-invalid="true"');
    expect(skuErrorId).toBeDefined();
    expect(quantityErrorId).toBeDefined();
    expect(skuControl?.match(/\baria-describedby="([^"]+)"/)?.[1].split(/\s+/)).toContain(skuErrorId);
    expect(quantityControl?.match(/\baria-describedby="([^"]+)"/)?.[1].split(/\s+/)).toContain(quantityErrorId);
  });

  it("a drawn order line that repeats a SKU marks its SKU picker, and only on the repeat", () => {
    const repeated = { name: "Pils", skuId: "pils", qty: "2" };
    const markup = html(createElement(NewOrderView, { model: { ...newOrderDraft, lines: [repeated, repeated] } }));
    expect(markup).toMatch(/id="[^"]*-line-1-sku-error"[^>]*>Line 2: this SKU is already on another line\. Combine its quantities or remove this line\.</);
    expect(markup).not.toContain("Line 1: this SKU");
  });

  it("the Customer picker's empty note is tied to it", () => {
    const markup = html(createElement(NewOrderView, { model: { ...newOrderDraft, customer: "", customers: [] } }));
    const emptyId = markup.match(/<p[^>]*id="([^"]+-empty)"[^>]*>No customers yet\./)?.[1];
    expect(emptyId).toBeTruthy();
    expect(markup).toMatch(new RegExp(`aria-describedby="${emptyId}"`));
  });

  it("a live line waits for the user to leave its quantity before it shows an error", () => {
    const markup = html(createElement(NewTransferView, { model: transfer, controls: { lineQty: () => {} } }));
    expect(markup).not.toContain("Line 1: select a SKU.");
    expect(markup).not.toContain('aria-invalid="true"');
  });

  it.each(["wholesale", "taproom_transfer"] as const)("a live %s order waits for line interaction before marking either field", kind => {
    const model = { ...newOrderDraft, kind, lines: [{ name: "", skuId: "", qty: "-2" }] };
    const markup = html(createElement(NewOrderView, { model, controls: { lineQty: () => {} } }));
    expect(markup).not.toMatch(/Line 1:|aria-invalid="true"/);
  });

  it("a drawn vessel capacity of 0 is marked at the field; a live one waits for the user to leave it (#1116)", () => {
    const drawn = html(createElement(VesselDetailView, { model: { ...vesselFv3, capacity: "0" } }));
    const errorId = drawn.match(/id="([^"]+-error)"[^>]*>Capacity must be at least 0\.001 bbl\.</)?.[1];
    expect(errorId).toBeTruthy();
    expect(drawn).toMatch(new RegExp(`aria-describedby="${errorId}"`));
    expect(html(createElement(VesselDetailView, { model: { ...vesselFv3, capacity: "0" }, onCapacity: () => {} }))).not.toContain("Capacity must be at least 0.001 bbl.");
  });

  it("an empty picker names who adds the record when this user cannot", () => {
    const own = html(createElement(NewTransferView, { model: { ...transfer, skusHref: "/catalog" } }));
    expect(own).toMatch(/<a [^>]*href="\/catalog"[^>]*>Add a SKU<\/a>/);
    const other = html(createElement(NewTransferView, { model: { ...transfer, skusHref: null } }));
    expect(other).toContain("No SKUs yet. An admin or sales member adds them in Catalog.");
    expect(other).not.toContain("Add a SKU");
  });

  it("a par is only for active SKUs, so its empty picker does not claim there are none at all (#2878)", () => {
    const sheet = (kind: "par" | "standing") => html(createElement(ReplenishmentQuantityView, { kind, location: "Lantern taproom", skus: [], skuId: "", qty: "", catalogHref: "/catalog" }));
    expect(sheet("par")).toMatch(/No active SKUs yet\. <a [^>]*href="\/catalog"[^>]*>Add a SKU<\/a>/);
    expect(sheet("standing")).toContain("No SKUs yet.");
  });

  it("Add contract's empty Vendor picker points at Add vendor on its page, its empty Material picker links Materials; each note is tied to its picker (#1123)", () => {
    const markup = html(createElement(ContractView, { model: { ...contractEdit, vendorId: "", vendorOptions: [], materialId: "", materialOptions: [] } }));
    const vendorEmpty = markup.match(/<p[^>]*id="([^"]+-empty)"[^>]*>No vendors yet\. Close this form and choose Add vendor\.<\/p>/)?.[1];
    const materialEmpty = markup.match(/<p[^>]*id="([^"]+-empty)"[^>]*>No materials yet\./)?.[1];
    expect(vendorEmpty).toBeTruthy();
    expect(materialEmpty).toBeTruthy();
    expect(markup).toMatch(new RegExp(`aria-describedby="${vendorEmpty}"`));
    expect(markup).toMatch(new RegExp(`aria-describedby="${materialEmpty}"`));
    const link = markup.match(/<a [^>]*>Add a material<\/a>/)?.[0];
    expect(link).toContain('href="/materials"');
    expect(html(createElement(ContractView, { model: contractEdit }))).not.toMatch(/No vendors yet|No materials yet/);
  });

  it("a chosen location with no bins says so under its bin picker", () => {
    const markup = html(createElement(NewTransferView, { model: { ...transfer, fromBin: "", fromBinOptions: [] } }));
    expect(markup).toContain("This location has no bins.");
    expect(markup).toMatch(/<a [^>]*>Open Locations<\/a>/);
  });

  it("Repack explains missing packages and links Catalog only for a user who can set format contents", () => {
    const model = { ...repackCase, parents: [], locations: [], parentSkuId: "", locationId: "", binId: "" };
    const own = html(createElement(RepackView, { model: { ...model, formatsHref: "/catalog" } }));
    expect(own).toMatch(/<a [^>]*href="\/catalog"[^>]*>Open Catalog<\/a>/);
    expect(own).toContain("No packages to repack");
    expect(own).not.toMatch(/<input\b|role="combobox"|Confirm repack/);
    const other = html(createElement(RepackView, { model: { ...model, formatsHref: null } }));
    expect(other).toContain("No packages to repack");
    expect(other).not.toContain("Open Catalog");
    // Both say why the list is empty; only one who cannot open Catalog is told who can.
    expect(own).toContain("a SKU breaks when its format is made of another format");
    expect(other).toContain("a SKU breaks when its format is made of another format");
    expect(other).toContain("An admin or sales member sets a format");
  });
});

describe("live forms withhold their submit with the reason", () => {
  const withheld = (markup: string, reason: string) => {
    const id = markup.match(new RegExp(`<p id="([^"]+)"[^>]*>${reason.replace(/[.]/g, "\\.")}</p>`))?.[1];
    expect(id).toBeTruthy();
    expect(markup).toMatch(new RegExp(`<button[^>]*type="submit"[^>]*disabled=""[^>]*aria-describedby="${id}"`));
  };

  it("New PO, before anything is chosen", () => {
    withheld(html(createElement(BreweryProvider, { id: "brewery", actorId: "actor" }, createElement(NewPoForm, { vendors: [], contracts: [], materials: [], today: "2026-10-23" }))), "Still needed: a vendor, a material on each line, and a quantity above zero on each line.");
  });

  it("Add vessel, with no name or capacity (#1116)", () => {
    const model = { title: "Add vessel", name: "", type: "Fermenter", typeOptions: ["Fermenter"], capacity: "" };
    withheld(html(createElement(VesselForm, { model })), "Still needed: a name and a valid capacity.");
  });

  it("a saved vessel, before any fact changes; Delete only while it holds no beer", () => {
    const model = { title: "FV3", name: "FV3", type: "Fermenter", typeOptions: ["Fermenter"], capacity: "15", readings: { history: [] } };
    const empty = html(createElement(VesselForm, { vesselId: "fv3", model }));
    withheld(empty, "Still needed: a change to the vessel.");
    expect(empty).toContain("Delete vessel");
    const full = html(createElement(VesselForm, { vesselId: "fv3", model: { ...model, occupancy: { title: "Stout · B-0168", detail: "13.5 / 15 bbl" } } }));
    expect(full).not.toContain("Delete vessel");
  });

  // canEdit covers pars and standing stock only: Warehouse, without it, still gets this button (#2524).
  it.each([true, false])("Create replenishment order, with no source and no quantity above zero (canEdit %s)", (canEdit) => {
    withheld(html(createElement(BreweryProvider, { id: "brewery", actorId: "actor" }, createElement(ReplenishForm, {
      model: { locationId: "t", locationName: "Taproom", locations: [{ value: "t", label: "Taproom" }], sources: [], suggestions: [{ skuId: "s", sku: "Pils · Case", par: 2, onHand: 2, onOrder: 0, suggested: 0 }], allocations: [], shortfalls: [], canEdit },
      skus: [],
      workHrefs: {},
    }))), "Still needed: a location to send from and a transfer quantity above zero.");
  });

  it("an empty taproom names Set taproom par instead of a withheld Create replenishment order (inventory-L167)", () => {
    const markup = html(createElement(BreweryProvider, { id: "brewery", actorId: "actor" }, createElement(ReplenishForm, {
      model: { locationId: "t", locationName: "Taproom", locations: [{ value: "t", label: "Taproom" }], sources: [], suggestions: [], allocations: [], shortfalls: [], canEdit: true },
      skus: [],
      workHrefs: {},
    })));
    expect(markup).toContain("No active SKU has a par at this taproom. Set a taproom par to get suggestions.");
    expect(markup).not.toMatch(/Create replenishment order|Still needed/);
  });
});

describe("vendorReason (#1485)", () => {
  const blank = { name: "", email: "", phone: "", leadDays: "" };
  it("names a blank name and each bad optional field, or null when ready", () => {
    expect(vendorReason(blank)).toBe("Still needed: a vendor name.");
    expect(vendorReason({ ...blank, name: "  " })).toBe("Still needed: a vendor name.");
    expect(vendorReason({ ...blank, name: "Fictional Hop Supply" })).toBeNull();
    expect(vendorReason({ name: "Fictional Hop Supply", email: "nope", phone: "abc", leadDays: "-1" }))
      .toBe("Still needed: a valid email, a valid phone number, and a lead time of zero or more whole business days.");
  });
});

describe("refused beer check-in defaults (#1504)", () => {
  it("prefills each line's only source with what came back and the location's only bin", () => {
    const model = {
      title: "Check in", locationId: "wh",
      locations: [{ value: "wh", label: "Warehouse" }, { value: "tap", label: "Taproom" }],
      bins: [{ value: "cold", label: "Cold", locationId: "wh" }, { value: "a", label: "A", locationId: "tap" }, { value: "b", label: "B", locationId: "tap" }],
      lines: [
        { id: "one", name: "Pils", outstanding: 2, sources: [{ id: "s1", label: "L1 · Cold", returnable: 4 }] },
        { id: "two", name: "IPA", outstanding: 1, sources: [{ id: "s2", label: "L2 · Cold", returnable: 1 }, { id: "s3", label: "L3 · Cold", returnable: 1 }] },
      ],
    };
    expect(defaultRefusedEntries(model, "wh")).toEqual({ s1: { qty: 2, binId: "cold", damaged: false } });
    expect(defaultRefusedEntries(model, "tap")).toEqual({ s1: { qty: 2, binId: "", damaged: false } });
    expect(defaultRefusedEntries(model, "")).toEqual({ s1: { qty: 2, binId: "", damaged: false } });
  });

  it("names what Check in refused beer still needs", () => {
    const entry = { qty: 2, binId: "a", damaged: false };
    const model = { title: "Check in", locationId: "tap", locations: [], bins: [],
      lines: [{ id: "line", name: "Pils", outstanding: 2, sources: [{ id: "s1", label: "Lot", returnable: 2 }] }] };
    expect(refusedReturnReason(model, "tap", { s1: entry })).toBeNull();
    // A location with several bins opens with the quantity filled and no bin.
    expect(refusedReturnReason(model, "tap", { s1: { ...entry, binId: "" } })).toBe("Still needed: a destination bin for each received quantity.");
    expect(refusedReturnReason(model, "tap", { s1: { ...entry, qty: 0, binId: "" } })).toBe("Still needed: a received quantity above zero.");
    expect(refusedReturnReason(model, "", {})).toBe("Still needed: a return location and a received quantity above zero.");
  });
});
