// tests/standing-help.test.ts — #1518: notes that repeat on every visit are
// gone, shortened, or shown only when they apply. Each case names the screen
// and what the reader still sees (a field error, a column header, the form
// that changes the value) after the note is removed.
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { E } from "@/components/mgr/e";
import { helpTexts } from "./help-texts";
import { NewOrderView } from "@/components/mgr/views/new-order";
import { EditDraftOrderView } from "@/components/mgr/views/edit-draft-order";
import { PriceGroupView } from "@/components/mgr/views/price-group";
import { BrandView } from "@/components/mgr/views/brand";
import { SkuView } from "@/components/mgr/views/sku";
import { CustomerView } from "@/components/mgr/views/customer";
import { QboConnectionView, QboDefaultsView } from "@/components/mgr/views/accounting";
import { SaleChannelsView } from "@/components/mgr/views/sale-channels";
import { ChannelView } from "@/components/mgr/views/channel";
import { TaproomVarianceView } from "@/components/mgr/views/taproom-variance";
import { InventoryDetailView } from "@/components/mgr/views/inventory-detail";
import { RecipeView } from "@/components/mgr/views/recipe";
import { SchedulePackagingRunView } from "@/components/mgr/views/schedule-packaging-run";
import { CellarTransferView } from "@/components/mgr/views/cellar-transfer";
import { PackagingMaterialActuals, PackagingMaterialCorrection } from "@/components/mgr/views/packaging-materials";
import { RepackView } from "@/components/mgr/views/repack";
import { ReplenishmentQuantityView } from "@/components/mgr/views/replenishment-quantity";
import { EditReleaseView } from "@/components/mgr/views/release";
import { TapKegView } from "@/components/mgr/views/tap-board";
import { VoidPaymentView } from "@/components/mgr/views/invoice";
import { ReceivePoView } from "@/components/mgr/views/receive-po";
import { ContractView } from "@/components/mgr/views/contract";
import { BrewDayView } from "@/components/mgr/views/brew-day";
import { newOrderDraft } from "./fixtures/orders";
import { editDraftOrder } from "./fixtures/edit-draft-order";
import { pricingGrid } from "./fixtures/pricing";
import { brandHazy, skuHazyHalf } from "./fixtures/catalog";
import { customerRidgeline } from "./fixtures/customers";
import { channelExport, saleChannelsList } from "./fixtures/settings-catalog";
import { kickKeg, taproomVariance } from "./fixtures/taproom";
import { INVENTORY_DETAIL } from "./fixtures/inventory-detail";
import { repackCase, schedulePackagingRun } from "./fixtures/packaging";
import { cellarTransferPils } from "./fixtures/production";
import { contractEdit, draftPoCanSource } from "./fixtures/purchasing";
import { toPriceGroupViewProps } from "@/lib/mgr/price-group-view";
import { toBrandViewProps } from "@/lib/mgr/brand-view";
import { toSkuViewProps } from "@/lib/mgr/sku-view";
import { CUSTOMER_ALIAS_HELP, toCustomerViewProps } from "@/lib/mgr/customer-view";
import { toSaleChannelsViewProps } from "@/lib/mgr/sale-channels-view";
import { toChannelViewProps } from "@/lib/mgr/channel-view";
import { toRecipePageModel } from "@/lib/mgr/recipe-view";

const text = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node)).replace(/<[^>]*>/g, " ");

describe("standing help removed where a field error already names the limit (#1518)", () => {
  it("New order and Edit draft no longer quote the quantity ceiling", () => {
    const newOrder = text(createElement(NewOrderView, { model: newOrderDraft }));
    expect(newOrder).not.toContain("9,999,999,999.99");
    const draft = text(createElement(EditDraftOrderView, { model: editDraftOrder }));
    expect(draft).not.toContain("9,999,999,999.99");
  });

  it("Edit price group keeps one short line per field and no stored ceiling", () => {
    const view = createElement(PriceGroupView, { model: toPriceGroupViewProps(pricingGrid), footer: null });
    expect(text(view)).not.toContain("21,474,836.47");
    for (const help of Object.values(helpTexts(view))) expect(help).not.toMatch(/21,474,836\.47|starts at 1|never moves/);
  });

  it("Brand ABV has no range note; its field error states 0 to 99.99", () => {
    const html = text(createElement(BrandView, { model: toBrandViewProps(brandHazy) }));
    expect(html).not.toContain("Optional percentage from 0 to 99.99");
  });
});

describe("one line where the help ran to a paragraph (#1518)", () => {
  it("each alias ⓘ still says who sees it", () => {
    const help = vi.spyOn(E, "help");
    text(createElement(BrandView, { model: toBrandViewProps(brandHazy) }));
    expect(help).toHaveBeenCalledWith("An informal name, such as a series number. Search finds it; buyers see it under the brand name in the portal.", "About Alias");
    expect(CUSTOMER_ALIAS_HELP).toBe("Another name staff know this customer by. Search finds it; buyers never see it.");
    text(createElement(CustomerView, { model: toCustomerViewProps(customerRidgeline) }));
    expect(help).toHaveBeenCalledWith(CUSTOMER_ALIAS_HELP, "About Alias");
    help.mockRestore();
  });

  it("Taproom variance keeps only its legend, behind the title's ⓘ; the staff guide carries the rest", () => {
    const help = vi.spyOn(E, "help");
    const html = text(createElement(TaproomVarianceView, { model: taproomVariance }));
    expect(help).toHaveBeenCalledWith("Variance is expected minus actual. A dash means a value is unavailable.");
    expect(html).not.toContain("Guest kegs are never matched");
    help.mockRestore();
  });
});

describe("a note said twice is said once (#1518)", () => {
  it("Accounting push defaults: what earlier invoices keep in QuickBooks is behind the ⓘ, not over the switches", () => {
    const html = text(createElement(QboDefaultsView, { allowAch: true, allowCard: true }));
    expect(html).not.toMatch(/earlier keep|never retroactively/);
  });

  it("Transfer states the source remainder once, in its own field", () => {
    const html = text(createElement(CellarTransferView, { model: cellarTransferPils }));
    expect(html).toContain("Blend preview: BT1 7 + 3 = 10 / 10 bbl");
    expect(html.match(/9\.8 bbl/g)).toHaveLength(1);
    expect(html).not.toContain("recorded as loss.");
  });

  it("a cut recipe with one mash step does not repeat it as a summary", () => {
    const rest = { name: "Single infusion", kind: "infusion", tempF: 152, minutes: 60 };
    const model = { title: "Pale v3", ingredients: [], mashSchedule: [rest] };
    // The band draws the rest with its own minutes, once, and adds no total after it.
    const one = text(createElement(RecipeView, { model, readOnly: true }));
    expect(one.match(/60 min/g)).toHaveLength(1);
    expect(one).not.toMatch(/Total|1 hour/);
    // Two rests are worth totalling.
    const two = { ...model, mashSchedule: [rest, { name: "Mash out", kind: "infusion", tempF: 168, minutes: 10 }] };
    expect(text(createElement(RecipeView, { model: two, readOnly: true }))).toContain("1 hour 10 minutes");
  });
});

describe("shown only where it applies (#1518)", () => {
  it("Sale channels: the tax-change rule moves from the list to the channel sheet", () => {
    const list = text(createElement(SaleChannelsView, { model: toSaleChannelsViewProps(saleChannelsList) }));
    expect(list).not.toContain("A tax change applies");
    const help = vi.spyOn(E, "help");
    text(createElement(ChannelView, { model: toChannelViewProps(channelExport) }));
    expect(help).toHaveBeenCalledWith(expect.stringContaining("Filed months stay as they were."), "About Tax treatment");
    help.mockRestore();
    expect(readFileSync("app/(app)/settings/channels/page.tsx", "utf8")).not.toContain("TAX_INFO");
  });

  it("Edit SKU mentions the keg pool only for a keg SKU", () => {
    for (const showKegPool of [true, false]) {
      const view = createElement(SkuView, { model: { ...toSkuViewProps(skuHazyHalf), showKegPool }, locked: true });
      expect("Keg pool" in helpTexts(view)).toBe(showKegPool);
      expect(/pool/i.test(text(view))).toBe(showKegPool);
    }
  });

  it("Schedule packaging run has no standing footer note", () => {
    const html = text(createElement(SchedulePackagingRunView, { model: schedulePackagingRun }));
    expect(html).not.toContain("Nothing moves until the run closes");
  });
});

describe("a caution about money, tax or stock is on the page, not behind an ⓘ", () => {
  // Rendered closed, an ⓘ holds no text, so a sentence found here is one the reader sees.
  const kegSku = { ...toSkuViewProps(skuHazyHalf), showKegPool: true };
  const can = { name: "16oz can", unit: "each", lotTracked: false };
  const planned = { revision: "1", planned: [{ ...can, materialId: "can", qty: 24, bom: [] }], sources: [], materials: [{ ...can, id: "can" }], lots: [] };
  const turn = { title: "Batch", vesselId: "v", vessels: [], initialBbl: "2", brewedOn: "2026-10-01", addingTurn: true, actuals: [] };
  const channelRule = "A tax change applies to every order not yet shipped, unless the customer has their own treatment. A fee change applies to lines added later, and to a draft once it is saved again or its buyer submits it.";
  const kegPoolRule = "Orders not yet shipped use the new pool; deposits on submitted orders stay.";
  const plannedRule = "Used is worked out from the counts. Change it if the run used a different amount.";
  const correction = { plan: planned, rows: [], locations: [], bins: [], reason: "" };
  const closes = "A closed keg’s entry cannot be edited or deleted.";
  const release = { qty: "10", ordersCloseOn: "" };

  it.each<[string, ReactNode, string]>([
    ["Edit channel", createElement(ChannelView, { model: toChannelViewProps(channelExport) }), channelRule],
    ["Edit SKU", createElement(SkuView, { model: kegSku, locked: true }), kegPoolRule],
    ["Edit draft", createElement(EditDraftOrderView, { model: editDraftOrder }), "Saving reprices every line at current prices."],
    ["Push defaults", createElement(QboDefaultsView, { allowAch: true, allowCard: true }), "With both off, customers cannot pay any invoice in the portal, earlier ones included."],
    ["Mark sent", createElement(ReceivePoView, { model: draftPoCanSource, controls: {} as never }), "Records that you sent it today. MGR does not email the vendor."],
    ["Edit contract", createElement(ContractView, { model: contractEdit }), "Saved to the nearest cent."],
    ["Close packaging run", createElement(PackagingMaterialActuals, { plan: planned, rows: [], locations: [], bins: [] }), `Used plus lost comes off stock. ${plannedRule}`],
    ["Correct material actuals", createElement(PackagingMaterialCorrection, correction), "Later stock use, a completed batch or a filed report blocks a correction."],
    ["Add brew turn", createElement(BrewDayView, { model: turn }), "Leave later fermentation, dry-hop and packaging additions out of this turn. Enter water in the material’s stock unit."],
    ["Tap keg", createElement(TapKegView, { sheet: { ...kickKeg, kind: "tap", interval: null }, skus: [], taproomBin: "Cold", timeZone: "UTC" }), "If Cold has no spare, one moves there from a bin that does."],
    ["Kick keg", createElement(TapKegView, { sheet: kickKeg, skus: [], timeZone: "UTC" }), closes],
    ["Repack", createElement(RepackView, { model: repackCase }), "Repack does not record damage."],
    ["Set standing allocation", createElement(ReplenishmentQuantityView, { kind: "standing", location: "Taproom", skus: [], skuId: "", qty: "4" }), "Holds stock for this taproom without an order, so there is less to promise elsewhere."],
    ["Connect QuickBooks", createElement(QboConnectionView, {}), "Connecting does not push existing invoices."],
    ["Edit release", createElement(EditReleaseView, { ...release, confirmed: 4 }), "4 already confirmed: the lowest it can go. Pre-orders above a lower quantity are flagged on Confirm order."],
    ["Edit release, nothing confirmed", createElement(EditReleaseView, { ...release, confirmed: 0 }), "Pre-orders above a lower quantity are flagged on Confirm order."],
    ["Void payment", createElement(VoidPaymentView, { paymentId: "p", amount: "$5.00" }), "An invoice that drops below its total is no longer paid."],
  ])("%s", (_screen, view, caution) => {
    expect(text(view)).toContain(caution);
  });

  it("keeps what the fields mean behind their ⓘ", () => {
    expect(helpTexts(createElement(PackagingMaterialCorrection, correction)).corrections).toBe("The original record is kept, its material movements are reversed and these replace them. Packages and tank draw do not change.");
    expect(helpTexts(createElement(EditReleaseView, { ...release, confirmed: 0, pool: { wholesaleBbl: "10" } }))["Open to wholesale (bbl)"]).toBe("Shared by every package of this batch.");
    const quantity = (kind: "par" | "standing") => helpTexts(createElement(ReplenishmentQuantityView, { kind, location: "Taproom", skus: [], skuId: "", qty: "4" }));
    expect(quantity("par")["Par quantity"]).toBe("The stock to keep at this taproom, to two decimal places. Zero removes the target.");
    expect(quantity("standing")["Reserved quantity"]).toBe("To two decimal places. Zero releases it.");
  });

  it("leaves each out where nothing exists to change yet, or nothing was planned", () => {
    expect(text(createElement(ChannelView, { model: toChannelViewProps({ ...channelExport, id: "" }) }))).not.toContain(channelRule);
    expect(text(createElement(SkuView, { model: kegSku }))).not.toContain(kegPoolRule);
    expect(text(createElement(EditDraftOrderView, { model: { ...editDraftOrder, kind: "taproom_transfer" } }))).not.toContain("reprices");
    // A correction starts from what was recorded, not from the plan; a plan without materials starts from nothing.
    const actuals = (props: object) => text(createElement(PackagingMaterialActuals, { plan: planned, rows: [], locations: [], bins: [], ...props }));
    expect(actuals({ restoring: true })).not.toContain(plannedRule);
    expect(actuals({ plan: { ...planned, planned: [] } })).not.toContain("comes off stock");
    const extra = { key: "extra", materialId: "can", locationId: "", binId: "", lotId: null, used: "1", loss: "", unused: "" };
    const unplanned = actuals({ plan: { ...planned, planned: [] }, rows: [extra] });
    expect(unplanned).toContain("comes off stock.");
    expect(unplanned).not.toContain(plannedRule);
    expect(text(createElement(TapKegView, { sheet: { ...kickKeg, kind: "tap", interval: null }, skus: [], timeZone: "UTC" }))).not.toContain(closes);
    expect(text(createElement(ReplenishmentQuantityView, { kind: "par", location: "Taproom", skus: [], skuId: "", qty: "4" }))).not.toContain("promise elsewhere");
  });
});

describe("raw values tidied (#1518)", () => {
  it("SKU detail rounds a movement's barrels to two places", () => {
    const model = { ...INVENTORY_DETAIL, movements: [{ ...INVENTORY_DETAIL.movements[0], bbl: 0.19354838 }] };
    const html = text(createElement(InventoryDetailView, { model }));
    expect(html).toContain("0.19 bbl");
    expect(html).not.toContain("0.19354838");
  });

  it("a recipe note drops the source system's raw import id", () => {
    const ctx = { materials: [], profiles: [], unit: "plato" as const, timeZone: "America/New_York", outcomes: [] };
    const snapshot = { recipe: { id: "r", name: "Pale", title: "Pale", description: null, brand_id: null, note: "Imported from Example Brewing recipe 0123456789abcdef01234567", base_recipe_id: null }, startsFrom: null, madeFromThis: [], versions: [], version: null, ingredients: [], waterAdditions: [], ogPlato: null, fgPlato: null, abv: null, ibu: { kind: "none" as const, reason: "no predicted OG" as const } };
    expect(toRecipePageModel(snapshot, ctx).recipeNote).toBe("Imported from Example Brewing recipe");
    expect(toRecipePageModel({ ...snapshot, recipe: { ...snapshot.recipe, note: "House pale" } }, ctx).recipeNote).toBe("House pale");
  });
});
