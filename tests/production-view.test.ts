// tests/production-view.test.ts — Batches, Brew day, packaging close, and
// recipe adapters plus HTML. Views own no sample data. Live NewBatchForm /
// RecordBrewDayForm / CloseRunForm / RecipeEditor stay wrappers.
import { readFileSync } from "node:fs";
import type { ReactNode } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { helpTexts } from "./help-texts";
import { RecipeNumbersView } from "../components/mgr/views/recipe-numbers";
import { BatchesView } from "../components/mgr/views/batches";
import { BrewDayView } from "../components/mgr/views/brew-day";
import { BrewPrepView } from "../components/mgr/views/brew-prep";
import { BrewTimelineView } from "../components/mgr/views/brew-timeline";
import { ClosePackagingRunView } from "../components/mgr/views/close-packaging-run";
import { RecipeView } from "../components/mgr/views/recipe";
import { RecipesView } from "../components/mgr/views/recipes";
import { RunClosedView } from "../components/mgr/views/run-closed";
import { ScheduleBatchView } from "../components/mgr/views/schedule-batch";
import { VesselDetailView } from "../components/mgr/views/vessel-detail";
import {
  batchesBrewer, brewDayHazy, brewDayTurnsHazy, brewPrepQuarry, brewTimelineQuarry, recipeHazyV4, recipesList,
  runClosedHazy, scheduleBatchHazy, vesselFv3, vesselNew, cellarTransferPils, cellarAdditionCitra,
} from "./fixtures/production";
import { toBatchesViewProps, batchesFromQuery, type BatchListRow } from "../lib/mgr/batches-view";
import { batchReleaseForms, type ReleaseBatchRow, type ReleaseRow } from "../lib/mgr/release-view";
import { CHANGE_PLAN_ID } from "../lib/mgr/brew-prep-view";
import { brewTurnModel, canRecordBrewDay, vesselOptions } from "../lib/mgr/brew-day-view";
import { hasPackagingMaterials } from "../lib/mgr/packaging-actuals";
import { PlanActions } from "../components/mgr/views/plan-actions";
import { toRecipesViewProps } from "../lib/mgr/recipes-view";
import { formatVesselReading } from "../lib/mgr/vessel-detail-view";
import { cellarReadings, nextTankOccupancy, toCellarMapViewProps } from "../lib/mgr/cellar-map-view";
import { CellarMapView } from "../components/mgr/views/cellar-map";
import { CellarTransferView } from "../components/mgr/views/cellar-transfer";
import { CellarAdditionView } from "../components/mgr/views/cellar-addition";

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));

describe("Production dates (#991)", () => {
  it("prints packaged, best-by, planned and brewed days in the one date format", () => {
    const closed = htmlOf(createElement(RunClosedView, { model: { ...runClosedHazy, lot: { ...runClosedHazy.lot!, best_by: "2027-03-04" } } }));
    expect(closed).toContain("Sep 5, 2026");
    expect(closed).toContain("Mar 4, 2027");
    // created_at is an instant: 02:00 UTC on Sep 6 is still Sep 5 in New York.
    const history = htmlOf(createElement(RunClosedView, { model: { ...runClosedHazy, timeZone: "America/New_York", records: [{ ...runClosedHazy.records![0]!, created_at: "2026-09-06T02:00:00Z" }] } }));
    expect(history).toMatch(/Original close<[^]*?Sep 5, 2026/);
    expect(history).not.toContain("2026-09-06");
    expect(htmlOf(createElement(ClosePackagingRunView, { model: { title: "Run", state: "Scheduled", plannedOn: "2026-09-28" } }))).toContain("Sep 28, 2026");
    const brewed = htmlOf(createElement(BrewDayView, { model: { ...brewDayHazy, recorded: true } }));
    expect(brewed).toContain("Sep 4, 2026");
    expect(brewed).not.toMatch(/Brewed on<[^]*?2026-09-04/);
  });
});
const src = (file: string) => readFileSync(file, "utf8");

it("cellar derives fills from occupancy and keeps links explicit", () => {
  const vessels = [{ id: "v1", name: "Actual tank", capacity_bbl: 10, kind: "fermenter" as const }, { id: "v2", name: "Empty tank", capacity_bbl: 5, kind: "fermenter" as const }];
  const occupancies = [{ vessel_id: "v1", occupancy_id: "o1", brand_name: null, started_at: "2026-09-01T12:00:00Z", bbl: 2.5 }];
  const model = toCellarMapViewProps(vessels, occupancies);
  expect(model.tiles[0]).toMatchObject({ fill: 25, detail: "No brand yet", volume: "2.5 / 10 bbl", reading: "No readings yet", href: undefined });
  // An empty tank says so in one line: no volume, reading or fill bar.
  expect(model.tiles[1]).toEqual({ name: "Empty tank", group: "Fermenters", detail: "5 bbl", href: undefined });
  expect(htmlOf(createElement(CellarMapView, { model })).match(/aria-label="Fill"/g)).toHaveLength(1);
  const live = toCellarMapViewProps(vessels, occupancies, { o1: { text: "Actual reading", at: "2026-09-01T12:00:00Z" } }, { v1: "/cellar/vessels/v1" });
  expect(htmlOf(createElement(CellarMapView, { model: live }))).toContain('href="/cellar/vessels/v1"');
  expect(htmlOf(createElement(CellarMapView, { model }))).not.toContain('href="/cellar');
  expect(toCellarMapViewProps([{ ...vessels[0], capacity_bbl: 0 }], occupancies).tiles[0].fill).toBeUndefined();
});

it("#1516 puts Complete batch with the cellar actions above the tiles, which fill a wide screen", () => {
  const model = toCellarMapViewProps([{ id: "v1", name: "FV1", capacity_bbl: 10, kind: "fermenter" as const }], [{ vessel_id: "v1", occupancy_id: "o1", brand_name: null, started_at: "2026-09-01T12:00:00Z", bbl: 2 }]);
  const html = htmlOf(createElement(CellarMapView, { model }));
  expect(html.indexOf(">Complete batch</button>")).toBeLessThan(html.indexOf("FV1"));
  expect(html).toContain("md:grid-cols-[repeat(auto-fill,minmax(210px,1fr))]");
});

describe("cellar first-vessel setup (#1254)", () => {
  it("puts the primary Add vessel action inside the empty state", () => {
    const model = { ...toCellarMapViewProps([], []), addHref: "/cellar/vessels/new", brewHref: "/batches" };
    const html = htmlOf(createElement(CellarMapView, { model }));
    expect(html).toContain("No vessels yet");
    expect(html).toMatch(/data-slot="empty-content"[^]*?data-variant="default"[^]*?href="\/cellar\/vessels\/new"[^>]*>Add vessel<\/a>/);
    expect(html.match(/>Add vessel<\/a>/g)).toHaveLength(1);
    expect(html).not.toContain("Start a brew day in Batches");
    // The disabled Reading, Transfer and Addition still say why (#1122).
    expect(html).toContain("No tank holds beer");
  });

  it("keeps vessel creation admin-only even in the empty state", () => {
    const model = { ...toCellarMapViewProps([], []), addHref: null, brewHref: "/batches" };
    const html = htmlOf(createElement(CellarMapView, { model }));
    expect(html).toContain("No vessels yet");
    expect(html).not.toContain("Add vessel");
    expect(html).not.toContain("Start a brew day in Batches");
  });
});

describe("vessels are admin-managed", () => {
  it("a brewer reads vessel facts as text, with no Save or Delete", () => {
    const html = htmlOf(createElement(VesselDetailView, { model: vesselFv3, editable: false, remove: "Delete vessel" }));
    expect(html).toContain(vesselFv3.name);
    expect(html).toContain("Capacity (bbl)");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("Save vessel");
    expect(html).not.toContain("Delete vessel");
  });

  it("keeps Delete vessel in its own bordered section after Save vessel (#1481)", () => {
    const html = htmlOf(createElement(VesselDetailView, { model: vesselFv3, remove: createElement("button", { type: "button" }, "Delete FV3") }));
    expect(html.indexOf("Save vessel")).toBeGreaterThan(-1);
    expect(html.indexOf("Save vessel")).toBeLessThan(html.indexOf("Delete FV3"));
    expect(html).toMatch(/<section aria-label="Delete vessel" class="[^"]*border-t[^"]*">[\s\S]*Delete FV3/);
    expect(htmlOf(createElement(VesselDetailView, { model: vesselFv3 }))).not.toContain('aria-label="Delete vessel"');
  });

  it("a retired vessel says so", () => {
    expect(htmlOf(createElement(VesselDetailView, { model: { ...vesselFv3, retired: true } }))).toContain("Retired: ");
    expect(htmlOf(createElement(VesselDetailView, { model: vesselFv3 }))).not.toContain("Retired: ");
  });

  it("hides Add vessel when its href is null", () => {
    const model = toCellarMapViewProps([{ id: "v1", name: "Tank", capacity_bbl: 10, kind: "fermenter" as const }], []);
    expect(htmlOf(createElement(CellarMapView, { model }))).toContain("Add vessel");
    expect(htmlOf(createElement(CellarMapView, { model: { ...model, addHref: null } }))).not.toContain("Add vessel");
  });

  it("Batches has no vessel setup: tanks are added and edited from Cellar", () => {
    const markup = htmlOf(createElement(BatchesView, { model: toBatchesViewProps(batchesBrewer) }));
    expect(markup).toMatch(/data-variant="default"[^>]*>New batch</);
    for (const gone of ["Vessel setup", ">Vessels<", "Add vessel", "No vessels yet"]) expect(markup).not.toContain(gone);
    expect(src("app/(app)/batches/page.tsx")).not.toContain("list_vessels");
  });
});

it("vessel readings preserve optional measurements and do not invent actors", () => {
  const reading = { id: "r1", at: "2026-09-12", temp_f: 68, gravity_plato: null, ph: null, note: null };
  expect(formatVesselReading(reading, "plato")).toBe("68 °F");
  const html = htmlOf(createElement(VesselDetailView, { model: { ...vesselFv3, occupancy: undefined, readings: { history: [{ key: "r1", title: reading.at, detail: "68 °F" }] } }, submitting: true, messages: "Save failed", footer: null }));
  expect(html).toContain(">Empty<");
  expect(html).toContain("Save failed");
  expect(html).toContain("disabled");
  expect(html).not.toContain("Save vessel");
  expect(html).not.toContain("Dana");
});

describe("Batches view", () => {
  it("groups returned lifecycle facts without inventing readings or hiding closed batches", () => {
    const base: BatchListRow = { id: "planned", batch_no: null, planned_on: "2026-09-12", planned_bbl: 12.5, brewed_on: null, closed_at: null, cancelled_at: null, brand_name: null, recipe_name: null, vessel_name: "Actual tank", active_occupancies: [] };
    expect(batchesFromQuery([base]).planned?.[0].href).toBeUndefined();
    const model = toBatchesViewProps(batchesFromQuery([base, { ...base, id: "active", brewed_on: "2026-09-12", knockout_bbl: 11.9, vessel_name: null }, { ...base, id: "closed", brewed_on: "2026-09-11", closed_at: "2026-09-12", knockout_bbl: 15, vessel_name: null }], { batch: id => `/batches/${id}` }));
    // Facts arrive as fields, never as one delimited sentence; missing brand and recipe stay null.
    expect(model.planned[0]).toEqual({ key: "planned", batchNo: "Batch", brand: null, recipe: null, plannedOn: "Sep 12, 2026", barrels: 12.5, vessel: "Actual tank", href: "/batches/planned" });
    expect(model.active[0]).toMatchObject({ href: "/batches/active", readings: [], barrels: 11.9 });
    expect(model.completed?.[0]).toMatchObject({ key: "closed", barrels: 15 });
    expect(model.completed?.[0].readings).toBeUndefined();
    const html = htmlOf(createElement(BatchesView, { model, workHrefs: { all: "/work", batches: "/batches" } }));
    for (const text of ["Planned", "Active", "Completed", "Not in a tank", "Actual tank", "No brand yet", "No recipe", "Sep 12, 2026", "12.5"]) expect(html).toContain(text);
    expect(html).not.toContain("2026-09-12");
    expect(html).not.toContain("°P");
    expect(html).toContain('href="/batches"');
    expect(html).not.toContain('href="/orders"');
    // The row link already opens the batch; no Brew button repeats it (#1512).
    expect(html).not.toMatch(/>Brew</);
  });
  it("offers Release for ordering on a batch a release can draw on, and reads Released once it is", () => {
    const base: BatchListRow = { id: "planned", batch_no: 12, planned_on: "2026-12-01", planned_bbl: 17, brewed_on: null, closed_at: null, cancelled_at: null, brand_name: "Stout", recipe_name: null, vessel_name: null, active_occupancies: [] };
    const batches = [base, { ...base, id: "no-brand", batch_no: 14, brand_name: null }, { ...base, id: "active", batch_no: 13, brewed_on: "2026-11-20" }];
    const sku = (batch_id: string, batch_no: number): ReleaseBatchRow => ({ batch_id, batch_no, sku_id: "s-keg", planned_bbl: 17, wholesale_bbl: null, needed_by: "2026-12-04", skus: { name: "Stout · keg", brands: { name: "Stout" } } });
    const released: ReleaseRow = { id: "r1", batch_id: "active", batch_no: 13, sku_id: "s-keg", sku_name: "Stout · keg", qty: null, ships_from: "2026-12-04", orders_close_on: null, withdrawn_at: null, ready_on: "2026-12-04", open: true, cancelled: false, confirmed: 0, preordered: 0, remaining: 0 };
    const model = toBatchesViewProps(batchesFromQuery(batches, undefined, { unit: "plato" }, batchReleaseForms([sku("planned", 12), sku("active", 13)], "2026-11-18", [released])));
    expect(model.planned[0].release).toMatchObject({ batchId: "planned", released: false, wholesaleBbl: "12.75" });
    // A batch no release can draw on (here, no brand) has nothing to offer.
    expect(model.planned[1].release).toBeUndefined();
    expect(model.active[0].release?.released).toBe(true);
    const html = htmlOf(createElement(BatchesView, { model, releaseAction: release => `form for ${release.title}` }));
    expect(html).toContain("Ordering");
    expect(html).toContain("form for B-0012 · Stout");
    expect(html).toContain(">Released<");
    const closedModel = toBatchesViewProps(batchesFromQuery([batches[2]], undefined, { unit: "plato" },
      batchReleaseForms([sku("active", 13)], "2026-11-28", [{ ...released, open: false, orders_close_on: "2026-11-27" }])));
    const closedHtml = htmlOf(createElement(BatchesView, { model: closedModel }));
    expect(closedHtml).toContain("Ordering closed");
    expect(closedHtml).not.toContain("Release for ordering");
    // Staff who cannot release load no forms, and the register has no Ordering column.
    expect(htmlOf(createElement(BatchesView, { model: toBatchesViewProps(batchesFromQuery(batches)) }))).not.toContain("Ordering");
  });
  it("keeps empty later history pages visible so either batch group can navigate back", () => {
    const model = toBatchesViewProps(batchesFromQuery([]));
    const html = htmlOf(createElement(BatchesView, {
      model, createAction: null, cancelledOpen: true,
      completedPagination: { currentPage: 3 },
      cancelledPagination: { currentPage: 2 },
    }));
    expect(html).toContain('aria-label="Completed batches"');
    expect(html).toMatch(/<details\b[^>]*\bopen=""/);
    expect(html).toContain("Cancelled (0)");
    expect(html).not.toContain("No batches yet");
  });
  it("says a page past the last has no batches and links back to page 1, in either group", () => {
    const model = toBatchesViewProps(batchesFromQuery([]));
    const html = htmlOf(createElement(BatchesView, {
      model, createAction: null, cancelledOpen: true,
      completedPagination: { currentPage: 99, pages: [{ number: 1, href: "/batches?completedPage=1#completed" }] },
      cancelledPagination: { currentPage: 7, pages: [{ number: 1, href: "/batches?cancelledPage=1#cancelled" }] },
    }));
    expect(html.match(/No batches on this page/g)).toHaveLength(2);
    expect(html).toMatch(/href="\/batches\?completedPage=1#completed"[^>]*>Go to page 1</);
    expect(html).toMatch(/href="\/batches\?cancelledPage=1#cancelled"[^>]*>Go to page 1</);
    // Each group is the target its page links land on.
    expect(html).toContain('id="completed"');
    expect(html).toContain('id="cancelled"');
  });
  it("dates Active by brew day and Completed by completion day, in the brewery's zone", () => {
    const base: BatchListRow = { id: "a", batch_no: 1, planned_on: "2026-09-01", planned_bbl: 10, brewed_on: "2026-09-03", closed_at: null, cancelled_at: null, brand_name: null, recipe_name: null, vessel_name: null, active_occupancies: [] };
    // 02:00 UTC on Oct 2 is still Oct 1 in New York.
    const rows = [base, { ...base, id: "c", closed_at: "2026-10-02T02:00:00Z" }, { ...base, id: "p", brewed_on: null }];
    const snapshot = batchesFromQuery(rows, undefined, { unit: "plato", timeZone: "America/New_York" });
    expect(snapshot.active?.[0]).toMatchObject({ plannedOn: "Sep 1, 2026", brewedOn: "Sep 3, 2026" });
    expect(snapshot.completed?.[0]).toMatchObject({ completedOn: "Oct 1, 2026" });
    const html = htmlOf(createElement(BatchesView, { model: toBatchesViewProps(snapshot) }));
    const section = (title: string) => html.slice(html.indexOf(`>${title}<`));
    expect(section("Active")).toMatch(/^[^]*?>Brewed on<[^]*?Sep 3, 2026/);
    expect(section("Completed")).toMatch(/^[^]*?>Completed on<[^]*?Oct 1, 2026/);
    expect(html.slice(0, html.indexOf(">Active<"))).toContain(">Planned on<");
    expect(html.slice(html.indexOf(">Active<"))).not.toContain(">Planned on<");
  });
  it("marks a planned batch dated before the brewery's day overdue and links it to its open Change plan (#1582)", () => {
    const base: BatchListRow = { id: "late", batch_no: 3, planned_on: "2026-09-12", planned_bbl: 10, brewed_on: null, closed_at: null, cancelled_at: null, brand_name: null, recipe_name: null, vessel_name: null, active_occupancies: [] };
    const rows = [base, { ...base, id: "today", planned_on: "2026-10-28" }, { ...base, id: "brewed", brewed_on: "2026-09-12" }, { ...base, id: "gone", cancelled_at: "2026-09-13" }];
    const hrefs = { batch: (id: string) => `/batches/${id}` };
    const model = toBatchesViewProps(batchesFromQuery(rows, hrefs, { unit: "plato", today: "2026-10-28" }));
    expect(model.planned[0]).toMatchObject({ key: "late", overdue: true, href: `/batches/late#${CHANGE_PLAN_ID}` });
    expect(model.planned[1]).toMatchObject({ key: "today", href: "/batches/today" });
    expect(model.planned[1].overdue).toBeUndefined();
    expect(model.active[0].overdue).toBeUndefined();
    expect(model.cancelled?.[0].overdue).toBeUndefined();
    // No brewery day (the inventory's query fixtures): nothing is overdue.
    expect(batchesFromQuery([base], hrefs).planned?.[0]).toMatchObject({ href: "/batches/late" });
    const html = htmlOf(createElement(BatchesView, { model }));
    // One overdue row, drawn once in the table and once in the phone list.
    expect(html.match(/>Overdue</g)).toHaveLength(2);
    expect(html).toContain(`href="/batches/late#${CHANGE_PLAN_ID}"`);
  });
  it("does not allow live JSX to replace the planned and active lists", () => {
    const page = src("app/(app)/batches/page.tsx");
    expect(page).not.toMatch(/\blist=|\bfooter=|tabs=\{null\}/);
  });
  it("titles the fixture and live Batches lists alike", () => {
    const model = toBatchesViewProps(batchesBrewer);
    expect(model.title).toBe("Batches");
    expect(batchesFromQuery([]).title).toBe("Batches");
    expect(model.workChipIndex).toBe(3);
  });



  it("the live Batches page mounts BatchesView and slots NewBatchForm", () => {
    const page = src("app/(app)/batches/page.tsx");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/batches"/);
    expect(page).toMatch(/<BatchesView\b/);
    expect(page).toMatch(/<NewBatchForm\b/);
    expect(page).not.toMatch(/ScheduleBatchView/);
  });
});

describe("New batch sheet", () => {

  it("renders Schedule batch with no in-sheet title or back link (#1120, #1127)", () => {
    const view = createElement(ScheduleBatchView, { model: scheduleBatchHazy });
    expect(helpTexts(view)["Planned barrels"]).toBe("Kept to three decimal places.");
    const html = htmlOf(view);
    expect(html).toMatch(/>Schedule batch</);
    expect(html).not.toMatch(/<h1\b|<a\b/);
    expect(html).toMatch(/Note · optional/);
  });

  it("the live new-batch wrapper mounts the shared controlled body", () => {
    const form = src("app/(app)/batches/new-batch-form.tsx");
    expect(form).toMatch(/from "@\/components\/mgr\/views\/schedule-batch"/);
    expect(form).toMatch(/<ScheduleBatchView\b/);
    expect(form).toMatch(/controls=\{controls\}/);
    expect(form).not.toMatch(/<Label\b|<Input\b|<Select\b/);
  });
});

describe("Brew day view", () => {
  it("folds Change plan at the foot of both planned tabs, after the form that saves or records", () => {
    const planActions = createElement(PlanActions, { plannedOn: "2026-10-22" });
    for (const html of [htmlOf(createElement(BrewPrepView, { model: brewPrepQuarry, planActions })), htmlOf(createElement(BrewTimelineView, { model: brewTimelineQuarry, planActions }))]) {
      for (const label of ["Reschedule or cancel", "Change plan", "Reschedule", "Cancel plan"]) expect(html).toContain(label);
      expect(html.search(/<summary[^>]*>Reschedule or cancel/)).toBeGreaterThan(html.lastIndexOf("</form>"));
      expect(html.indexOf("Planned")).toBeLessThan(html.indexOf("<form"));
      // On time, the fold stays closed.
      expect(html).not.toMatch(/<details[^>]*\bopen[^>]*><summary[^>]*>Reschedule or cancel/);
    }
  });
  it("opens Change plan on an overdue plan, at the anchor the Batches row links to (#1582)", () => {
    const planActions = createElement(PlanActions, { plannedOn: "2026-10-22" });
    for (const html of [htmlOf(createElement(BrewPrepView, { model: { ...brewPrepQuarry, overdue: true }, planActions })), htmlOf(createElement(BrewTimelineView, { model: { ...brewTimelineQuarry, overdue: true }, planActions }))]) {
      expect(html).toMatch(new RegExp(`<details(?=[^>]*\\bid="${CHANGE_PLAN_ID}")(?=[^>]*\\bopen)[^>]*><summary[^>]*>Reschedule or cancel`));
    }
  });
  it("draws Cancel plan as a small control beside Reschedule, not a full-width button (#995)", () => {
    const html = htmlOf(createElement(PlanActions, { plannedOn: "2026-09-04" }));
    const cancel = /<button[^>]*>Cancel plan<\/button>/.exec(html)?.[0] ?? "";
    expect(cancel).toContain('data-size="sm"');
    expect(html.indexOf("Reschedule")).toBeLessThan(html.indexOf("Cancel plan"));
    expect(html).toMatch(/<div class="flex flex-wrap[^"]*">[\s\S]*Reschedule[\s\S]*Cancel plan/);
  });

  it("rounds a pinned plan's per-bbl quantity the way the recipe page does (#995)", () => {
    const model = { ...brewDayHazy, plan: { ...brewDayHazy.plan!, ingredients: [{ id: "i", material_id: "m", materialName: "2-row", unit: "lb", stage: "mash" as const, per_bbl_qty: 18.181818 }] } };
    const html = htmlOf(createElement(BrewDayView, { model }));
    expect(html).toContain("18.2 lb per bbl");
    expect(html).not.toContain("18.181818");
  });

  const textOf = (html: string) => html.replace(/<[^>]+>/g, "");

  it("Prep and the Brew day timeline list the plan after knockout, totalled for the planned barrels", () => {
    for (const html of [htmlOf(createElement(BrewPrepView, { model: brewPrepQuarry })), htmlOf(createElement(BrewTimelineView, { model: brewTimelineQuarry }))]) {
      const text = textOf(html);
      expect(text).toContain("Later, in cellar");
      expect(text).toContain("68 °F · 4 days");
      expect(text).toContain("Dry hop · day 4 · 1.2 lb / bbl · 26.4 lb for 22 bbl");
    }
  });

  it("the live batch page totals both planned tabs for the planned barrels", () => {
    expect(src("app/(app)/batches/[id]/page.tsx")).toContain("later: cellarPlanRows(plan.plan, plannedBbl)");
  });

  it("a recorded two-turn batch totals each turn's own knockout, never the planned barrels", () => {
    const [first, second] = brewDayTurnsHazy.records!;
    const model = { ...brewDayTurnsHazy, records: [first, { ...second, initial_bbl: 5 }] };
    const text = textOf(htmlOf(createElement(BrewDayView, { model })));
    expect(text).toContain("Dry hop · day 4 · 1.2 lb / bbl · 8.76 lb for 7.3 bbl");
    expect(text).toContain("Dry hop · day 4 · 1.2 lb / bbl · 6 lb for 5 bbl");
    expect(text).not.toContain("for 20 bbl");
    expect(text).not.toContain("for 14.6 bbl");
  });

  it("the plan sheet carries boil, whirlpool and knockout targets, the cellar plan, and each later line once", () => {
    const text = textOf(htmlOf(createElement(BrewDayView, { model: { ...brewDayTurnsHazy, records: brewDayTurnsHazy.records!.slice(0, 1) } })));
    expect(text).toContain("Boil60 min");
    expect(text).toContain("Whirlpool180 °F · 20 min");
    expect(text).toContain("Knockout66 °F");
    expect(text).toContain("Later, in cellar");
    expect(text).toContain("68 °F · 4 days");
    expect(text.match(/1\.2 lb/g)).toHaveLength(1);
  });

  it("an open turn's plan sheet totals the barrels in its form, and none while they are blank", () => {
    const turn = brewTurnModel(brewDayTurnsHazy);
    expect(textOf(htmlOf(createElement(BrewDayView, { model: turn })))).toContain("6.48 lb for 5.4 bbl");
    expect(textOf(htmlOf(createElement(BrewDayView, { model: { ...turn, initialBbl: "" } })))).not.toMatch(/ lb for /);
  });

  it("links batch runs and distinguishes the lot date and actual output from scheduled quantities", () => {
    const run = { id: "one", run_no: 1032, planned_on: "2026-12-08", started_at: "2026-12-14", closed_at: "2026-12-15",
      lot_code: "L-228", packaged_on: "2026-12-09", href: "/packaging/one",
      formats: [{ format: "Case", qty_planned: 90, qty_actual: 86, bbl: 8.32258 }, { format: "Half", qty_planned: 12, qty_actual: 0, bbl: 0 }] };
    const scheduled = { ...run, id: "two", run_no: 1035, planned_on: "2026-12-16", started_at: null, closed_at: null,
      lot_code: null, packaged_on: null, href: "/packaging/two", formats: [{ format: "Sixtel", qty_planned: 10, qty_actual: null, bbl: null }] };
    const can = { ...run, id: "three", run_no: 1036, planned_on: "2027-03-06", packaged_on: "2027-03-07", href: "/packaging/three",
      formats: [{ format: "Single can", qty_planned: 1, qty_actual: 1, bbl: 0.00403226 }] };
    const html = htmlOf(createElement(BrewDayView, { model: { ...brewDayTurnsHazy, packagingRuns: [run, scheduled, can] } }));
    expect(html).toMatch(/href="\/packaging\/one"[^>]*>RUN-1032/);
    expect(html).toContain('href="/packaging/two"');
    const text = textOf(html);
    for (const label of ["Packaging history", "Dec 9, 2026", "Closed", "L-228", "86 × Case", "0 × Half", "8.3 bbl", "Dec 16, 2026", "Scheduled", "Planned: 10 × Sixtel", "16 oz"]) expect(text).toContain(label);
    expect(text.indexOf("RUN-1036")).toBeLessThan(text.indexOf("RUN-1035"));
    expect(text.indexOf("RUN-1035")).toBeLessThan(text.indexOf("RUN-1032"));
    expect(text).not.toMatch(/90 × Case|12 × Half|Dec 8, 2026|0\.00 bbl/);
  });
  it("says a batch's run is waiting for counts in the words the packaging list uses", () => {
    const waiting = { id: "one", run_no: 1032, planned_on: "2026-12-08", started_at: null, closed_at: null, packaging_pending: true,
      lot_code: null, packaged_on: null, href: "/packaging/one", formats: [] };
    const text = textOf(htmlOf(createElement(BrewDayView, { model: { ...brewDayTurnsHazy, packagingRuns: [waiting] } })));
    expect(text).toContain("Pending reconciliation");
    expect(text).not.toContain("Scheduled");
  });
  it("makes multiple recorded turns reachable", () => {
    const html = htmlOf(createElement(BrewDayView, { model: brewDayTurnsHazy }));
    for (const label of ["Add brew turn", "Correct turn 1", "Correct turn 2", "Turn 1", "Turn 2"]) expect(html).toContain(label);
  });
  it("offers vessels in natural name order and marks the ones already holding beer", () => {
    const vessels = [
      { id: "fv10", name: "FV10", kind: "fermenter", capacity_bbl: 20 },
      { id: "fv2", name: "FV2", kind: "fermenter", capacity_bbl: 20, holding: "Pils · B-0409" },
      { id: "fv1", name: "FV1", kind: "fermenter", capacity_bbl: 20 },
    ];
    expect(vesselOptions(vessels)).toEqual([
      { value: "fv1", label: "FV1 · fermenter · 20 bbl" },
      { value: "fv2", label: "FV2 · fermenter · 20 bbl · in use: Pils · B-0409" },
      { value: "fv10", label: "FV10 · fermenter · 20 bbl" },
    ]);
  });
  it("a recorded batch links its tank, draws its turn verbs in the default tone and says plainly that no ingredients were used", () => {
    const html = htmlOf(createElement(BrewDayView, { model: { ...brewDayTurnsHazy, vesselHref: "/cellar/vessels/fv2" } }));
    expect(html).toMatch(/<a[^>]*href="\/cellar\/vessels\/fv2"[^>]*>FV2<\/a>/);
    expect(html).not.toContain("bg-attention");
    expect(html).toContain("No ingredients recorded.");
    expect(html).not.toContain("Confirmed no ingredients used.");
  });
  it("scales a new turn's salts and acid by knockout, but labels the original dose on frozen plans", () => {
    const plan = { version: { batch_bbl: 15 }, waterAdditions: [
      { id: "gypsum", material_id: "gypsum", materialName: "Gypsum", qty: 120, unit: "g", stage: "mash", baseUnit: "g" },
      { id: "acid", material_id: "acid", materialName: "Acid", qty: 5, unit: "mL", stage: "mash", baseUnit: "lb" },
    ] };
    const records = brewDayTurnsHazy.records!.map(record => ({ ...record, plan_snapshot: plan }));
    const frozen = textOf(htmlOf(createElement(BrewDayView, { model: { ...brewDayTurnsHazy, records } })));
    expect(frozen).toContain("120 g for 15 bbl");
    expect(frozen).not.toContain("confirm actual use");
    const turn = (initialBbl: string, batch_bbl: number | null = 15) => textOf(htmlOf(createElement(BrewDayView, {
      model: { ...brewDayHazy, initialBbl, addingTurn: true, plan: { ...plan, version: { batch_bbl } } },
    })));
    expect(turn("10")).toContain("80 g for 10 bbl; confirm actual use in g");
    expect(turn("10")).toContain("3.3333 mL for 10 bbl");
    expect(turn("")).toContain("Enter knockout barrels");
    expect(turn("1e1")).not.toContain("80 g for 10 bbl");
    expect(turn("10", null)).toContain("120 g · not scaled");
  });
  it("requires actual form values and never offers to brew an already brewed batch again", () => {
    expect(canRecordBrewDay(brewDayHazy)).toBe(true);
    for (const patch of [{ initialBbl: "0" }, { initialBbl: "Infinity" }, { vesselId: "missing" }, { brewedOn: "" }, { recorded: true }]) expect(canRecordBrewDay({ ...brewDayHazy, ...patch })).toBe(false);
    const html = htmlOf(createElement(BrewDayView, { model: { ...brewDayHazy, recorded: true, initialBbl: "", vesselId: "", vesselName: undefined, lots: [], sheet: undefined, tapeHead: [] } }));
    expect(html).toContain("Not in a tank");
    expect(html).toContain("Unavailable once the beer has left the tank");
    expect(html).not.toMatch(/>Record brew day</);
    expect(html).not.toContain("14.6");
  });
  it("keeps ingredient corrections available when the original turn has no open vessel", () => {
    const correction = { ...brewDayHazy, recorded: false, vesselId: "", vessels: [], correctionRecordId: "record", correctionReason: "Correct weighed malt" };
    expect(canRecordBrewDay(correction)).toBe(true);
  });
  it("retains knockout inputs and command errors while pending", () => {
    const html = htmlOf(createElement(BrewDayView, { model: brewDayHazy, busy: true, error: "Vessel occupied" }));
    expect(html).toContain("Vessel occupied");
    expect(html).toContain('value="14.6"');
    expect(html).toContain("Sep 4, 2026");
    expect(html).toContain("disabled");
    expect(html).toContain("Confirm actual ingredients");
    expect(html).not.toContain('href="/');
  });
  it("does not substitute a separate live form for the brew-day screen", () => {
    expect(src("app/(app)/batches/[id]/record-brew-day-form.tsx")).toContain("<BrewDayView");
    expect(src("app/(app)/batches/[id]/record-brew-day-form.tsx")).not.toMatch(/<Input\b|<Label\b|<Select\b/);
    expect(src("app/(app)/batches/[id]/page.tsx")).not.toMatch(/\bbody=/);
  });

  it("renders Record brew day and knockout", () => {
    const html = htmlOf(createElement(BrewDayView, { model: brewDayHazy }));
    expect(html).toMatch(/>Record brew day</);
    expect(html).toMatch(/14\.6 bbl/);
    expect(html).toMatch(/FV2/);
  });

  it("the live batch page sends a planned batch to BrewTimelineView and a recorded or cancelled one to BrewDayView", () => {
    const page = src("app/(app)/batches/[id]/page.tsx");
    const form = src("app/(app)/batches/[id]/record-brew-day-form.tsx");
    expect(form).toMatch(/from "@\/components\/mgr\/views\/brew-day"/);
    expect(form).toMatch(/<BrewDayView\b/);
    expect(form).toMatch(/from "@\/components\/mgr\/views\/brew-timeline"/);
    expect(form).toMatch(/<BrewTimelineView\b/);
    expect(page).toMatch(/<RecordBrewDayForm\b/);
    expect(page).toMatch(/<PlannedBatchForms\b/);
    expect(src("app/(app)/batches/[id]/planned-batch-forms.tsx")).toMatch(/<RecordBrewTimelineForm\b/);
  });

  it("the live batch page sends a planned batch's Prep tab to PrepForm, which binds BrewPrepView to save_batch_pulls", () => {
    const page = src("app/(app)/batches/[id]/page.tsx");
    const prep = src("app/(app)/batches/[id]/prep-form.tsx");
    expect(src("app/(app)/batches/[id]/planned-batch-forms.tsx")).toMatch(/<PrepForm\b/);
    expect(page).toMatch(/openBrewTab\(tab, plan\.pulls\.length > 0\)/);
    expect(prep).toMatch(/from "@\/components\/mgr\/views\/brew-prep"/);
    expect(prep).toMatch(/<BrewPrepView\b/);
    expect(prep).toMatch(/run\("save_batch_pulls", \{ batchId, \.\.\.brewPullsPayload\(model\) \}/);
    expect(prep).toMatch(/onPrint=\{\(\) => window\.print\(\)\}/);
  });


  it("links both tabs when live passes tab hrefs, and leaves them inert in the inventory", () => {
    const hrefs = { Prep: "/batches/b1?tab=prep", "Brew day": "/batches/b1?tab=brew-day" };
    const prep = htmlOf(createElement(BrewPrepView, { model: brewPrepQuarry, tabHrefs: hrefs }));
    const timeline = htmlOf(createElement(BrewTimelineView, { model: brewTimelineQuarry, tabHrefs: hrefs }));
    for (const html of [prep, timeline]) {
      expect(html).toContain('href="/batches/b1?tab=prep"');
      expect(html).toContain('href="/batches/b1?tab=brew-day"');
    }
    expect(htmlOf(createElement(BrewPrepView, { model: brewPrepQuarry }))).not.toContain("?tab=");
  });

  it("names each Prep stepper by its item and a no-pack line's field by its unit, and names the tab bar", () => {
    const single = { ...brewPrepQuarry.ingredients[0], key: "salt", name: "Kettle salt", packSize: 1, unit: "lb" };
    const html = htmlOf(createElement(BrewPrepView, { model: { ...brewPrepQuarry, ingredients: [...brewPrepQuarry.ingredients, single] } }));
    expect(html).toContain('aria-label="Increase Malted Oats packs"');
    expect(html).toContain('aria-label="Decrease Malted Oats packs"');
    expect(html).not.toMatch(/aria-label="(Increase|Decrease)"/);
    expect(html).toContain('aria-label="Kettle salt lb"');
    expect(html).not.toContain("Kettle salt packs");
    expect(html).toMatch(/role="tablist"[^>]*aria-label="Batch step"|aria-label="Batch step"[^>]*role="tablist"/);
  });
  it("Choose lot is left off a line whose material has no stock, which one note names instead (#1508)", () => {
    const html = htmlOf(createElement(BrewPrepView, { model: { ...brewPrepQuarry, sources: [] } }));
    expect(html).not.toContain(">Choose lot</button>");
    expect(html).toContain("No stock to choose a source from for Chit Malt.");
    expect(htmlOf(createElement(BrewPrepView, { model: brewPrepQuarry }))).toMatch(/<button(?![^>]*disabled="")[^>]*>Choose lot<\/button>/);
  });


  it("draws the timeline's planned facts above the record form and Change plan after it, so their fields never submit it", () => {
    const html = htmlOf(createElement(BrewTimelineView, { model: brewTimelineQuarry, planActions: createElement(PlanActions, { plannedOn: "2026-10-22" }) }));
    expect(html.indexOf("22 bbl · Oct 22, 2026")).toBeLessThan(html.indexOf("<form"));
    expect(html.indexOf("Change plan")).toBeGreaterThan(html.lastIndexOf("</form>"));
    expect(html).not.toContain("Confirm no ingredients used");
  });

  it("offers Confirm no ingredients used on the timeline only when nothing is pulled", () => {
    const none = { ...brewTimelineQuarry, ingredients: brewTimelineQuarry.ingredients.map(row => ({ ...row, packs: "0", loose: "0" })) };
    expect(htmlOf(createElement(BrewTimelineView, { model: none }))).toContain("Confirm no ingredients used");
  });
});

describe("Vessel detail view", () => {
  it("puts the latest observation and overdue state immediately before Add reading, with routine cellar work after history", () => {
    const html = htmlOf(createElement(VesselDetailView, {
      model: { ...vesselFv3, readingHref: "/cellar/o1/reading", readingOverdueSince: "Dec 3, 2026, 7:00 AM" },
      editable: false, actions: "Transfer and Addition",
    }));
    expect(html).toContain("Reading overdue since Dec 3, 2026, 7:00 AM");
    expect(html).toMatch(/Last reading[\s\S]*Sep 2, 2026, 7:10 AM[\s\S]*5.2 °P · 68.2 °F[\s\S]*href="\/cellar\/o1\/reading"[^>]*>Add reading/);
    expect(html.indexOf(">Add reading<")).toBeLessThan(html.indexOf("Reading history"));
    expect(html.indexOf("Reading history")).toBeLessThan(html.indexOf("Transfer and Addition"));
    expect(html).not.toContain("<input");
  });

  it("can be overdue without a prior reading and does not manufacture an observation", () => {
    const model = { ...vesselFv3, readingHref: "/cellar/o1/reading", readings: { history: [] }, readingOverdueSince: "Dec 3, 2026, 7:00 AM" };
    const html = htmlOf(createElement(VesselDetailView, { model, editable: false }));
    expect(html).toContain("Reading overdue since");
    expect(html).toContain("No readings yet.");
    expect(html).toContain(">Add reading<");
    expect(html).not.toContain("Last reading");
    expect(html).not.toContain("°F");
    const current = htmlOf(createElement(VesselDetailView, { model: { ...model, readingOverdueSince: null }, editable: false }));
    expect(current).toContain("No reading overdue.");
    expect(current).not.toContain("Reading overdue since");
  });

  it("the occupancy row is a link to its batch, not an Open batch verb (#1026)", () => {
    const html = htmlOf(createElement(VesselDetailView, { model: { ...vesselFv3, occupancy: { title: "Stout · BATCH-0168", detail: "13.5 / 15 bbl", href: "/batches/b1" } } }));
    expect(html).toMatch(/<a[^>]*href="\/batches\/b1"[^>]*>(?:(?!<\/a>)[\s\S])*Stout · BATCH-0168/);
    expect(html).not.toMatch(/Open batch/);
    expect(src("app/(app)/cellar/vessels/[id]/page.tsx")).not.toMatch(/Open batch/);
  });

  it("a vessel not saved yet shows only its facts: no occupancy or readings (#1116)", () => {
    const html = htmlOf(createElement(VesselDetailView, { model: vesselNew }));
    for (const gone of [">Empty<", "Reading history", "No readings yet", "<details"]) expect(html).not.toContain(gone);
    expect(html).toContain("Vessel facts");
    // A saved vessel leads with the latest observation; history and the admin's facts form are folded.
    const saved = htmlOf(createElement(VesselDetailView, { model: vesselFv3 }));
    expect(saved).not.toContain("Current reading");
    expect(saved).toMatch(/<details[^>]*><summary[^>]*><h2[^>]*>Vessel facts<\/h2><\/summary>[\s\S]*Save vessel/);
    // A brewer's read-only facts are three lines, so they stay open.
    expect(htmlOf(createElement(VesselDetailView, { model: vesselFv3, editable: false }))).not.toMatch(/<summary[^>]*><h2[^>]*>Vessel facts/);
    // An existing empty vessel still says it is empty and has no readings.
    const empty = htmlOf(createElement(VesselDetailView, { model: { ...vesselFv3, occupancy: undefined, readings: { history: [] } } }));
    for (const shown of [">Empty<", "No readings yet"]) expect(empty).toContain(shown);
  });

  it("a not-yet-saved vessel starts blank with Save withheld (#1116)", () => {
    const html = htmlOf(createElement(VesselDetailView, { model: vesselNew }));
    expect(html).not.toContain('aria-invalid="true"');
    expect(html).toMatch(/<button\b(?=[^>]*\bdisabled)[^>]*>Save vessel<\/button>/);
  });

  it("the back link names the page it opens: Cellar (#1116)", () => {
    const html = htmlOf(createElement(VesselDetailView, { model: { ...vesselFv3, backHref: "/cellar" } }));
    expect(html).toMatch(/<a[^>]*href="\/cellar"[^>]*>(?:(?!<\/a>)[\s\S])*Cellar<\/a>/);
    expect(html).not.toContain("Cellar map");
  });



  it("live cellar shares its tiles and links to the vessel page", () => {
    const page = src("app/(app)/cellar/page.tsx");
    expect(page).toMatch(/<CellarMapView\b/);
    expect(page).toMatch(/list_occupancies/);
    expect(src("app/(app)/batches/vessel-form.tsx")).toMatch(/<VesselDetailView\b/);
  });
});

describe("Close packaging run view", () => {


  it("the live packaging run page mounts ClosePackagingRunView and RunClosedView", () => {
    const page = src("app/(app)/packaging/[id]/page.tsx");
    expect(page).toMatch(/<ClosePackagingRunView\b/);
    expect(page).not.toMatch(/\blead=/);
    expect(page).not.toMatch(/\breview=/);
    expect(page).toMatch(/<RunClosedView\b/);
    expect(page).toMatch(/<CloseRunForm\b/);
  });
});

describe("Finished records keep their facts (#1480)", () => {
  it("a closed run shows its state, source, planned day, closed day and barrels drawn", () => {
    const html = htmlOf(createElement(RunClosedView, { model: { ...runClosedHazy, closedAt: "2026-09-06T02:00:00Z", timeZone: "America/New_York" } }));
    expect(html).toMatch(/<h1[^>]*>[^]*?RUN-0031 · Hazy IPA[^]*?Closed[^]*?<\/h1>/);
    expect(html).toMatch(/Barrels drawn<[^]*?>40 bbl</);
    expect(html).toMatch(/Source<[^]*?FV3 · B-0416/);
    expect(html).toMatch(/Planned<[^]*?Sep 4, 2026/);
    // closed_at is an instant: 02:00 UTC on Sep 6 is still Sep 5 in New York.
    expect(html).toMatch(/Closed<[^]*?Sep 5, 2026/);
  });

  it("a record with no packaging materials is one line, and offers no correction", () => {
    const empty = { ...runClosedHazy.records![0]!, planned: [], actuals: [] };
    expect(hasPackagingMaterials(empty)).toBe(false);
    expect(hasPackagingMaterials(runClosedHazy.records![0]!)).toBe(true);
    const html = htmlOf(createElement(RunClosedView, { model: { ...runClosedHazy, records: [empty], correction: undefined } }));
    expect(html).toContain("No packaging materials.");
    expect(html).not.toContain("Planned material");
    expect(src("app/(app)/packaging/[id]/page.tsx")).toMatch(/latest && hasPackagingMaterials\(latest\)/);
  });

  it("shows cumulative yield from the adjusted baseline, without rounding prior losses or using planned volume", () => {
    const losses = [
      { id: "a", on: "2026-12-15", vesselName: "FV1", kind: "transfer" as const, bbl: 4.5 },
      { id: "b", on: "2026-12-17", vesselName: "BT2", kind: "transfer" as const, bbl: 0.5 },
      { id: "c", on: "2026-12-18", vesselName: "BT3", kind: "completion" as const, bbl: 17 },
    ];
    const view = (baselineBbl: number) => createElement(BrewDayView, {
      model: { ...brewDayHazy, recorded: true, lossHistory: { baselineBbl, losses } },
    });
    const render = (baselineBbl: number) => htmlOf(view(baselineBbl));
    expect(helpTexts(view(22))["cumulative yield"]).toBe("Yield is the share of the adjusted batch volume (22 bbl) left after each loss, including beer already packaged.");
    const history = render(22);
    expect(history).toMatch(/Dec 15, 2026[^]*?FV1[^]*?4\.5 bbl[^]*?79\.5%/);
    expect(history).toMatch(/Dec 17, 2026[^]*?BT2[^]*?0\.5 bbl[^]*?77\.3%/);
    expect(history).toMatch(/Completion · batch-wide[^]*?17 bbl[^]*?>0%</);
    const unavailable = render(0);
    expect(unavailable).toContain("Unavailable");
    expect(unavailable).not.toMatch(/NaN|Infinity/);
    const empty = htmlOf(createElement(BrewDayView, { model: { ...brewDayHazy, recorded: true, lossHistory: { baselineBbl: 0, losses: [] } } }));
    expect(empty).toContain("No losses recorded.");
  });

  it("a completed batch says when it completed and what it wrote off", () => {
    const completed = htmlOf(createElement(BrewDayView, { model: { ...brewDayHazy, recorded: true, completion: { on: "Oct 26, 2026", writeOffBbl: 1.25, packagedBbl: 8.75 } } }));
    expect(completed).toMatch(/Completed<[^]*?Oct 26, 2026/);
    expect(completed).toMatch(/Packaged<[^]*?8.75 bbl/);
    expect(completed).toMatch(/Loss at completion<[^]*?1.25 bbl/);
    const belowThreshold = htmlOf(createElement(BrewDayView, { model: { ...brewDayHazy, recorded: true, completion: { on: "Oct 26, 2026", writeOffBbl: null, packagedBbl: 0 } } }));
    expect(belowThreshold).toMatch(/Loss at completion<[^]*?None/);
  });

  it("the brew sheet names the recipe with its pinned version", () => {
    const html = htmlOf(createElement(BrewDayView, { model: { ...brewDayHazy, plan: { ...brewDayHazy.plan, recipe: "Hazy IPA", version: { version: 4 } } } }));
    expect(html).toMatch(/Recipe<[^]*?Hazy IPA v4/);
  });
});

describe("Recipes view", () => {

  it("maps live list_recipes onto the title with its description, without inventing a style or naming a version", () => {
    const model = toRecipesViewProps({
      recipes: [
        { id: "r1", title: "Hazy IPA", description: null, brand_id: null, latest_version: 1, added: "Oct 1, 2026" },
        { id: "r2", title: "Stout · Night Series #2", description: "Oat stout", brand_id: "b2", latest_version: null, added: "Oct 2, 2026" },
      ],
    });
    expect(model.rows[0]).toEqual({ key: "r1", title: "Hazy IPA", description: null, branded: false, written: true, added: "Oct 1, 2026", href: "/recipes/r1" });
    expect(model.rows[1]).toEqual({ key: "r2", title: "Stout · Night Series #2", description: "Oat stout", branded: true, written: false, added: "Oct 2, 2026", href: "/recipes/r2" });
    const html = htmlOf(createElement(RecipesView, { model, linkRows: true }));
    expect(html).toContain('href="/recipes/r1"');
    expect(html).toContain('href="/recipes/r2"');
    expect(html).not.toContain(">Open<");
  });

  // #1516 item 8: the shared RecordTable, one line per recipe on the desk.
  it("draws the recipes through RecordTable, a recipe not written yet in the warning style", () => {
    const html = htmlOf(createElement(RecipesView, { model: toRecipesViewProps(recipesList) }));
    expect(html).toContain("<table");
    for (const header of ["Recipe", "Added"]) expect(html).toMatch(new RegExp(`<th[^>]*>[\\s\\S]*?${header}[\\s\\S]*?</th>`));
    // The title is the brand, so the brand has no column of its own.
    expect(html).not.toMatch(/<th[^>]*>[^]*?Brand[^]*?<\/th>/);
    // A description sits under its title; an unbranded recipe says it has no brand yet.
    expect(html).toContain("Soft hazy");
    // The list names no version: a written recipe says nothing more, and one with no saved sheet says so under its name.
    expect(html).not.toMatch(/version|>v\d+</i);
    expect(html).toMatch(/class="text-warning-foreground"[^>]*>Not written yet</);
    expect(html.match(/Not written yet/g)).toHaveLength(2); // the table row and the phone card, for the one unwritten recipe
    expect(html).toContain("No brand yet");
    expect(html).toContain(">Farmhouse saison</");
  });

  it("shows the day each recipe was added, so the Added header sorts by it", () => {
    const model = toRecipesViewProps({ recipes: [{ id: "r1", title: "Pils", description: null, brand_id: null, latest_version: 1, added: "Nov 3, 2026" }] });
    expect(model.rows[0].added).toBe("Nov 3, 2026");
    expect(htmlOf(createElement(RecipesView, { model }))).toContain("Nov 3, 2026");
    // Newest first is the list's order, so the Added header says so before any click.
    expect(htmlOf(createElement(RecipesView, { model }))).toMatch(/aria-sort="descending"[^]*?Added/);
  });

  it("links Water profiles, the catalog a recipe picks its water from (#1140, #1205)", () => {
    const live = htmlOf(createElement(RecipesView, { model: toRecipesViewProps({ recipes: [], waterProfilesHref: "/catalog/water-profiles" }) }));
    expect(live).toMatch(/<a[^>]*href="\/catalog\/water-profiles"[^>]*>[^]*?Water profiles/);
    expect(live).toContain("Manage water profiles");
    expect(live).not.toMatch(/source and target/i);
  });

  it("draws the recipe list through the adapter, including a recipe not written yet", () => {
    const { rows } = toRecipesViewProps(recipesList);
    expect(rows.map((r) => r.title)).toEqual(["Farmhouse saison", "Hazy IPA", "Pils · Lager Series #3"]); // newest first, as the live page lists them
    expect(rows[0]).toMatchObject({ branded: false, written: false });
    expect(htmlOf(createElement(RecipesView, { model: toRecipesViewProps(recipesList) }))).not.toMatch(/15 bbl · updated/);
  });


  it("folds Batch actuals to its summary line under the heading, over the table", () => {
    const actuals = { columns: ["OG °P", "FG °P", "ABV", "Attenuation", "Efficiency"], predicted: ["15.2", "3.5", "6.3%", "78%", "72%"], batches: 1, rows: [{ key: "b1", batch: "B-0413", brewed: "Oct 3, 2026", notes: ["no gravity readings yet"], cells: ["", "", "", "", ""].map((measured) => ({ measured, predicted: "" })) }] };
    const html = htmlOf(createElement(RecipeView, { readOnly: true, model: { title: "Pale", actuals, actualsNote: "2 batches: efficiency 68–71% against 72% assumed." } }));
    // The heading comes before the fold: many screen readers drop a heading inside <summary>.
    expect(html).toMatch(/<h2[^>]*>Batch actuals<\/h2><details[^>]*><summary[^>]*>(?:(?!<h2)[^])*2 batches: efficiency(?:(?!<h2)[^])*Show batches(?:(?!<h2)[^])*<\/summary>[^]*<table[^]*Predicted[^]*15\.2[^]*B-0413[^]*Oct 3, 2026[^]*no gravity readings yet[^]*<\/table>[^]*<\/details>/);
    // Without a summary yet, the line counts this recipe's batches.
    expect(htmlOf(createElement(RecipeView, { readOnly: true, model: { title: "Pale", actuals } }))).toContain("1 batch brewed.");
    // Only other recipes brewed this grain bill: the table lists their batches, so the line does not say "0 batches brewed."
    const notHere = htmlOf(createElement(RecipeView, { readOnly: true, model: { title: "Pale", actuals: { ...actuals, batches: 0 } } }));
    expect(notHere).toContain("Not brewed yet. Other recipes have brewed this grain bill.");
    expect(notHere).not.toContain("0 batches brewed");
    // The long column heads keep their word for a screen reader where a phone shows three letters.
    expect(html).toMatch(/<span aria-hidden="true"[^>]*>Att\.<\/span><span class="sr-only[^"]*">Attenuation<\/span>/);
  });

  it("draws a row's tank or recipe quietly in its batch cell, and the footnote as the table's last row", () => {
    const cells = ["15.1", "", "", "", "71%"].map((measured) => ({ measured, predicted: "" }));
    const actuals = {
      columns: ["OG °P", "FG °P", "ABV", "Attenuation", "Efficiency"], predicted: ["15.2", "3.5", "6.3%", "78%", "72%"], batches: 1,
      rows: [{ key: "b1 FV3", batch: "B-0398", brewed: "Sep 12, 2026", tag: "in FV3", notes: [], cells }, { key: "b2", batch: "B-0391", brewed: "Sep 2, 2026", tag: "as West Coast IPA", notes: [], cells }],
      footnote: "A batch brewed as another recipe counts toward the mash figures only, so its fermentation figures are left out.",
    };
    const html = htmlOf(createElement(RecipeView, { readOnly: true, model: { title: "Pale", actuals } }));
    expect(html).toMatch(/<td[^>]*><span class="font-medium">B-0398<\/span> <span[^>]*text-muted-foreground[^>]*>Sep 12, 2026<\/span> <span[^>]*text-muted-foreground[^>]*>in FV3<\/span><\/td>/);
    expect(html).toMatch(/<span[^>]*text-muted-foreground[^>]*>as West Coast IPA<\/span><\/td>/);
    expect(html).toMatch(/<tr[^>]*><td[^>]*colSpan="6"[^>]*>A batch brewed as another recipe counts toward the mash figures only, so its fermentation figures are left out\.<\/td><\/tr><\/tbody>/);
    // The folded line counts the batch once, not its tank rows or another recipe's batch.
    expect(html).toContain("1 batch brewed.");
    // A table with no such batch has no footnote row.
    expect(htmlOf(createElement(RecipeView, { readOnly: true, model: { title: "Pale", actuals: { ...actuals, footnote: undefined } } }))).not.toContain("colSpan");
  });

  it("the fixture's Batch actuals are computed, and its prediction agrees with their brackets", () => {
    expect(recipeHazyV4.actuals?.predicted).toEqual(["15.2", "3.5", "6.3%", "78%", "72%"]);
    expect(recipeHazyV4.actuals?.rows[0]).toMatchObject({ batch: "B-0413", brewed: "Oct 3, 2026", notes: [] });
    expect(recipeHazyV4.actuals?.rows[0].cells.map((c) => c.measured)).toEqual(["14.8", "3.5", "6.1%", "77%", "68%"]);
    expect(recipeHazyV4.figures?.slice(0, 3)).toEqual([["15.2 °P", "OG"], ["3.5 °P", "FG"], ["6.3%", "ABV"]]);
  });

  it("the fixture's IBU is computed from its boil and whirlpool hops, and its dry hops add nothing", () => {
    expect(recipeHazyV4.figures?.at(-1)).toEqual(["74", "IBU"]);
    expect(recipeHazyV4.figureNotes).toEqual(["Whirlpool hops count at 5%."]);
  });

  it("the live Recipe page reads the outcomes and hands them to the page model", () => {
    const page = src("app/(app)/recipes/[id]/page.tsx");
    // Asked for the copy being shown: its grain bill decides which other recipes' batches come back.
    expect(page).toMatch(/runCommand\("get_recipe_outcomes", \{ recipeId: id, version: snapshot\.version\?\.version \}, ctx\)/);
    expect(page).toMatch(/toRecipePageModel\(snapshot, \{[^}]*outcomes/);
  });

  it("the live Recipes page mounts RecipesView and links New recipe to /recipes/new", () => {
    const page = src("app/(app)/recipes/page.tsx");
    expect(page).toMatch(/<RecipesView\b/);
    expect(page).toMatch(/\/recipes\/new/);
    expect(src("app/(app)/recipes/new/page.tsx")).toMatch(/<RecipeEditor\b/);
  });


  it("reads the recipe's numbers as text on the page and draws their fields in the Recipe numbers sheet, without React key warnings", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = htmlOf(createElement(RecipeView, { model: recipeHazyV4 }));
    const sheet = htmlOf(createElement(RecipeNumbersView, { values: recipeHazyV4 }));
    const errors = error.mock.calls.flat().join(" ");
    error.mockRestore();

    expect(errors).not.toContain('unique "key" prop');
    // The page holds no field of its own: the change note waits in the save bar for an unsaved change.
    expect(html.match(/<input\b[^>]*>/g)).toBeNull();
    expect(html).not.toContain("Change note");
    // The sheet holds all nine, the batch size first; no field is drawn label-beside-control.
    expect([...sheet.matchAll(/<label[^>]*>([^<]*)<\/label>/g)].map((m) => m[1])).toEqual([
      "Batch size bbl", "Brewhouse efficiency %", "Yeast attenuation %", "Pre-boil volume bbl", "Boil time min", "Whirlpool min", "Whirlpool rest min", "Whirlpool temp °F", "Knockout temp °F",
    ]);
    expect(sheet).not.toMatch(/data-orientation="horizontal"/);
    // Each is the compact field: its own input under a small label, without the stepper's buttons.
    expect(sheet).toMatch(/<label[^>]*text-xs[^>]*>Whirlpool min<\/label>/);
    expect(sheet).toMatch(/<input[^>]*aria-label="Batch size bbl"[^>]*value="22"/);
    expect(sheet).not.toMatch(/aria-label="(Decrease|Increase)/);
  });

  it("the live recipe page mounts RecipeEditor on the current copy and RecipeView, read only, on an earlier one", () => {
    const page = src("app/(app)/recipes/[id]/page.tsx");
    expect(page).toMatch(/<RecipeEditor\b/);
    expect(page).toMatch(/<RecipeView readOnly\b/);
  });
});

it("points the cellar Reading at the one tank, or at the first tank of the round", () => {
  // The map draws a single Reading button. With one tank occupied it is that
  // tank's; with several it starts the round at the first tank in tile order.
  const vessels = [{ id: "v1", name: "FV1", capacity_bbl: 10, kind: "fermenter" as const }, { id: "v2", name: "FV2", capacity_bbl: 10, kind: "fermenter" as const }];
  const one = [{ vessel_id: "v1", occupancy_id: "o1", brand_name: null, started_at: "2026-09-01T12:00:00Z", bbl: 2 }];
  const two = [...one, { vessel_id: "v2", occupancy_id: "o2", brand_name: null, started_at: "2026-09-01T12:00:00Z", bbl: 3 }];
  const reading = (occupancyId: string) => `/cellar/${occupancyId}/reading`;
  expect(toCellarMapViewProps(vessels, one, {}, {}, reading).readingHref).toBe("/cellar/o1/reading");
  expect(toCellarMapViewProps(vessels, two, {}, {}, reading).readingHref).toBe("/cellar/o1/reading");
  expect(toCellarMapViewProps(vessels, [], {}, {}, reading).readingHref).toBeNull();
  // Without a caller-supplied path the adapter invents none.
  expect(toCellarMapViewProps(vessels, one).readingHref).toBeUndefined();
});

it("explains a disabled cellar Reading instead of leaving a dead end (#715)", () => {
  const vessels = [{ id: "v1", name: "FV1", capacity_bbl: 10, kind: "fermenter" as const }, { id: "v2", name: "FV2", capacity_bbl: 10, kind: "fermenter" as const }];
  const one = [{ vessel_id: "v1", occupancy_id: "o1", brand_name: null, started_at: "2026-09-01T12:00:00Z", bbl: 2 }];
  const two = [...one, { vessel_id: "v2", occupancy_id: "o2", brand_name: null, started_at: "2026-09-01T12:00:00Z", bbl: 3 }];
  const reading = (occupancyId: string) => `/cellar/${occupancyId}/reading`;
  expect(toCellarMapViewProps(vessels, one, {}, {}, reading).actionHint).toBeUndefined();
  // With several tanks the top Reading starts the round, so there is nothing to explain.
  expect(toCellarMapViewProps(vessels, two, {}, {}, reading).actionHint).toBeUndefined();
  // #1115: Transfer and Addition are off for the same reason, so the one note names all three.
  expect(toCellarMapViewProps(vessels, [], {}, {}, reading).actionHint).toBe("No tank holds beer, so there is nothing to read, transfer or add to.");
  const html = htmlOf(createElement(CellarMapView, { model: toCellarMapViewProps(vessels, two, {}, { v1: "/cellar/vessels/v1" }, reading) }));
  expect(html).not.toMatch(/>Reading</);
  expect(html).toMatch(/<a[^>]*href="\/cellar\/o1\/reading"[^>]*>Start readings<\/a>/);
  // Each tile opens Reading on its own tank (#1508) through an Add reading link.
  expect(html.match(/<a[^>]*href="\/cellar\/o\d\/reading"[^>]*>Add reading</g)).toHaveLength(2);
  // A tank with a reading keeps the same link: its ABV is a fact beside it, not a second kind of link.
  const read = htmlOf(createElement(CellarMapView, { model: toCellarMapViewProps(vessels, one, { o1: { text: "5.4% ABV", at: "2026-09-01T12:00:00Z" } }, {}, reading) }));
  expect(read).toMatch(/<p[^>]*>5\.4% ABV<\/p>/);
  expect(read).toMatch(/<a[^>]*href="\/cellar\/o1\/reading"[^>]*>Add reading</);
});

it("groups cellar tiles by vessel type, in counting order, and the reading round follows", () => {
  const vessel = (id: string, name: string, kind: "fermenter" | "brite" | "barrel" | "kettle" | "other") => ({ id, name, kind, capacity_bbl: 10 });
  const vessels = [vessel("b1", "BT1", "brite"), vessel("f1", "FV1", "fermenter"), vessel("f10", "FV10", "fermenter"), vessel("f2", "FV2", "fermenter"), vessel("k", "Kettle", "kettle")];
  const occupancies = [{ vessel_id: "b1", occupancy_id: "ob", brand_name: "Pils", started_at: "2026-09-01T12:00:00Z", bbl: 5 }, { vessel_id: "f10", occupancy_id: "o10", brand_name: null, started_at: "2026-09-01T12:00:00Z", bbl: 5 }, { vessel_id: "f2", occupancy_id: "o2", brand_name: null, started_at: "2026-09-01T12:00:00Z", bbl: 5 }];
  const model = toCellarMapViewProps(vessels, occupancies);
  expect(model.tiles.map(tile => [tile.group, tile.name])).toEqual([["Fermenters", "FV1"], ["Fermenters", "FV2"], ["Fermenters", "FV10"], ["Brite tanks", "BT1"], ["Kettles", "Kettle"]]);
  const html = htmlOf(createElement(CellarMapView, { model }));
  expect(html.match(/<h2[^>]*>([^<]+)<\/h2>/g)?.map(h => h.replace(/<[^>]+>/g, ""))).toEqual(["Fermenters · 2 of 3 in use", "Brite tanks · 1 of 1 in use", "Kettles · 0 of 1 in use"]);
  expect(nextTankOccupancy(vessels, occupancies, "o2")).toBe("o10");
  expect(nextTankOccupancy(vessels, occupancies, "o10")).toBe("ob");
});

// #994: an empty search is not an empty recipe book.
describe("Recipes search", () => {
  it("says no recipes match, not no recipes yet, when a search is on", () => {
    expect(toRecipesViewProps({ recipes: [], filtered: true }).empty).toEqual({ title: "No recipes match" });
    expect(toRecipesViewProps({ recipes: [] }).empty?.title).toBe("No recipes yet");
  });
});

describe("cellar map at a glance", () => {
  const vessels = [{ id: "v1", name: "FV1", capacity_bbl: 10, kind: "fermenter" as const }, { id: "v2", name: "FV2", capacity_bbl: 10, kind: "fermenter" as const }, { id: "v3", name: "FV3", capacity_bbl: 5, kind: "fermenter" as const }, { id: "v4", name: "BT1", capacity_bbl: 8, kind: "brite" as const }];
  const occupancies = [
    { vessel_id: "v1", occupancy_id: "o1", brand_name: "Pils", started_at: "2026-09-01T23:30:00Z", bbl: 2 },
    { vessel_id: "v2", occupancy_id: "o2", brand_name: null, started_at: "2026-09-10T12:00:00Z", bbl: 3 },
  ];

  it("names each tank's brand and its days in the tank, counted in brewery days", () => {
    // 03:00Z on Sep 16 is still Sep 15 in New York, and 23:30Z on Sep 1 is Sep 1 there: 14 days.
    const model = toCellarMapViewProps(vessels, occupancies, {}, {}, undefined, "America/New_York", new Date("2026-09-16T03:00:00Z"));
    expect(model.tiles[0]).toMatchObject({ detail: "Pils", day: "Day 14" });
    expect(model.tiles[1]).toMatchObject({ detail: "No brand yet", day: "Day 5" });
    const html = htmlOf(createElement(CellarMapView, { model }));
    // A tile is four lines: tank and brand, day and volume, the fill bar, the reading line.
    expect(html).toMatch(/FV1 <span[^>]*>Pils<\/span>/);
    expect(html).toContain("Day 14 · 2 / 10 bbl");
    // Tiles is drawn first; Rows is the other choice of the Layout switch.
    expect(html).toMatch(/aria-label="Layout"[^]*aria-label="Tiles"[^]*aria-label="Rows"/);
    expect(html).toContain("minmax(210px,1fr)");
    // The saved choice the page read from the cookie is drawn from the first paint.
    expect(htmlOf(createElement(CellarMapView, { model: { ...model, layout: "Rows" } }))).not.toContain("minmax(210px,1fr)");
    // No time zone, no day: the adapter never guesses the brewery's calendar.
    expect(toCellarMapViewProps(vessels, occupancies).tiles[0].day).toBeUndefined();
  });

  it("marks the tanks read today and starts the round at the first one still to read", () => {
    const reading = (occupancyId: string) => `/cellar/${occupancyId}/reading`;
    const now = new Date("2026-09-16T03:00:00Z");
    // o1 was read at 9 PM on Sep 15 in New York, which is today there; o2 was last read the day before.
    const readings = { o1: { text: "5.4% ABV", at: "2026-09-16T01:00:00Z" }, o2: { text: "No ABV yet", at: "2026-09-14T15:00:00Z" } };
    const model = toCellarMapViewProps(vessels, occupancies, readings, {}, reading, "America/New_York", now);
    expect(model.tiles.slice(0, 2).map(tile => tile.readToday)).toEqual([true, false]);
    expect(model.readingHref).toBe("/cellar/o2/reading");
    const html = htmlOf(createElement(CellarMapView, { model }));
    // A tank read today says a muted ✓ Today where the others say Add reading; no status pill.
    expect(html).not.toContain("Read today");
    expect(html.match(/✓ <\/span>Today/g)).toHaveLength(1);
    expect(html.match(/>Add reading</g)).toHaveLength(1);
    // Every tank holding beer still opens Reading, read today or not.
    expect(html).toContain('href="/cellar/o1/reading"');
    expect(html).toContain('href="/cellar/o2/reading"');
    // With every tank read, the round starts over at the first tank.
    const done = toCellarMapViewProps(vessels, occupancies, { ...readings, o2: readings.o1 }, {}, reading, "America/New_York", now);
    expect(done.readingHref).toBe("/cellar/o1/reading");
  });

  it("lists a group's empty tanks on one line of links under its full tiles", () => {
    const html = htmlOf(createElement(CellarMapView, { model: toCellarMapViewProps(vessels, occupancies, {}, { v3: "/cellar/vessels/v3", v4: "/cellar/vessels/v4" }) }));
    // Only tanks holding beer are tiles.
    expect(html.match(/data-slot="item"/g)).toHaveLength(2);
    expect(html).toMatch(/Empty<\/span><a[^>]*href="\/cellar\/vessels\/v3"[^>]*>FV3 · 5 bbl<\/a>/);
    expect(html).toMatch(/Empty<\/span><a[^>]*href="\/cellar\/vessels\/v4"[^>]*>BT1 · 8 bbl<\/a>/);
    // Each Add reading names its tank to a screen reader, so eight tanks are not eight identical links.
    expect(htmlOf(createElement(CellarMapView, { model: toCellarMapViewProps(vessels, occupancies, {}, {}, id => `/cellar/${id}/reading`) }))).toContain('Add reading<span class="sr-only"> for FV1</span>');
    expect(html).toContain("Fermenters · 2 of 3 in use");
    expect(html).toContain("Brite tanks · 0 of 1 in use");
  });
});

describe("cellar readings (#700)", () => {
  it("gives each tank's tile only its ABV so far, from one list_batches read", () => {
    const reading = { id: "r1", at: "2026-09-01T15:00:00Z", temp_f: 66, gravity_plato: 4.5, ph: null, note: null };
    const readings = cellarReadings([
      { og_reading: { id: "og", gravity_plato: 15 }, active_occupancies: [
        { id: "o1", latest_reading: reading, current_gravity: { id: "r1", gravity_plato: 4.5 } },
        { id: "o2", latest_reading: null, current_gravity: null },
        { id: "o3", latest_reading: { ...reading, id: "og" }, current_gravity: { id: "og", gravity_plato: 15 } },
      ] },
      // A brite never read: list_batches hands it the gravity its batch reached in the fermenter.
      { og_reading: { id: "og2", gravity_plato: 15 }, active_occupancies: [{ id: "o4", latest_reading: null, current_gravity: { id: "r2", gravity_plato: 4.5 } }] },
      { active_occupancies: [] },
    ]);
    // A tank with no reading and no ABV has no entry: an unlinked tile says "No readings yet", a linked one only Add reading.
    expect(Object.keys(readings)).toEqual(["o1", "o3", "o4"]);
    // The never-read brite shows its batch's ABV, but was not read today: it has no reading time of its own.
    expect(readings.o4).toEqual({ text: readings.o1.text, at: undefined });
    const brite = toCellarMapViewProps([{ id: "v4", name: "BT1", kind: "brite" as const, capacity_bbl: 10 }], [{ vessel_id: "v4", occupancy_id: "o4", brand_name: null, started_at: "2026-09-01T12:00:00Z", bbl: 2 }], readings, {}, undefined, "UTC", new Date(reading.at)).tiles[0];
    expect(brite).toMatchObject({ reading: readings.o1.text, readToday: false });
    // The tile says ABV and nothing else: values, age and Fermenting/Finished live on Batches and Vessel detail.
    expect(readings.o1).toEqual({ text: expect.any(String), at: reading.at });
    expect(readings.o1.text).toMatch(/^\d+\.\d% ABV$/);
    // A tank whose only gravity is the OG has readings but no ABV yet.
    expect(readings.o3.text).toBe("No ABV yet");
    const vessels = [{ id: "v1", name: "FV1", kind: "fermenter" as const, capacity_bbl: 10 }];
    const read = toCellarMapViewProps(vessels, [{ vessel_id: "v1", occupancy_id: "o1", brand_name: null, started_at: "2026-09-01T12:00:00Z", bbl: 2 }], readings, {}, id => `/cellar/${id}/reading`).tiles[0];
    const html = htmlOf(createElement(CellarMapView, { model: { tiles: [read] } }));
    expect(html).toMatch(/<p[^>]*>\d+\.\d% ABV<\/p>/);
    expect(html).not.toContain("°P");
    const tile = toCellarMapViewProps([{ ...vessels[0], id: "v2", name: "FV2" }], [{ vessel_id: "v2", occupancy_id: "o2", brand_name: null, started_at: "2026-09-01T12:00:00Z", bbl: 2 }], readings, {}, id => `/cellar/${id}/reading`).tiles[0];
    expect(tile).toMatchObject({ readingHref: "/cellar/o2/reading" });
    expect(tile.reading).toBeUndefined();
  });

});

// #1115: a field standing alone in a cellar sheet names itself on screen, not only to a screen reader.
const labelled = (html: string, text: string) => {
  const forId = new RegExp(`<label[^>]*for="([^"]+)"[^>]*>${text}</label>`).exec(html)?.[1];
  return Boolean(forId) && new RegExp(`<input[^>]*id="${forId}"`).test(html);
};

// A single-choice chip group (Radix renders role="radiogroup") is named by its visible heading.
const headed = (html: string, text: string) => {
  const id = new RegExp(`<label[^>]*id="([^"]+)"[^>]*>${text}</label>`).exec(html)?.[1];
  return Boolean(id) && new RegExp(`role="radiogroup"[^>]*aria-labelledby="${id}"|aria-labelledby="${id}"[^>]*role="radiogroup"`).test(html);
};

describe("cellar sheets label every field (#1115)", () => {
  it("transfer shows Barrels moving, explains To, and heads the remainder choice", () => {
    const html = htmlOf(createElement(CellarTransferView, { model: cellarTransferPils, footer: null }));
    expect(labelled(html, "Barrels moving")).toBe(true);
    expect(headed(html, "What happens to the remainder")).toBe(true);
    expect(helpTexts(createElement(CellarTransferView, { model: cellarTransferPils, footer: null })).To).toBe("A tank that already holds beer makes a blend.");
  });

  it("addition shows Quantity and Title Case stage chips under a Stage heading", () => {
    const html = htmlOf(createElement(CellarAdditionView, { model: cellarAdditionCitra, footer: null }));
    expect(labelled(html, "Quantity")).toBe(true);
    expect(headed(html, "Stage")).toBe(true);
    for (const chip of ["Dry hop", "Fermentation", "Other"]) expect(html).toMatch(new RegExp(`>${chip}</button>`));
  });

  it("addition says what is still needed only beside its button, never as an amber warning", () => {
    const html = htmlOf(createElement(CellarAdditionView, { model: { ...cellarAdditionCitra, occupancyId: "" }, footer: null }));
    expect(html).not.toContain("Still needed");
    expect(html).not.toContain("bg-warning");
    // Over what the lot holds is a real error, so it stays amber.
    expect(htmlOf(createElement(CellarAdditionView, { model: { ...cellarAdditionCitra, qty: "41" }, footer: null }))).toMatch(/bg-warning[\s\S]*Only 40 lb of L-0790 on hand/);
  });

  it("with no beer in any tank, all three actions are off under one note, even without a reading path", () => {
    const vessels = [{ id: "v1", name: "FV1", capacity_bbl: 10, kind: "fermenter" as const }];
    const empty = toCellarMapViewProps(vessels, []);
    expect(empty.actionsOff).toBe(true);
    expect(empty.actionHint).toBe("No tank holds beer, so there is nothing to read, transfer or add to.");
    expect(toCellarMapViewProps(vessels, [{ vessel_id: "v1", occupancy_id: "o1", brand_name: null, started_at: "2026-09-01T12:00:00Z", bbl: 2 }]).actionsOff).toBe(false);
    const html = htmlOf(createElement(CellarMapView, { model: empty }));
    for (const verb of ["Reading", "Transfer", "Addition"]) expect(html).toMatch(new RegExp(`<button[^>]*disabled=""[^>]*>${verb}</button>`));
    expect(html).toContain("nothing to read, transfer or add to");
  });

  it("draws Brew day as a link to Batches, not as a peer action button", () => {
    const model = { ...toCellarMapViewProps([{ id: "v1", name: "FV1", capacity_bbl: 10, kind: "fermenter" as const }], []), brewHref: "/batches" };
    const html = htmlOf(createElement(CellarMapView, { model }));
    expect(html).toMatch(/<a[^>]*href="\/batches"[^>]*>Start a brew day in Batches<\/a>/);
    // It sits at the foot, under the tiles, so the actions lead straight into the tanks.
    expect(html.indexOf("Start a brew day in Batches")).toBeGreaterThan(html.indexOf("FV1"));
    expect(html).not.toMatch(/data-slot="button"[^>]*href="\/batches"/);
  });
});

describe("a refused Prep or Brew day save on a phone", () => {
  // The verbs are pinned to the bottom of a long list, so the refusal has to be in that bar to be seen.
  it("shows the refusal inside the pinned bar, not at the end of the list", () => {
    const prep = htmlOf(createElement(BrewPrepView, { model: brewPrepQuarry, messages: "batch is cancelled" }));
    const timeline = htmlOf(createElement(BrewTimelineView, { model: brewTimelineQuarry, error: "Vessel occupied" }));
    for (const [html, message] of [[prep, "batch is cancelled"], [timeline, "Vessel occupied"]]) {
      expect(html).toContain(message);
      expect(html.indexOf(message)).toBeGreaterThan(html.indexOf("sticky -bottom-4"));
    }
  });
});
