// Direct presentation and model regressions. No screen registry or simulated navigation.
import { draftControls, receiptControls } from "./fixtures/purchase-controls";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { buyerStatus } from "../lib/mgr/order-status";
import { CHAT_PREVIEW_FIXTURES } from "../lib/chat/preview-fixtures";
import { recipeIbu } from "../lib/recipe-ibu";
import { figureStrip, outcomeSummary, outcomeTable, recipeHistory, type RecipeOutcome } from "../lib/mgr/recipe-view";
import { E } from "../components/mgr/e";
import { helpTexts } from "./help-texts";
import { AppShell } from "../components/mgr/app-shell";
import { DatePicker } from "../components/mgr/date-picker";
import { RecipeView } from "../components/mgr/views/recipe";
import { RecipeNumbersView } from "../components/mgr/views/recipe-numbers";
import { IngredientView } from "../components/mgr/views/ingredient";
import { MashScheduleView } from "../components/mgr/views/mash-schedule";
import { FermentationScheduleView } from "../components/mgr/views/fermentation-schedule";
import { WaterView, WaterAdditionView } from "../components/mgr/views/water";
import { RecipesView } from "../components/mgr/views/recipes";
import { SettingsView } from "../components/mgr/views/settings";
import { CatalogView } from "../components/mgr/views/catalog";
import { WaterProfilesView } from "../components/mgr/views/water-profiles";
import { MaterialView } from "../components/mgr/views/material";
import { SkuView } from "../components/mgr/views/sku";
import { PriceGroupView } from "../components/mgr/views/price-group";
import { PriceGroupsView } from "../components/mgr/views/price-groups";
import { SearchView, type SearchViewModel } from "../components/mgr/views/search";
import { ScheduleBatchView } from "../components/mgr/views/schedule-batch";
import { SchedulePackagingRunView } from "../components/mgr/views/schedule-packaging-run";
import { BatchesView } from "../components/mgr/views/batches";
import { BrewDayView } from "../components/mgr/views/brew-day";
import { CellarTransferView } from "../components/mgr/views/cellar-transfer";
import { CellarAdditionView } from "../components/mgr/views/cellar-addition";
import { FermentationReadingView, FermentationReadingActionsView, READING_PIN } from "../components/mgr/views/fermentation-reading";
import { CycleCountView } from "../components/mgr/views/cycle-count";
import { RepackView } from "../components/mgr/views/repack";
import { CellarMapView } from "../components/mgr/views/cellar-map";
import { TapBoardView } from "../components/mgr/views/tap-board";
import { WeeklyCountView } from "../components/mgr/views/weekly-count";
import { ShopView } from "../components/mgr/views/shop";
import { ReviewOrderFooter, ReviewOrderView } from "../components/mgr/views/review-order";
import { PortalOrdersView } from "../components/mgr/views/portal-orders";
import { PortalOrderView } from "../components/mgr/views/portal-order";
import { PortalInvoicesView } from "../components/mgr/views/portal-invoices";
import { PortalInvoiceView } from "../components/mgr/views/portal-invoice";
import { InvoiceView, RecordPaymentView, VoidPaymentView } from "../components/mgr/views/invoice";
import { FormatsView } from "../components/mgr/views/formats";
import { FormatView } from "../components/mgr/views/format";
import { MoreView } from "../components/mgr/views/more";
import { TeamView } from "../components/mgr/views/team";
import { TeamMemberView } from "../components/mgr/views/team-controls";
import { MeView } from "../components/mgr/views/me";
import { PortalMeView } from "../components/mgr/views/portal-me";
import { ImportView } from "../components/mgr/views/import";
import { PlanningView } from "../components/mgr/views/planning";
import { TodayView } from "../components/mgr/views/today";
import { OrderView } from "../components/mgr/views/order";
import { ConfirmOrderView } from "../components/mgr/views/confirm-order";
import { OrdersView } from "../components/mgr/views/orders-list";
import { TransfersView } from "../components/mgr/views/transfers";
import { PackagingRunsView } from "../components/mgr/views/packaging-runs";
import { PurchaseOrdersView } from "../components/mgr/views/purchase-orders";
import { RoutesView } from "../components/mgr/views/routes";
import { WorkView } from "../components/mgr/views/work";
import { RouteView } from "../components/mgr/views/route";
import { NewOrderView } from "../components/mgr/views/new-order";
import { NewPoView } from "../components/mgr/views/new-po";
import { PickView } from "../components/mgr/views/pick";
import { PickSheetView } from "../components/mgr/views/pick-sheet";
import { ShortPickView } from "../components/mgr/views/short-pick";
import { ShipView } from "../components/mgr/views/ship";
import { ReturnCreditView } from "../components/mgr/views/return-credit";
import { ReceivePoView } from "../components/mgr/views/receive-po";
import { ClosePackagingRunView, PackagingCloseFields } from "../components/mgr/views/close-packaging-run";
import { ConfirmDeliveryView } from "../components/mgr/views/confirm-delivery";
import { EntryView } from "../components/mgr/views/entry";
import { ComposerConversationView } from "../components/mgr/views/composer-conversation";
import { FirstRunView } from "../components/mgr/views/first-run";
import { PointOfSaleView, PosMenuView } from "../components/mgr/views/pos";
import { ConnectedAgentsView } from "../components/mgr/views/connected-agents";
import { AgentActivityView } from "../components/mgr/views/agent-activity";
import { LocationsView } from "../components/mgr/views/locations";
import { ChatSettingsView, ChatPersonalPreferencesView } from "../components/mgr/views/chat";
import { TaproomVarianceView } from "../components/mgr/views/taproom-variance";
import { RecordMovementView } from "../components/mgr/views/record-movement";
import { batchesFromQuery, toBatchesViewProps } from "../lib/mgr/batches-view";
import { brewTurnModel, type BrewDayViewModel } from "../lib/mgr/brew-day-view";
import { toRecipesViewProps } from "../lib/mgr/recipes-view";
import { toCatalogViewProps } from "../lib/mgr/catalog-view";
import { toWaterProfilesViewProps } from "../lib/mgr/water-profiles-view";
import { toWaterProfileOption, toAdditionFields, packsToPerBbl, packsFieldText } from "../lib/mgr/recipe-process-view";
import { toSkuViewProps } from "../lib/mgr/sku-view";
import { toPriceGroupViewProps } from "../lib/mgr/price-group-view";
import { toPriceGroupsViewProps } from "../lib/mgr/price-groups-view";
import { toShopViewProps } from "../lib/mgr/shop-view";
import { toReviewOrderViewProps } from "../lib/mgr/review-order-view";
import { toPortalOrderViewProps } from "../lib/mgr/portal-order-view";
import { toPortalOrdersViewProps } from "../lib/mgr/portal-orders-view";
import { toPortalInvoicesViewProps } from "../lib/mgr/portal-invoices-view";
import { toPortalInvoiceViewProps } from "../lib/mgr/portal-invoice-view";
import { invoicePaymentReason, toInvoiceViewProps } from "../lib/mgr/invoice-view";
import { toFormatsViewProps } from "../lib/mgr/formats-view";
import { toFormatViewProps } from "../lib/mgr/format-view";
import { toPortalMeViewProps } from "../lib/mgr/portal-me-view";
import { toPlanningViewProps } from "../lib/mgr/planning-view";
import { toTodayViewProps } from "../lib/mgr/today-view";
import { toOrderViewProps } from "../lib/mgr/order-view";
import { toConfirmOrderViewProps } from "../lib/mgr/confirm-order-view";
import { toOrdersListViewProps } from "../lib/mgr/orders-list-view";
import { toTransfersViewProps } from "../lib/mgr/transfers-view";
import { toPackagingRunsViewProps } from "../lib/mgr/packaging-runs-view";
import { toPurchaseOrdersViewProps } from "../lib/mgr/purchase-orders-view";
import { toRoutesViewProps } from "../lib/mgr/routes-view";
import { toWorkViewProps } from "../lib/mgr/work-view";
import { toPickViewProps } from "../lib/mgr/pick-view";
import { toPickSheetViewProps } from "../lib/mgr/pick-sheet-view";
import { toShortPickViewProps } from "../lib/mgr/short-pick-view";
import { toShipViewProps } from "../lib/mgr/ship-view";
import { toReturnCreditViewProps } from "../lib/mgr/return-credit-view";
import { toAcceptInviteViewProps } from "../lib/mgr/entry-view";
import { toLocationsViewProps } from "../lib/mgr/locations-view";
import { toRecordMovementViewProps } from "../lib/mgr/record-movement-view";
import { recipeHazyV4, recipesList, MASH_STEPS, FERM_STAGES, WATER_HAZY, batchesBrewer, brewDayTurnsHazy, scheduleBatchHazy, cellarTransferPlannedBatch, cellarAdditionCitra, cellarMapBrewer, hazyCloseFields } from "./fixtures/production";
import { weeklyCount, tapBoard, tapBoardSkus, taproomVariance } from "./fixtures/taproom";
import { waterProfiles, catalogBrands, skuHazyHalf, formatsInventory, formatCan } from "./fixtures/catalog";
import { settingsDemo, DEMO_TIME_ZONE } from "./fixtures/settings";
import { materialCitra, cycleCountCans, newPoDraft, receivePoSent, purchaseOrdersWarehouse } from "./fixtures/purchasing";
import { priceGroupTwo, pricingGrid } from "./fixtures/pricing";
import { searchPalette } from "./fixtures/search";
import { schedulePackagingRun, repackCase, packagingRuns } from "./fixtures/packaging";
import { ridgelineShop, ridgelineReviewOrder } from "./fixtures/portal";
import { portalOrdersList, portalOrderChangedAfterConfirm } from "./fixtures/portal-orders";
import { portalInvoicesRidgeline, portalInvoiceUnpaid } from "./fixtures/portal-invoices";
import { invoiceLocalPartlyPaid } from "./fixtures/invoice";
import { moreNavs } from "./fixtures/more";
import { teamRoster } from "./fixtures/team";
import { meMaria } from "./fixtures/me";
import { portalMeRidgeline } from "./fixtures/portal-account";
import { importPreview } from "./fixtures/import";
import { planningDemo } from "./fixtures/planning";
import { todayWarehouse, todayEmpty, todaySales, todayBrewer, todayDriver, todayTaproom } from "./fixtures/today";
import { orderPickedRestock, orderSubmittedRidgeline, ordersWorkList, newOrderDraft } from "./fixtures/orders";
import { orderPick, orderShortPick, orderShipInvoice, orderShipOnDelivery, orderReturnCredit } from "./fixtures/order-sheets";
import { transfersList } from "./fixtures/transfers";
import { workWarehouse } from "./fixtures/work";
import { routeAPlan, routesDriver, confirmDeliveryStop1 } from "./fixtures/delivery";
import { pickSheet } from "./fixtures/pick-sheet";
import { portalStaffOnlyModel as portalStaffOnly, signInModel as signIn } from "@/lib/mgr/entry-view";
import { firstRunDemo } from "./fixtures/first-run";
import { locationsList } from "./fixtures/locations";
import { chatConnected, personalChatPreferences } from "./fixtures/chat";
import { recordMovementFestival } from "./fixtures/inventory";

function markup(node: ReactNode): string {
  return renderToStaticMarkup(createElement("div", null, node));
}

function plain(html: string): string {
  return html.replace(/<[^>]*>/g, " ");
}

// AppShell always has a path in the app; outside a router Next returns null.
vi.mock("next/navigation", async (original) => ({ ...await original<typeof import("next/navigation")>(), usePathname: () => "/" }));

describe("Product views and shared controls", () => {
  const recipeHtml = markup(createElement(RecipeView, { model: recipeHazyV4 }));
  const tile = (fill?: number) => renderToStaticMarkup(E.tiles([["FV1", "Pils · 10 / 20 bbl", "6.2 °P", 0, fill, "/cellar/fv1"]]));
  const planned: BrewDayViewModel = {
    title: "B-0001", planned: "0.5 bbl · Oct 15, 2026", vesselId: "",
    initialBbl: "0.5", brewedOn: "2026-10-15", vessels: [],
  };

  it("draws the recipe as the day at a glance, with each amount for the batch it is written for", () => {
    const recipe = plain(recipeHtml);
    // Under the name, one sentence: the brand, the batch size, the recipe's note and the saved date. That save's change note has the next line.
    expect(recipe).toMatch(/Brews\s+Hazy IPA\s+at\s+22 bbl\s*, edit recipe numbers\s*\.\s+The flagship\. Keep it soft and juicy\. Saved Aug 28, 2026\.\s+Edit description and note\s+Last change: Whirlpool hard, knock out cold\./);
    expect(recipe).toMatch(/Assumes\s+72% efficiency\s*, edit recipe numbers\s+and\s+78% attenuation\s*, edit recipe numbers\s*\./);
    // The day's two lists are the headings, then what the ingredients cost, what the batches measured and the earlier copies they brewed.
    expect([...recipeHtml.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((m) => m[1])).toEqual(["Goes in on brew day", "In the cellar", "Ingredient cost", "Batch actuals", "As brewed"]);
    // The cost is broken out by ingredient, a hop at three stages as one row, over a total that says what it leaves out.
    expect(recipe).toMatch(/Ingredients cost at least \$[\d.,]+\/bbl, \$[\d.,]+ for 22 bbl · 1 ingredient has no price yet: House ale yeast\./);
    expect(recipe).toMatch(/Citra\s*typed price/);
    expect(recipe).toMatch(/Total\s*without 1 unpriced ingredient/);
    // A line over the brew-day list holds its facts: the target water, the mash pH, and the numbers that open their sheet.
    expect(recipe).toMatch(/Hazy target\s*, edit water\s*, mash pH 5\.35\. Boil from\s+24\.5 bbl\s*, edit recipe numbers\s*\. Whirlpool at\s+180 °F\s*, edit recipe numbers\s*, knock out at\s+65 °F/);
    // Each row is when, what, how much for the batch. The grain comes first, under the bar of its shares, with its
    // weight and share: in bags where the material has a pack word, as a count of the pack size where it has none.
    // The weight is written twice: before the share for a wide list, and under the count for a narrow one, which
    // hides the first. The mash water and its salts follow.
    expect(recipe).toMatch(/Mash-in\s+Edit\s+2-row\s+990 lb,\s+83%\s+of the grain bill\s+18 bags\s+990 lb\s+Mash-in\s+Edit\s+Flaked oats\s+200 lb,\s+17%\s+of the grain bill\s+4 × 50 lb\s+200 lb\s+Mash-in\s+Edit\s+Mash water\s+450 gal\s+Mash-in\s+Edit\s+Gypsum\s+200 g/);
    expect(recipe).toMatch(/Sparge\s+Edit\s+Sparge water\s+600 gal\s+Sparge\s+Edit\s+Lactic acid\s+150 mL/);
    // Boil additions run by minutes remaining. Part of one box stays in its unit and offers no Round. A whole box
    // reads its amount in its unit too, written twice as a grain's is.
    expect(recipe).toMatch(/Boil, 60 min\s+Edit\s+Magnum\s+2\.2 lb\s+Boil, 10 min\s+Edit\s+Citra\s+8\.8 lb\s+Whirlpool\s+Edit\s+Citra\s+44 lb\s+1 box\s+44 lb/);
    // The cellar: the pitch, the dry hops by day, then packaging. A box and a quarter offers Round down and up, named in the pack word.
    // A pitch is one each, so it reads its count alone.
    expect(recipe).toMatch(/18 days from pitch to package\./);
    expect(recipe).toMatch(/Pitch\s+Edit\s+House ale yeast\s+1 pitch\s+Day 3\s+Edit\s+Citra\s+88 lb\s+2 boxes\s+88 lb\s+Day 3\s+Edit\s+Mosaic\s+55 lb\s+Round to 1 box\s+Round to 2 boxes\s+Packaging\s+Edit\s+Biofine\s+2 L/);
    const at = (label: string) => recipe.indexOf(label);
    expect(at("Goes in on brew day")).toBeLessThan(at("In the cellar"));
    expect(at("House ale yeast")).toBeGreaterThan(at("In the cellar"));
    // The brewer never sees a version: no number in the title, no version links, no version verb.
    expect(recipe).not.toMatch(/version|\bv\d\b/i);
    expect(recipe).toContain("Schedule batch");
    expect(recipe).not.toMatch(/Save changes|Discard/);
    // The owner's simplifications: batch amounts only, no rest or stage names, and only the target water.
    expect(recipe).not.toMatch(/\/ bbl|Saccharification|Mash-out|Diacetyl rest|Cold crash|Municipal/);
    // Spec D4: one place holds the mash temperature, and it is the schedule.
    expect(recipe).not.toMatch(/Mash temp|Show totals at|Knockout volume/);
    // No number is an always-visible field, and the change note waits in the save bar for an unsaved change.
    expect(recipeHtml).not.toMatch(/aria-label="(Batch size bbl|Pre-boil volume bbl|Boil time min)"/);
    expect(recipe).not.toContain("Change note");
  });

  it("draws the brew-day band and the cellar profile as step lines, each named by a sentence", () => {
    const drawings = recipeHtml.match(/<svg role="img"[\s\S]*?<\/svg>/g) ?? [];
    const labels = (svg: string) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    const name = (svg: string) => /aria-label="([^"]*)"/.exec(svg)?.[1];
    expect(drawings).toHaveLength(2);
    const band = drawings[0]!, cellar = drawings[1]!;
    expect(name(band)).toBe("The brew day by temperature: mash rests at 104 °F for 15 minutes, 152 °F for 60 minutes, and 168 °F for 10 minutes, a 60 minute boil, and a 20 minute whirlpool at 180 °F with a 10 minute rest. Knock out at 65 °F. 3 marks show where each boil or whirlpool addition goes in: Magnum; Citra; Citra.");
    // The zones, then each step's temperature and minutes (the boil has no temperature), then the two ends.
    expect(labels(band)).toEqual(["Mash", "Boil", "Whirlpool", "104 °F", "15 min", "152 °F", "60 min", "168 °F", "10 min", "60 min", "180 °F", "20 min, rest 10", "Mash-in", "Knock out at 65 °F, 2 hours 55 minutes"]);
    expect(band.match(/<circle/g)).toHaveLength(3);
    // Each mark carries what goes in there, for a pointer.
    expect([...band.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => m[1])).toEqual(["Magnum", "Citra", "Citra"]);
    expect(name(cellar)).toBe("Fermentation temperature by day: 68 °F for 4 days, 72 °F for 2 days, and 34 °F for 12 days. Marks show the dry hops: Citra and Mosaic on day 3.");
    expect(cellar).toContain("<title>Citra and Mosaic</title>");
    expect(labels(cellar)).toEqual(["68 °F", "72 °F", "34 °F", "Pitch", "Day 4", "6", "Day 18"]);
    expect(cellar.match(/<circle/g)).toHaveLength(1);
    // The grain bar says its shares too.
    expect(recipeHtml).toContain('aria-label="Share of the grain bill by weight: 2-row 83% and Flaked oats 17%"');
  });

  it("draws Batch actuals from a live read, computed from the outcomes", () => {
    const drawn = plain(recipeHtml);
    // Folded to its summary line, which states the gap and gives no advice; the table opens under it. The mash figures
    // are the grain bill's, across the recipes that share it; the fermentation figures are this recipe's.
    expect(drawn).toMatch(/Batch actuals\s+This grain bill, 11 batches across 3 recipes: efficiency 67–74% against 72% assumed\. This recipe, 2 batches: attenuation 77–78% against 78% assumed\.\s+Show batches\s+Hide batches\s+Batch\s+OG °P/);
    expect(recipeHtml).toMatch(/<details[^>]*><summary/);
    // What this recipe predicts heads the table; a batch of an earlier copy carries that copy's own prediction in brackets.
    expect(drawn).toMatch(/Predicted\s+15\.2\s+3\.5\s+6\.3%\s+78%\s+72%/);
    expect(drawn).toMatch(/B-0413\s+Oct 3, 2026\s+14\.8\s+3\.5\s+6\.1%\s+77%\s+68%/);
    expect(drawn).toMatch(/B-0371\s+Jul 18, 2026\s+15\.0\s+\(15\.6\)[\s\S]*earlier recipe/);
    // A batch split across two tanks has a row per tank: each tank's own FG, the batch's efficiency on both.
    expect(drawn).toMatch(/B-0398\s+Sep 12, 2026\s+in FV3\s+15\.1\s+3\.4\s+6\.3%\s+78%\s+71%\s+B-0398\s+Sep 12, 2026\s+in FV5\s+15\.1\s+3\.6\s+6\.1%\s+77%\s+71%/);
    // A batch another recipe brewed on the same grain bill reads as that recipe, with its OG and efficiency alone.
    expect(drawn).toMatch(/B-0407\s+Sep 20, 2026\s+as Session IPA\s+15\.0\s+70%\s+B-0398/);
    // The newest five of those are listed; the line under the rows counts the rest.
    expect(drawn.match(/\bas (Session|West Coast) IPA\b/g)).toHaveLength(5);
    expect(drawn).toMatch(/A batch brewed as another recipe counts toward the mash figures only, so its fermentation figures are left out\. 2 more batches of this grain bill are not listed\./);
    // As brewed: one row for the earlier copy two batches brewed, told by those batches, and Open reads it out.
    expect(drawn).toMatch(/As brewed\s+B-0356 to B-0371\s+· 2 batches · Jun 27, 2026 – Jul 18, 2026\s+Open\s+the recipe as brewed in B-0356 to B-0371/);
    expect(drawn).not.toMatch(/Lower the assumption/);
  });

  it("draws the word a material is sold by, and an ingredient typed in that word for the recipe's batch", () => {
    expect(plain(markup(createElement(MaterialView, { model: materialCitra })))).toMatch(/Sold by\s+Box/);
    const ingredientHtml = markup(createElement(IngredientView, { fields: { materialId: "malt", stage: "mash", perBblQty: "45", timing: "" }, batchBbl: 22, materials: [{ id: "malt", name: "2-row", unit: "lb", category: "malt", packSize: 55, packName: "bag" }] }));
    expect(ingredientHtml).toMatch(/<input[^>]*aria-label="Bags \(55 lb\) for 22 bbl"[^>]*value="18"/);
    expect(ingredientHtml).toMatch(/<input[^>]*aria-label="Quantity per bbl \(lb\)"[^>]*value="45"/);
  });

  it("says when a material's own price is used", () => {
    expect(helpTexts(createElement(MaterialView, { model: materialCitra }))["Price per purchase unit ($) · optional"]).toBe("Recipes cost this material at its last receipt. Until it has one, they use this price.");
  });

  it("asks for alpha acid when editing a hop", () => {
    expect(plain(markup(createElement(MaterialView, { model: materialCitra })))).toContain("Alpha acid % · optional");
  });

  it("steps extract potential and mash pH by their own small step, because one jumps across the range", () => {
    const edit = vi.spyOn(E, "edit");
    markup(createElement(MaterialView, { model: { ...materialCitra, kind: "Malt" } }));
    markup(createElement(WaterView, { water: WATER_HAZY, profiles: [], materials: [] }));
    const controls = Object.fromEntries(edit.mock.calls.map(call => [call[0], call[4]]));
    edit.mockRestore();
    expect(controls["Extract potential · optional"]).toMatchObject({ step: 0.001, fineStep: true });
    expect(controls["Target mash pH"]).toMatchObject({ step: "0.01", fineStep: true });
  });

  it("draws the recipe's IBU beside its prediction, and states what a gap reads", () => {
    expect(plain(recipeHtml)).toMatch(/74\s+IBU/);
    // The line under the figures says what the figure leaves out, and never the figure again.
    expect(plain(recipeHtml)).toContain("Whirlpool hops count at 5%.");
    expect(plain(recipeHtml)).not.toContain("IBU 74");
  });

  it("keeps water profiles in the catalog, with their ion values", () => {
    const list = plain(markup(createElement(WaterProfilesView, { model: toWaterProfilesViewProps({ profiles: waterProfiles }) })));
    expect(list).toContain("Burton");
    expect(list).toContain("Sulfate 610");
    const catalogText = plain(markup(createElement(CatalogView, { model: toCatalogViewProps(catalogBrands) })));
    expect(catalogText).toContain("Water profiles");
  });

  it("gives water one stage axis and a source picked from Water profiles", () => {
    const water = plain(markup(createElement(WaterView, { water: WATER_HAZY, profiles: waterProfiles.map(toWaterProfileOption), materials: [{ id: "gypsum", name: "Gypsum" }, { id: "cacl", name: "Calcium chloride" }, { id: "lactic", name: "Lactic acid" }] })));
    expect(water).toContain("Gypsum");
    expect(water).toContain("Municipal · Denver");
    expect(water).not.toMatch(/brewery default/);
    expect(water).toContain("Target mash pH");
    // Spec D7: one stage axis. The addition sheet asks where a salt goes once,
    // never a timing and a target that can contradict each other.
    const sheet = plain(markup(createElement(WaterAdditionView, { fields: toAdditionFields(WATER_HAZY.additions[0]), materials: [{ id: "gypsum", name: "Gypsum" }] })));
    expect(sheet).toContain("Stage");
    expect(sheet).not.toMatch(/\bTiming\b|\bTarget\b/);
  });

  it("draws a mash schedule with its steps, total and conversion rest", () => {
    const mash = plain(markup(createElement(MashScheduleView, { steps: MASH_STEPS })));
    expect(mash).toContain("Saccharification");
    expect(mash).toContain("152 °F");
    expect(mash).toContain("Total 85 min");
    expect(mash).toContain("The 152 °F rest is recorded as the mash temperature.");
    expect(mash).not.toMatch(/gravity prediction/);
    expect(mash).toContain("Add step");
  });

  it("draws a fermentation schedule with its total, leaving dry-hop days to the recipe's lines", () => {
    const ferm = plain(markup(createElement(FermentationScheduleView, { stages: FERM_STAGES })));
    expect(ferm).toContain("Diacetyl rest");
    expect(ferm).toContain("Total 18 days");
    expect(ferm).not.toMatch(/falls in Primary/);
    expect(ferm).toContain("Add stage");
  });

  it("lets a SKU carry an optional UPC; price is never a SKU exception", () => {
    const skuHtml = markup(createElement(SkuView, { model: toSkuViewProps(skuHazyHalf) }));
    expect(plain(skuHtml)).toMatch(/UPC/);
    expect(skuHtml).toContain(toSkuViewProps(skuHazyHalf).upc);
  });

  it("lets a recipe parent suggest a price group without pricing a version", () => {
    expect(plain(recipeHtml)).toContain("Default price group");
    expect(helpTexts(createElement(RecipeView, { model: recipeHazyV4 }))["Default price group · optional"]).toBe("Fills in for the brand a batch packages into. Changing it does not change the recipe.");
  });

  it("gives a price group a position and a cost ceiling, and no prices of its own", () => {
    const view = createElement(PriceGroupView, { model: toPriceGroupViewProps(priceGroupTwo) });
    const drawn = plain(markup(view));
    expect(drawn).toContain("Position");
    expect(drawn).toContain("Cost ceiling");
    expect(helpTexts(view)["Cost ceiling ($/bbl) · optional"]).toBe("A brand’s page suggests the first group, from the top row down, whose ceiling is at or above the brand’s recipe cost.");
    expect(drawn).toContain("none");
    expect(drawn).toContain("UPC · case · 24×16oz");
  });

  it("keeps the retired pricing words out of every copy surface", () => {
    // Every surface a person reads. "price list"/"price tier" is retired
    // everywhere; the bare word "tier" is judged only where all the text is
    // user copy, because lib/ uses it correctly for resolver precedence.
    const copyOnly = [
      "content/docs/staff-guide.mdx",
      ...readdirSync(resolve(__dirname, "../content/docs/api")).filter((f) => f.endsWith(".mdx")).map((f) => `content/docs/api/${f}`),
      "app/(app)/pricing/page.tsx", "app/(app)/customers/page.tsx",
      "app/(app)/customers/[id]/page.tsx", "app/(app)/customers/customer-form.tsx",
      "app/(app)/pricing/price-cell-form.tsx", "app/(app)/pricing/group-form.tsx",
      "app/(app)/catalog/brands/[id]/brand-page.tsx", "app/(app)/invoices/[id]/credit-memo-form.tsx",
      "app/(app)/settings/channels/page.tsx",
      "components/mgr/views/delete-channel.tsx",
    ];
    const alsoCode = [...copyOnly, "lib/mgr/nav.ts",
      "lib/commands/customers.ts", "lib/commands/portal.ts", "lib/commands/catalog.ts"];
    const prose = (file: string) =>
      readFileSync(resolve(__dirname, "..", file), "utf8").replace(/\s+/g, " ");
    for (const file of alsoCode) {
      expect(prose(file), `${file}: retired pricing word`).not.toMatch(/price (list|tier)/i);
    }
    for (const file of copyOnly) {
      expect(prose(file), `${file}: retired word "tier"`).not.toMatch(/\btiers?\b/i);
    }
  });

  it("keeps picker selection a return action and availability readable", () => {
    const searchHtml = markup(createElement(SearchView, { model: { placeholder: "Search SKUs", groups: [{ heading: "Recent", items: [["Hazy keg", "11 ready", "hazy"]] }, { heading: "All SKUs", items: [["Pils case", "6 short", "pils"]] }] } }));
    expect(searchHtml).toContain("6 short");
    expect(searchHtml).toContain("Recent");
    expect(searchHtml).toContain("All SKUs");
  });

  it("groups the portal shop by brand and listed package, with no last-week or stock badge", () => {
    const html = markup(createElement(ShopView, { model: toShopViewProps(ridgelineShop) }));
    expect(html).not.toMatch(/Same as last week/);
    expect(html).not.toMatch(/in stock|low stock|out of stock|\bATP\b/i);
    expect(html).toMatch(/<h2[^>]*>Hazy IPA</);
    expect(html).toMatch(/<h2[^>]*>Pils</);
    expect(html).toMatch(/<h2[^>]*>Stout</);
    expect(html).toMatch(/½ bbl keg/);
    expect(html).toMatch(/⅙ bbl keg/);
    expect(html).toMatch(/case · 24×16/);
    expect(html).toMatch(/bottle/);
    expect(html.indexOf("Hazy IPA")).toBeLessThan(html.indexOf("½ bbl keg"));
  });

  it("lets a packaging plan designate which outputs are on the wholesale list", () => {
    const html = markup(createElement(SchedulePackagingRunView, { model: schedulePackagingRun }));
    expect(html).toMatch(/On the wholesale list/);
    expect(html).toMatch(/role="switch"/);
    expect(html).toMatch(/⅙ bbl keg/);
  });

  it("renders status and setting values as non-action controls", () => {
    const render = (node: ReturnType<typeof E.row>) => renderToStaticMarkup(createElement("div", null, node));
    expect(render(E.status("Active", "ok"))).not.toContain("<button");
    expect(render(E.status("Required", "w"))).toContain("Required");
    expect(render(E.sw(true, "Card payments"))).toContain('role="switch"');
    expect(render(E.sw(true, "Card payments"))).toContain('aria-checked="true"');
  });

  it("renders a date field with no value, and names it", () => {
    // An empty or malformed value used to reach Intl.format as an Invalid Date,
    // which throws and takes the whole screen down with it.
    for (const value of ["", "not-a-date", "2027-08-31"]) {
      const html = renderToStaticMarkup(createElement("div", null, E.edit("Best by", value, "date")));
      expect.soft(html, value).toContain("aria-labelledby");
      expect.soft(html, value).toContain("Best by");
    }
    expect(renderToStaticMarkup(createElement("div", null, E.edit("Best by", "", "date")))).toContain("Pick a date");
  });

  it("renders the controlled date value used by live shared forms", () => {
    const html = renderToStaticMarkup(createElement(DatePicker, { label: "Date", defaultValue: "", value: "2027-08-31", onChange: () => {} }));
    // The app-wide record date (lib/date-format.ts formatDate).
    expect(html).toContain("Aug 31, 2027");
  });

  it("shows a date typed with a year below 1000 instead of failing the form", () => {
    // The native date input reports each year digit as typed: 0002, 0020, 0202, 2026.
    const html = renderToStaticMarkup(createElement(DatePicker, { label: "Date", value: "0002-10-22", name: "date", onChange: () => {} }));
    expect(html).toContain("Oct 22, 2");
    expect(html).toContain('value="0002-10-22"');
  });

  it("points a date field at its description, as the other fields do", () => {
    const html = renderToStaticMarkup(createElement("div", null, E.edit("Best by", "", "date", undefined, { "aria-describedby": "best-by-help" })));
    expect(html).toMatch(/<button[^>]*aria-describedby="best-by-help"/);
  });

  it("shows format volume in familiar brewery units", () => {
    const formats = markup(createElement(FormatsView, { model: toFormatsViewProps(formatsInventory) }));
    // The header's label sits in its sort button, before the arrow.
    expect(formats).toMatch(/<th\b[^>]*>(?:(?!<\/th>)[\s\S])*>Volume</);
    for (const volume of ["16 oz", "64 oz", "3 gal", "½ bbl"]) expect.soft(formats, volume).toContain(volume);
    expect(formats).not.toContain("bbl / format");
    expect(formats).not.toContain("data-gated");
    expect(markup(createElement(FormatView, { model: toFormatViewProps(formatCan) }))).not.toContain("data-gated");
  });

  it("draws Cellar transfer starting a planned batch in an empty tank", () => {
    const html = markup(createElement(CellarTransferView, { model: cellarTransferPlannedBatch }));
    expect(html).toContain("Split into another batch");
    expect(html).toContain("Transferred on");
    expect(html).toContain("Dry-Hopped Pils · B-0420");
    expect(html).toContain("Transfer preview: BT2 0 + 3 = 3 / 10 bbl");
  });

  it("puts the commit on the row, not a second copy at the top", () => {
    // Issue 97: Today-family top buttons duplicated the row verb; Order had
    // Adjust line plus trailing adjust; Confirm order said Next: confirm twice.
    const warehouseHtml = markup(createElement(TodayView, { model: toTodayViewProps(todayWarehouse) }));
    expect(warehouseHtml).not.toMatch(/Pick · 3 ready/);
    expect(warehouseHtml).toMatch(/data-row-action[^>]*>Pick</);
    // The weekly count is live (record_taproom_count): Today draws no gated stand-in for it.
    expect(warehouseHtml).not.toMatch(/data-gated/);
    // New order is Sales' quick action above the rows (#1513), not a row verb.
    expect(markup(createElement(TodayView, { model: toTodayViewProps(todaySales) }))).toMatch(/<button[^>]*>New order</);
    expect(markup(createElement(TodayView, { model: toTodayViewProps(todayBrewer) }))).not.toMatch(/grid-cols-2/);
    const taproomHtml = markup(createElement(TodayView, { model: toTodayViewProps(todayTaproom) }));
    expect(taproomHtml).not.toMatch(/<button[^>]*>Swap keg</);
    expect(taproomHtml).toMatch(/data-row-action[^>]*>Open</);
    expect(markup(createElement(TodayView, { model: toTodayViewProps(todayDriver) }))).toMatch(/Resume/);
    const orderHtml = markup(createElement(OrderView, { model: toOrderViewProps(orderPickedRestock), lineEdit: { skus: [], added: [] } }));
    expect(orderHtml).not.toMatch(/Adjust line/);
    expect(orderHtml).toMatch(/>Add line</);
    // Lines change in place (#1503): each line's ✕ draws in the desk table and again in the phone list.
    expect(orderHtml.match(/aria-label="Remove [^"]+"/g)).toHaveLength(6);
    expect(orderHtml).not.toMatch(/>Adjust</);
    const confirmOrderHtml = markup(createElement(ConfirmOrderView, { model: toConfirmOrderViewProps(orderSubmittedRidgeline) }));
    expect(confirmOrderHtml).toMatch(/Submitted · ships Sep 10, 2026/);
    expect(confirmOrderHtml).not.toMatch(/Next: confirm/);
    const empty = markup(createElement(TodayView, { model: toTodayViewProps(todayEmpty) }));
    expect(empty).toMatch(/No tasks due in your queue/);
    expect(empty).toMatch(/>Record movement</);
  });

  it("uses one verb and buyer copy on the named landings", () => {
    // Issue 85: Brewer Start vs Brew day, Sales ATP jargon, Driver after-as-button.
    const brewer = markup(createElement(TodayView, { model: toTodayViewProps(todayBrewer) }));
    expect(brewer).toMatch(/Start/);
    expect(brewer).not.toMatch(/>Brew day</);
    const sales = markup(createElement(TodayView, { model: toTodayViewProps(todaySales) }));
    expect(sales).toMatch(/Not enough Pils/);
    expect(sales).not.toMatch(/ATP/);
    const driver = markup(createElement(TodayView, { model: toTodayViewProps(todayDriver) }));
    expect(driver).not.toMatch(/>after</);
    const me = markup(createElement(MeView, { model: meMaria }));
    expect(me).toMatch(/Switch/);
  });

  it("keeps pick, receipt, packaging and delivery work labels distinct", () => {
    const sheet = markup(createElement(PickSheetView, { model: toPickSheetViewProps(pickSheet, ["warehouse"]) }));
    expect(sheet).toMatch(/>Pick</);
    expect(sheet).toMatch(/Thu/);
    const pick = markup(createElement(PickView, { model: toPickViewProps(orderPick) }));
    expect(pick).toMatch(/Print/);
    const deliveryStatus = markup(createElement(ConfirmDeliveryView, { model: confirmDeliveryStop1 }));
    expect(deliveryStatus).not.toContain('data-direction="forward"');
    const receive = markup(createElement(ReceivePoView, { controls: receiptControls(), model: receivePoSent }));
    expect(receive).not.toMatch(/Send PO/);
    const close = markup(createElement(ClosePackagingRunView, {
      model: { title: "RUN-0031 · Hazy IPA", state: "Started", source: "FV3 · B-0416" },
      action: createElement(PackagingCloseFields, { model: hazyCloseFields }),
    }));
    expect(close).toContain("Close packaging run");
    expect(close).not.toMatch(/Print labels/);
    expect(close).toMatch(/Started/);
    const delivery = markup(createElement(ConfirmDeliveryView, { model: confirmDeliveryStop1 }));
    expect(delivery).toMatch(/Route A/);
    expect(delivery).not.toMatch(/Type name/);
  });

  it("keeps weekly quantity steppers in the worksheet, not the selected saved receipt", () => {
    const weeklyCountHtml = markup(createElement(WeeklyCountView, { model: weeklyCount }));
    expect(weeklyCountHtml).toContain('aria-label="Saved count"');
    expect(weeklyCountHtml).not.toContain('aria-label="Decrease');
    const worksheet = renderToStaticMarkup(createElement(WeeklyCountView, { model: { ...weeklyCount, receipt: undefined } }));
    expect(worksheet).toContain('aria-label="Decrease ');
    expect(worksheet).toContain('aria-label="Count every stock bucket"');
  });

  it("uses the full desktop width instead of a centred phone column (#98)", () => {
    // Issue 98: the shell was capped at a phone column, buttons kept a fixed
    // grid and tiles were locked to three, so desktop drew wide gutters.
    // children in the props object keeps this a plain createElement call in a
    // .ts test; the lint rule only allows it away from a literal.
    const shellProps = { brand: "Demo", items: [], active: "Today", children: "body" };
    const shell = renderToStaticMarkup(createElement(AppShell, shellProps));
    expect(shell).not.toMatch(/md:max-w-/);
    expect(shell).not.toContain("md:max-w-2xl");
    const btns = renderToStaticMarkup(E.btns([["Save", "p"], ["Cancel", "g"], ["Third", "g"]], "c3"));
    expect(btns).toContain("md:flex");
    expect(btns).not.toContain("md:grid-cols-3");
    const tiles = renderToStaticMarkup(E.tiles([["FV1", "Pils"], ["FV2", "Hazy"]]));
    expect(tiles).toContain("auto-fill");
    // Page actions fill the phone column and hug the label from md up. Entry
    // cards stay a phone-width column even on a desk, so they keep the fill.
    const btn = renderToStaticMarkup(E.btn("Save"));
    expect(btn).toContain("w-full");
    expect(btn).toContain("md:w-fit");
    const pin = renderToStaticMarkup(E.pin(E.btn("Record")));
    expect(pin).toContain("md:flex-row");
    expect(pin).toContain("md:justify-end");
  });

  it("never lets a flex column crush E.tbl below its rows (#1037)", () => {
    // Screens stack in a flex column; a shrinkable scroll box collapsed Planning's week table to one line.
    expect(renderToStaticMarkup(E.tbl(["week"], [["Sep 7, 2026"]]))).toMatch(/^<div class="shrink-0"><div data-slot="table-container"/);
  });

  it("labels every field over its control and marks only nav and verb rows as taps", () => {
    const r = (n: unknown) => renderToStaticMarkup(createElement("div", null, n as never));
    // A blank input carries a real label; the example is the placeholder.
    const inp = r(E.edit("Address", "", "text", undefined, { placeholder: "114 Bridge St" }));
    expect(inp).toMatch(/<label[^>]*>Address<\/label>/);
    expect(inp).toContain('placeholder="114 Bridge St"');
    // Grids: cols pairs from md up; inline sizes to its count at every width.
    expect(r(E.cols(E.edit("A", "1"), E.edit("B", "2")))).toContain("md:grid-cols-2");
    expect(r(E.inline(E.edit("A", "1"), E.edit("B", "2")))).toMatch(/class="[^"]*\bgrid-cols-2\b/);
    expect(r(E.inline(E.edit("A", "1"), E.edit("B", "2"), E.edit("C", "3")))).toMatch(/class="[^"]*\bgrid-cols-3\b/);
    // Rows declare a tap through their trailing slot: the chevron and a verb do, a switch or stepper does not.
    expect(r(E.nav("Open me"))).toMatch(/data-tap="/);
    expect(r(E.row("Verb", "", E.act("Review")))).toMatch(/data-tap="/);
    expect(r(E.row("Switch", "", E.sw(true, "On")))).not.toMatch(/data-tap="/);
    expect(r(E.row("Stepper", "", E.stq(3)))).not.toMatch(/data-tap="/);
    expect(r(E.gated("Later", "Connect QuickBooks first"))).toContain("data-gated");
  });

  it("hides Water suggestions and the ion read-out, matching the live sheet (post-v1, #1481)", () => {
    const html = markup(createElement(WaterView, { water: WATER_HAZY, profiles: waterProfiles.map(toWaterProfileOption), materials: [{ id: "gypsum", name: "Gypsum" }, { id: "cacl", name: "Calcium chloride" }, { id: "lactic", name: "Lactic acid" }] }));
    expect(html).not.toMatch(/Suggest additions/);
    expect(html).not.toContain("data-gated");
    expect(html).not.toMatch(/Against target<\//);
  });

  it("draws a named progressbar carrying its whole-percent value", () => {
    const html = tile(50);
    expect(html).toContain('role="progressbar"');
    expect(html).toMatch(/aria-label="[^"]+"/);
    expect(html).toContain('aria-valuenow="50"');
    expect(html).toContain('aria-valuemin="0"');
    expect(html).toContain('aria-valuemax="100"');
  });

  it("bounds fill values to the progress range", () => {
    expect(tile(-10)).toContain('aria-valuenow="0"');
    expect(tile(200 / 3)).toContain('aria-valuenow="67"');
    expect(tile(125)).toContain('aria-valuenow="100"');
  });

  it("draws no bar for a tile without a fill", () => {
    expect(tile()).not.toContain("progressbar");
  });

  it("names every short line in one message instead of one note per line", () => {
    const base = orderSubmittedRidgeline;
    const [hazy, pils] = base.lines;
    const extra = { id: "l-extra", sku_id: "sku-extra", qty_ordered: 2, skus: { name: "Extra stout · case" } };
    const model = toConfirmOrderViewProps({
      ...base,
      lines: [{ ...hazy, qty_ordered: 9 }, pils, extra],
      atp: [...base.atp, { sku_id: "sku-extra", qty: 1 }],
      sourceOnHand: [...base.sourceOnHand!, { sku_id: "sku-extra", qty: 5 }],
    });
    // The per-line marker stays on every short line.
    expect(model.lines.map((l) => l.tone)).toEqual(["w", "w", "w"]);
    expect(model.shortageNote).toBe(
      `Short at Warehouse: ${hazy.skus!.name}, ${pils.skus!.name}. Replenish Warehouse before picking, or confirm knowing the full quantity cannot be picked there. ` +
      "Confirming promises more than is available for Extra stout · case; that stays your call.",
    );
    const html = renderToStaticMarkup(createElement(ConfirmOrderView, { model }));
    expect(html.match(/Replenish Warehouse/g)).toHaveLength(1);
  });

  it("shows no shortage message when every line is covered", () => {
    const base = orderSubmittedRidgeline;
    expect(toConfirmOrderViewProps({ ...base, lines: [base.lines[0]] }).shortageNote).toBeNull();
  });

  it("Orders draws the kind strip full width with the state filter on its own row", () => {
    const html = markup(createElement(OrdersView, { model: toOrdersListViewProps(ordersWorkList) }));
    const lists = [...html.matchAll(/<div[^>]*role="tablist"[^>]*class="([^"]*)"/g)].map((m) => m[1]);
    expect(lists[0]).toContain("w-full overflow-x-auto");
    // Scrolls from its first tab and fades at a hidden edge (#1037).
    expect(lists[0]).toContain("justify-start scroll-cue");
    // The fade only exists where scroll timelines do; elsewhere a 0s animation would mask the strip.
    const css = readFileSync("app/globals.css", "utf8");
    expect(css).toMatch(/@utility scroll-cue \{\s*scroll-padding-inline: 2rem;\s*@supports \(animation-timeline: scroll\(\)\) \{\s*animation: scroll-cue/);
    expect(lists[0]).not.toContain("md:w-fit");
  });

  it("labels a cancelled header from its status without losing its planned facts", () => {
    const html = renderToStaticMarkup(createElement(BrewDayView, { model: { ...planned, cancelled: true } }));
    expect(html).toMatch(/>Cancelled<\/[^>]+>[\s\S]*0\.5 bbl · Oct 15, 2026/);
    expect(html).not.toMatch(/>Planned</);
    expect(html).toContain("Cancelled. It no longer creates demand.");
    expect(html).not.toContain("Record brew day");
    expect(html).not.toContain("Confirm actual ingredients");
  });

  it("keeps an uncancelled plan labelled Planned and available to record", () => {
    const html = renderToStaticMarkup(createElement(BrewDayView, { model: planned }));
    expect(html).toMatch(/>Planned</);
    expect(html).not.toMatch(/>Cancelled</);
    expect(html).toContain("Record brew day");
  });

  it("collapses cancelled history without removing links or inventing a brand or recipe", () => {
    const batch = { id: "cancelled", batch_no: 1, planned_on: "2026-10-15", planned_bbl: 0.5, brewed_on: null, closed_at: null, cancelled_at: "2026-10-16T12:00:00Z", brand_name: null, recipe_name: null, vessel_name: null, active_occupancies: [] };
    const model = toBatchesViewProps(batchesFromQuery([batch, { ...batch, id: "planned", batch_no: 2, cancelled_at: null }], { batch: id => `/batches/${id}` }));
    expect(model.cancelled?.[0]).toMatchObject({ brand: null, recipe: null });
    const html = renderToStaticMarkup(createElement(BatchesView, { model }));
    const history = html.match(/<details\b[^>]*>[\s\S]*?<\/details>/)?.[0];
    expect(history).toBeDefined();
    expect(history).not.toMatch(/<details[^>]*\bopen/);
    expect(history).toContain("Cancelled (1)");
    expect(history).toContain('href="/batches/cancelled"');
    expect(history).toContain("No brand yet");
    expect(history).toContain("No recipe");
    expect(history).not.toContain('href="/batches/planned"');
    expect(history).not.toMatch(/>Brew</);
    expect(html.slice(0, html.indexOf("<details"))).toContain('href="/batches/planned"');
    const cancelledOnly = renderToStaticMarkup(createElement(BatchesView, { model: { ...model, planned: [] } }));
    expect(cancelledOnly).toContain("Cancelled (1)");
    expect(cancelledOnly).not.toContain("No batches yet");
  });

  it("does not offer an empty Cancelled section", () => {
    const html = renderToStaticMarkup(createElement(BatchesView, { model: toBatchesViewProps({ title: "Batches", planned: [], active: [] }) }));
    expect(html).not.toContain("<details");
    expect(html).toContain("No batches yet");
  });

  it("keeps the brew plan pinned and asks for explicit actuals and observations", () => {
    const html = markup(createElement(BrewDayView, { model: brewDayTurnsHazy }));
    const nextTurn = markup(createElement(BrewDayView, { model: brewTurnModel(brewDayTurnsHazy) }));
    expect(plain(html + nextTurn)).toMatch(/Pinned recipe plan/);
    expect(plain(html + nextTurn)).toMatch(/Confirm actual ingredients/);
    expect(plain(html + nextTurn)).toMatch(/Confirmed process observations/);
    expect(plain(html + nextTurn)).not.toMatch(/Actual mash|Mash actual/i);
  });

  it("names the Settings and catalog entry Water profiles, not Source water", () => {
    const settings = plain(markup(createElement(SettingsView, { model: settingsDemo })));
    expect(settings).toContain("Water profiles");
    expect(settings).not.toContain("Source water");
  });

  it("edits all nine recipe numbers in labeled fields", () => {
    const html = markup(createElement(RecipeNumbersView, { values: recipeHazyV4 }));
    const fields = [...html.matchAll(/<input[^>]*aria-label="([^"]*)"[^>]*value="([^"]*)"/g)].map(m => [m[1], m[2]]);
    expect(fields).toEqual([
      ["Batch size bbl", "22"], ["Brewhouse efficiency %", "72"], ["Yeast attenuation %", "78"],
      ["Pre-boil volume bbl", "24.5"], ["Boil time min", "60"], ["Whirlpool min", "20"],
      ["Whirlpool rest min", "10"], ["Whirlpool temp °F", "180"], ["Knockout temp °F", "65"],
    ]);
  });

  it("opens the recipe's editors through their named actions and keeps its source water in Water", () => {
    const html = markup(createElement(RecipeView, { model: recipeHazyV4 }));
    expect(html).not.toContain("Municipal · Denver");
    expect(html).toContain("Saved Aug 28, 2026");
    for (const label of ["Edit water", "Edit mash schedule", "Edit schedule for fermentation", "Edit recipe numbers", "Edit 2-row"]) {
      expect(plain(html).replace(/\s+/g, " ")).toContain(label);
    }
    expect(plain(markup(createElement(WaterView, {
      water: WATER_HAZY, profiles: waterProfiles.map(toWaterProfileOption), materials: [],
    })))).toContain("Municipal · Denver");
  });

  it("keeps recipe copy free of version numbers and names unwritten recipes honestly", () => {
    const recipes = plain(markup(createElement(RecipesView, { model: toRecipesViewProps(recipesList) })));
    expect(recipes).not.toMatch(/version|\bv\d\b/i);
    expect(recipes).toContain("Not written yet");
    expect(plain(markup(createElement(ScheduleBatchView, { model: scheduleBatchHazy })))).not.toMatch(/\bv\d\b/);
  });

  it("keeps batch quantity, pack count and per-barrel quantity consistent without rounding stored amounts", () => {
    const bag = { factor: 55, unit: "lb", packName: "bag" as const, batchBbl: 22 };
    expect(packsToPerBbl("18", bag)).toBe("45");
    expect(packsFieldText("45", "", bag)).toBe("18");
    expect(packsFieldText(packsToPerBbl("2.", bag), "2.", bag)).toBe("2.");
    expect(packsToPerBbl("", bag)).toBe("");
    const noBatch = markup(createElement(IngredientView, {
      fields: { materialId: "malt", stage: "mash", perBblQty: "45", timing: "" },
      materials: [{ id: "malt", name: "Malt", unit: "lb", packSize: 55, packName: "bag" }],
    }));
    expect(noBatch).toContain('aria-label="Quantity per bbl (lb)"');
    expect(noBatch).not.toContain('aria-label="Bags');
    expect(noBatch).not.toContain('aria-label="Total for');
  });

  it("uses real addresses for the as-brewed recipe links", () => {
    const html = markup(createElement(RecipeView, {
      model: { ...recipeHazyV4, history: recipeHazyV4.history!.map(row => ({ ...row, href: "/recipes/hazy?version=3" })) },
    }));
    expect(html).toMatch(/<a[^>]*href="\/recipes\/hazy\?version=3"[^>]*>Open<span class="sr-only"> the recipe as brewed in B-0356 to B-0371<\/span><\/a>/);
  });

  it("uses price group terminology on the pricing register and editor", () => {
    for (const html of [
      markup(createElement(PriceGroupsView, { model: toPriceGroupsViewProps(pricingGrid) })),
      markup(createElement(PriceGroupView, { model: toPriceGroupViewProps(priceGroupTwo) })),
    ]) {
      expect(plain(html)).toMatch(/price group/i);
      expect(plain(html)).not.toMatch(/price (?:list|tier)|\btiers?\b/i);
    }
  });

  it("gives page search and record picking labeled command inputs with grouped results", () => {
    for (const model of [searchPalette, {
      placeholder: "Search SKUs",
      groups: [{ heading: "Recent", items: [["Hazy keg", "11 ready", "hazy"]] },
        { heading: "All SKUs", items: [["Pils case", "6 short", "pils"]] }],
    } satisfies SearchViewModel]) {
      const html = markup(createElement(SearchView, { model }));
      expect(html).toContain('cmdk-input=""');
      expect(html).toContain('role="combobox"');
      expect(html).toContain('cmdk-list=""');
      expect(html).toContain('cmdk-group-heading=""');
    }
  });

  it("keeps cellar and tap tiles actionable", () => {
    const cellar = markup(createElement(CellarMapView, { model: cellarMapBrewer }));
    const taps = markup(createElement(TapBoardView, {
      state: tapBoard, skus: tapBoardSkus, timeZone: DEMO_TIME_ZONE,
      navigation: { locations: [{ value: "taproom", label: "Taproom" }], location: "taproom" },
    }));
    expect(cellar.match(/<(button|a)\b/g)?.length ?? 0).toBeGreaterThanOrEqual(6);
    expect(taps.match(/<(button|a)\b/g)?.length ?? 0).toBeGreaterThanOrEqual(11);
  });

  it("keeps setup in Settings, not standing-work navigation", () => {
    const more = markup(createElement(MoreView, { rows: moreNavs }));
    for (const label of ["Vendors", "Formats", "Price group", "Settings"]) expect(more).toContain(label);
    for (const label of ["Sale channels", "Locations", "Chat"]) expect(more).not.toContain(label);
    const settings = markup(createElement(SettingsView, { model: settingsDemo }));
    for (const label of ["Sale channels", "Locations", "Import", "Chat"]) expect(settings).toContain(label);
    expect(markup(createElement(ImportView, { model: importPreview }))).toContain("Settings");
    expect(markup(createElement(PlanningView, { model: toPlanningViewProps(planningDemo) }))).toContain("More");
  });

  it("does not put row-editor saves on catalog and pricing registers", () => {
    for (const html of [
      markup(createElement(CatalogView, { model: toCatalogViewProps(catalogBrands) })),
      markup(createElement(FormatsView, { model: toFormatsViewProps(formatsInventory) })),
      markup(createElement(PriceGroupsView, { model: toPriceGroupsViewProps(pricingGrid) })),
    ]) expect(html).not.toMatch(/>Save[^<]*<\/button>/);
  });

  it("lets buyers edit quantities both in the shop and in review", () => {
    const shop = markup(createElement(ShopView, { model: toShopViewProps(ridgelineShop) }));
    const reviewModel = toReviewOrderViewProps(ridgelineReviewOrder);
    const review = markup(createElement(ReviewOrderView, { model: reviewModel }))
      + markup(E.pin(createElement(ReviewOrderFooter, { label: reviewModel.placeVerb })));
    expect(shop.match(/<input[^>]*type="number"/g)!.length).toBeGreaterThanOrEqual(3);
    for (const value of [4, 6, 0]) expect(shop).toContain(`value="${value}"`);
    expect(review.match(/<input[^>]*type="number"/g)).toHaveLength(2);
    expect(plain(review)).toContain("Tax pending");
    expect(plain(review)).toContain("948.00 before tax");
  });

  it("keeps the invoice register's pricing and payment handoff readable", () => {
    const history = markup(createElement(PortalInvoicesView, { model: toPortalInvoicesViewProps(portalInvoicesRidgeline) }));
    expect(history.match(/INV-1042/g)).toHaveLength(1);
    expect(history).not.toContain("INV-0198");
    expect(history).toContain("948");
    expect(history).toContain("Unpaid");
    const payment = markup(createElement(PortalInvoiceView, { model: toPortalInvoiceViewProps(portalInvoiceUnpaid), variant: "pay" }));
    expect(payment).toContain("948");
    const grid = markup(createElement(PriceGroupsView, { model: toPriceGroupsViewProps(pricingGrid) }));
    expect(grid).toContain('value="150.00"');
    expect(grid).not.toContain('value="185.00"');
  });

  it("contains phone format rows and gives POS pages one title", () => {
    const formats = markup(createElement(FormatsView, { model: toFormatsViewProps(formatsInventory) }));
    expect(formats).not.toContain("min-w-max");
    expect(formats).toContain('role="listitem"');
    const menu = markup(createElement(PosMenuView, { model: {
      locations: [], selectedLocationId: "", locationName: "Taproom", items: [], excluded: [], externalItems: [],
    } }));
    const pos = markup(createElement(PointOfSaleView, { model: {
      connected: false, configured: false, merchant: "", state: "Not connected",
    } }));
    expect(menu.match(/<h[12][^>]*>[^<]*(?:POS )?menu/gi)).toHaveLength(1);
    expect(pos.match(/<h[12][^>]*>Point of sale/gi)).toHaveLength(1);
  });

  it("identifies staff with full names and emails without duplicating their address", () => {
    const roster = markup(createElement(TeamView, { model: teamRoster }));
    expect(roster).toContain("Maria Alvarez");
    expect(roster).toContain("maria@demobrewing.com");
    expect(roster).not.toMatch(/[a-z0-9]@(?![a-z0-9.])/i);
    expect(roster).not.toContain("Remove selected member");
    const member = markup(createElement(TeamMemberView, { name: "Dave Chen <dave@demobrewing.com>", savedRoles: ["brewer"] }));
    expect(member).not.toMatch(/data-slot="item-description"[^>]*>[^<]*dave@demobrewing\.com/);
  });

  it("falls back to initials for names and email identities without inventing a photo", () => {
    for (const [name, initials] of [
      ["Maria Alvarez", "MA"], ["Ted", "T"], ["wes@demobrewing.com", "W"],
      ["Maria Alvarez <maria@demobrewing.com>", "MA"], ["Ted <ted@demobrewing.com>", "T"],
    ]) {
      const html = markup(E.face({ name }));
      expect(html).toContain(`>${initials}<`);
      expect(html).not.toContain("<img");
    }
  });

  it("keeps decimal entry and the pinned commit on quantity forms", () => {
    for (const [node, verb] of [
      [createElement(RecordMovementView, { model: toRecordMovementViewProps(recordMovementFestival) }), "Record movement"],
      [createElement(CellarAdditionView, { model: cellarAdditionCitra }), "Record addition"],
      [createElement(CellarTransferView, { model: cellarTransferPlannedBatch }), "Record transfer"],
      [createElement(CycleCountView, { model: cycleCountCans }), "Record count"],
      [createElement(RepackView, { model: repackCase }), "Confirm repack"],
    ] as const) {
      const html = markup(node);
      expect(html).toMatch(/<input[^>]*type="number"/);
      expect(html).toMatch(new RegExp(`data-pin="true"[\\s\\S]*${verb}`));
      for (const [, label] of html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)) expect(label).not.toMatch(/^(?:\d|⌫)$/);
    }
    const values = { observedAt: "2026-09-10T08:10:00", tempF: "68.2", gravity: "1.019", ph: "", note: "" };
    const reading = markup(createElement(FermentationReadingView, {
      formId: "reading", values, identity: { vessel: "FV3" }, unit: "sg", timeZone: "America/New_York",
    }));
    expect(reading).toMatch(/<input[^>]*type="number"/);
    const footer = E.pin(createElement(FermentationReadingActionsView, { formId: "reading", values, unit: "sg", next: true }), READING_PIN);
    expect(markup(footer)).toMatch(/data-pin="true"[\s\S]*Save reading/);
  });

  it("pins Work create commits and puts Depart after the saved route action", () => {
    const order = markup(createElement(NewOrderView, { model: newOrderDraft }));
    const po = markup(createElement(NewPoView, { controls: draftControls(), model: newPoDraft }));
    for (const html of [order, po]) expect(html).toMatch(/data-pin="true"[\s\S]*>Save draft<\/button>/);
    const route = markup(createElement(RouteView, { model: routeAPlan }));
    expect(route).toMatch(/data-pin="true"[\s\S]*Save route plan<\/button>[\s\S]*Depart route<\/button>/);
  });

  it("explains staff-only portal entry and keeps composer questions non-committing", () => {
    const staff = markup(createElement(EntryView, { model: portalStaffOnly }));
    expect(staff).toContain("Back to Today");
    expect(staff).not.toContain("Create brewery");
    const invite = markup(createElement(EntryView, { model: toAcceptInviteViewProps("Demo Brewing", ["warehouse"]) }));
    expect(invite).toMatch(/name/i);
    const question = markup(createElement(ComposerConversationView, { messages: [
      { id: "question", role: "assistant", content: "Which SKU or package?" },
    ] }));
    expect(question).toContain("Which SKU or package?");
    expect(question).not.toMatch(/Commit/);
    expect(markup(createElement(SearchView, { model: searchPalette }))).toContain("SKU");
  });

  it("shows fulfillment, review and reorder actions to portal buyers", () => {
    const shop = markup(createElement(ShopView, { model: toShopViewProps(ridgelineShop) }));
    expect(shop).toContain("Ships from");
    expect(shop).toContain("Review order");
    expect(shop).not.toContain("Review is unavailable");
    const history = markup(createElement(PortalOrdersView, { model: toPortalOrdersViewProps(portalOrdersList) }));
    expect(history).toContain("ORD-0225");
    expect(history).toContain("Reorder");
    expect(markup(createElement(PortalOrderView, { model: toPortalOrderViewProps(portalOrderChangedAfterConfirm) }))).toContain("Reorder");
    expect(markup(createElement(ShipView, { model: toShipViewProps(orderShipOnDelivery), invoiceTiming: 1 }))).not.toContain("isn't available yet");
  });

  it("puts steppers on quantity rows and leaves shipping and short-pick reasons unchosen", () => {
    for (const html of [
      markup(createElement(PickView, { model: toPickViewProps(orderPick) })),
      markup(createElement(ReceivePoView, { controls: receiptControls(), model: receivePoSent })),
      markup(createElement(ReturnCreditView, { model: toReturnCreditViewProps(orderReturnCredit) })),
      markup(createElement(NewOrderView, { model: newOrderDraft })),
      markup(createElement(SchedulePackagingRunView, { model: schedulePackagingRun })),
    ]) expect(html).toContain('aria-label="Decrease ');
    for (const html of [
      markup(createElement(ShortPickView, { model: toShortPickViewProps(orderShortPick) })),
      markup(createElement(ShipView, { model: toShipViewProps(orderShipInvoice) })),
    ]) {
      expect(html).toMatch(/Reason/);
      expect(html).toMatch(/required/);
      expect(html).not.toMatch(/>damaged</);
    }
  });

  it("places page-create actions before list records and keeps help beside the title", () => {
    const helped = markup(E.back("More", "Catalog", undefined, "/more", E.help("Catalog holds your brands.")));
    expect(helped).toMatch(/<h1[^>]*>Catalog<\/h1>/);
    expect(helped).toMatch(/<button[^>]*aria-label="About this page"/);
    expect(helped).not.toContain('role="note"');
    for (const [node, action] of [
      [createElement(OrdersView, { model: toOrdersListViewProps(ordersWorkList) }), "New order"],
      [createElement(TransfersView, { model: toTransfersViewProps(transfersList) }), "New transfer"],
      [createElement(BatchesView, { model: toBatchesViewProps(batchesBrewer) }), "New batch"],
      [createElement(PackagingRunsView, { model: toPackagingRunsViewProps(packagingRuns, DEMO_TIME_ZONE) }), "Schedule run"],
      [createElement(PurchaseOrdersView, {
        model: toPurchaseOrdersViewProps(purchaseOrdersWarehouse),
        createAction: E.btn("New PO", "p", "/purchase-orders/new"),
      }), "New PO"],
      [createElement(RoutesView, { model: toRoutesViewProps(routesDriver) }), "New route"],
      [createElement(LocationsView, { model: toLocationsViewProps(locationsList) }), "Add location"],
      [createElement(CatalogView, { model: toCatalogViewProps(catalogBrands) }), "New brand"],
      [createElement(RecipesView, { model: toRecipesViewProps(recipesList) }), "New recipe"],
      [createElement(PriceGroupsView, { model: toPriceGroupsViewProps(pricingGrid) }), "New price group"],
    ] as const) {
      const html = markup(node);
      expect(html).toMatch(new RegExp(`md:flex-row[^>]*>[\\s\\S]*${action}`));
      const at = html.indexOf(`>${action}<`);
      expect(at).toBeGreaterThan(-1);
      const item = html.indexOf('data-slot="item"');
      if (item !== -1) expect(at).toBeLessThan(item);
    }
    for (const node of [createElement(MeView, { model: meMaria }), createElement(PortalMeView, { model: toPortalMeViewProps(portalMeRidgeline) })]) {
      expect(markup(node)).toMatch(/md:flex[\s\S]*Change password[\s\S]*Sign out/);
    }
    expect(markup(createElement(PortalMeView, { model: toPortalMeViewProps(portalMeRidgeline) }))).toContain("Switch to dark mode");
    const firstRun = markup(createElement(FirstRunView, { model: firstRunDemo }));
    expect(firstRun).not.toMatch(/md:flex-row[^>]*>[\s\S]*Set up Demo Brewing[\s\S]*Add location/);
    expect(firstRun).toContain(">Add location<");
  });

  it("says Work is a short list, without naming tabs a wide window hides", () => {
    expect(helpTexts(createElement(WorkView, { model: toWorkViewProps(workWarehouse) })).Queue).toBe("Only what needs attention, not every record.");
  });

  it("uses tabs for Work kinds, multiple toggles for staff roles and a link for password recovery", () => {
    for (const [node, title] of [
      [createElement(WorkView, { model: toWorkViewProps(workWarehouse) }), "Work"],
      [createElement(OrdersView, { model: toOrdersListViewProps(ordersWorkList) }), "Orders"],
      [createElement(TransfersView, { model: toTransfersViewProps(transfersList) }), "Transfers"],
      [createElement(BatchesView, { model: toBatchesViewProps(batchesBrewer) }), "Batches"],
      [createElement(PackagingRunsView, { model: toPackagingRunsViewProps(packagingRuns, DEMO_TIME_ZONE) }), "Packaging"],
      [createElement(PurchaseOrdersView, { model: toPurchaseOrdersViewProps(purchaseOrdersWarehouse) }), "Purchase orders"],
      [createElement(RoutesView, { model: toRoutesViewProps(routesDriver) }), "Deliveries"],
    ] as const) {
      const html = markup(node);
      expect(html).toContain('role="tablist"');
      expect(html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1]).toBe(title);
    }
    for (const node of [
      createElement(ChatSettingsView, {
        health: chatConnected, timezone: "America/New_York", readingDueHours: 24, previewFixtures: CHAT_PREVIEW_FIXTURES,
      }),
      createElement(TaproomVarianceView, { model: taproomVariance }),
    ]) expect(markup(node)).toContain("tablist");
    const member = markup(createElement(TeamMemberView, { name: "Brewer <brewer@example.test>", savedRoles: ["brewer"] }));
    expect(member).toContain('aria-label="Roles"');
    expect(member).toContain('data-slot="toggle-group-item"');
    expect(member).not.toContain('data-slot="select-trigger"');
    expect(member).not.toContain('role="switch"');
    expect(markup(createElement(EntryView, { model: signIn }))).toMatch(/<a [^>]*>Forgot password\?<\/a>/);
    const move = markup(createElement(RecordMovementView, { model: toRecordMovementViewProps(recordMovementFestival) }));
    expect(move).toContain("md:hidden");
    expect(move).toContain("hidden md:block");
  });

  it("uses calendar pickers with hidden native validation fields in operational forms", () => {
    for (const node of [
      createElement(NewOrderView, { model: newOrderDraft }),
      createElement(ScheduleBatchView, { model: scheduleBatchHazy }),
      createElement(SchedulePackagingRunView, { model: schedulePackagingRun }),
      createElement(ReceivePoView, { controls: receiptControls(), model: receivePoSent }),
      createElement(BrewDayView, { model: brewTurnModel(brewDayTurnsHazy) }),
    ]) {
      const html = markup(node);
      expect(html).toContain('data-slot="popover-trigger"');
      for (const [input] of html.matchAll(/<input[^>]*type="date"[^>]*>/g)) {
        expect(input).toContain('class="sr-only"');
        expect(input).toContain('tabindex="-1"');
      }
    }
  });

  it("records payments against MGR's balance and requires a reason to void", () => {
    const model = toInvoiceViewProps(invoiceLocalPartlyPaid);
    expect(model.paymentBalanceCents).toBe(31500);
    const invoice = markup(createElement(InvoiceView, { model }));
    expect(invoice).toContain("Record payment");
    expect(invoice).toContain("Void");
    const payment = markup(createElement(RecordPaymentView, {
      value: { amount: "315.00", receivedOn: "2026-10-04", method: "check", reference: "1190" },
      maxCents: 31500, maxDate: "2026-10-04", quickbooksConnected: true,
    }));
    expect(payment).toContain("Record payment");
    expect(payment).toContain("This invoice will not be sent to QuickBooks while it has payments recorded in MGR.");
    expect(payment).toMatch(/aria-label="Amount \(\$\)"[^>]*max="315"/);
    const voiding = markup(createElement(VoidPaymentView, { paymentId: "payment", amount: "$300.00" }));
    expect(voiding).toContain("Confirm void");
    expect(voiding).toContain("The $300.00 payment stays on the invoice");
    expect(voiding).toMatch(/aria-label="Reason"[^>]*required/);
    const value = { amount: "315.00", receivedOn: "2026-10-04", method: "check" as const, reference: "" };
    expect(invoicePaymentReason(value, 31500, "2026-10-04")).toBeNull();
    expect(invoicePaymentReason({ ...value, receivedOn: "2026-01-01" }, 31500, "2026-10-04")).toBeNull();
    expect(invoicePaymentReason({ ...value, amount: "315.01" }, 31500, "2026-10-04")).not.toBeNull();
    expect(invoicePaymentReason({ ...value, receivedOn: "2026-10-05" }, 31500, "2026-10-04")).not.toBeNull();
    expect(invoicePaymentReason({ ...value, method: "" }, 31500, "2026-10-04")).not.toBeNull();
  });

  it("keeps page help beside headings rather than repeating the introduction on the page", () => {
    for (const [node, intro] of [
      [createElement(AgentActivityView, { rows: [] }), "What agents and Ask MGR did here"],
      [createElement(ConnectedAgentsView, { agents: [] }), "Agents connected to your account act as you"],
      [createElement(ChatPersonalPreferencesView, { preferences: personalChatPreferences }), "These switches change only your personal Slack reminders"],
      [createElement(LocationsView, { model: toLocationsViewProps(locationsList) }), "Locations cannot be deleted or archived"],
      [createElement(PriceGroupsView, { model: toPriceGroupsViewProps(pricingGrid) }), "Price groups down, formats across"],
      [createElement(WaterProfilesView, { model: toWaterProfilesViewProps({ profiles: waterProfiles }) }), "Water profiles cannot be deleted or archived"],
    ] as const) {
      const html = markup(node);
      expect(html).toMatch(/<h1[^>]*>[^<]*<\/h1><button[^>]*aria-label="About this page"/);
      expect(html).not.toContain(intro);
      expect(helpTexts(node)["this page"]).toContain(intro);
    }
  });

  it("counts split tanks once and excludes other recipes from fermentation and as-brewed history", () => {
    const basis = { version: 2, predicted: null, assumedEfficiency: 0.72, assumedAttenuation: 0.78 };
    const own: RecipeOutcome = {
      ...basis, batchId: "batch", batchNo: 1, brewedOn: "2026-09-01", closed: true,
      ogPlato: 15, fgPlato: 3, abv: 6.2, apparentAttenuation: 0.8,
      brewhouseEfficiency: 0.68, sameGrainBill: true, vessel: "FV1",
    };
    const split = [own, { ...own, vessel: "FV2", fgPlato: 3.5, apparentAttenuation: 0.77 }];
    expect(outcomeSummary(split, basis)).toBeUndefined();
    const other: RecipeOutcome = {
      ...own, batchId: "other", batchNo: 2, recipeName: "Session IPA", vessel: undefined,
      ogPlato: 14, fgPlato: null, abv: null, apparentAttenuation: null, brewhouseEfficiency: 0.7,
    };
    const actuals = outcomeTable([...split, other], "plato", basis)!;
    expect(actuals.batches).toBe(1);
    expect(actuals.rows.map(row => row.tag)).toEqual(["in FV1", "in FV2", "as Session IPA"]);
    expect(actuals.rows[2].cells.map(cell => cell.measured)).toEqual(["14.0", "", "", "", "70%"]);
    expect(outcomeSummary([...split, other], basis)).toBe(
      "This grain bill, 2 batches across 2 recipes: efficiency 68–70% against 72% assumed.",
    );
    expect(recipeHistory([...split, other], 2, 3).map(row => row.title)).toEqual(["B-0001"]);
  });

  it("shows missing hop alpha acid as a lower bound or no IBU, never a guessed figure", () => {
    const complete = {
      name: "Magnum", category: "hop", stage: "boil", perBblQty: 0.1, unit: "lb", timingMinutes: 60, alphaAcid: 12,
    };
    const missing = { ...complete, name: "Citra", alphaAcid: null };
    const lowerBound = figureStrip({
      ogPlato: 15, fgPlato: 3, abv: 6,
      ibu: recipeIbu({ ogPlato: 15, lines: [complete, missing] }),
    }, "plato", { saved: true });
    expect(lowerBound.figures).toContainEqual([expect.stringMatching(/^≥ \d+$/), "IBU"]);
    expect(lowerBound.notes.join(" ")).toContain("no alpha acid: Citra");
    expect(lowerBound.notes.join(" ")).toContain("Refresh from Materials");
    const noIbu = figureStrip({
      ogPlato: 15, fgPlato: 3, abv: 6,
      ibu: recipeIbu({ ogPlato: 15, lines: [missing] }),
    }, "plato", { saved: true });
    expect(noIbu.figures.map(([, label]) => label)).not.toContain("IBU");
    expect(noIbu.notes.join(" ")).toContain("IBU not estimated: no alpha acid: Citra");
  });

  it("shows delivered stop facts without adding an order lifecycle state", () => {
    const staff = toOrderViewProps({
      ...orderPickedRestock,
      order: { ...orderPickedRestock.order, status: "shipped", needs_restock: false },
      deliveryOutcome: "delivered",
    });
    expect(markup(createElement(OrderView, { model: staff }))).toContain("Delivered");
    expect(helpTexts(createElement(OrderView, { model: staff })).History).toBe(`Times are in brewery time, ${staff.timeZone}.`);
    expect(buyerStatus("shipped", "2026-09-10", "Sep 11, 2026")).toBe("Shipped Sep 11, 2026");
    expect(buyerStatus("cancelled", "2026-09-10")).toBe("Cancelled");
  });

  it("keeps competing filled commits out of operational forms", () => {
    for (const node of [
      createElement(TodayView, { model: toTodayViewProps(todayWarehouse) }),
      createElement(TodayView, { model: toTodayViewProps(todayTaproom) }),
      createElement(OrderView, { model: toOrderViewProps(orderPickedRestock) }),
      createElement(WeeklyCountView, { model: weeklyCount }),
      createElement(ScheduleBatchView, { model: scheduleBatchHazy }),
      createElement(RouteView, { model: routeAPlan }),
      createElement(PlanningView, { model: toPlanningViewProps(planningDemo) }),
    ]) {
      const buttons = markup(node).match(/<button\b[^>]*>/g) ?? [];
      const primary = buttons.filter(button =>
        /data-variant="(?:default|irreversible)"/.test(button)
        && !/\sdisabled(?:=["'][^"']*["'])?(?=[\s>])/.test(button)
        && !/data-size="icon"/.test(button)
        && !/data-slot="toggle-group-item"/.test(button),
      );
      expect(primary.length).toBeLessThanOrEqual(1);
    }
  });
});
