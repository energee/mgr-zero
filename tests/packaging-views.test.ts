import { readFileSync } from "node:fs";
import type { ReactNode } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { helpTexts } from "./help-texts";
import { PackagingRunsView } from "../components/mgr/views/packaging-runs";
import { PackagingCloseFields, PackagingCountCorrection } from "../components/mgr/views/close-packaging-run";
import { PackagingMaterialActuals, PackagingMaterialCorrection } from "../components/mgr/views/packaging-materials";
import { RepackView } from "../components/mgr/views/repack";
import { SchedulePackagingRunView } from "../components/mgr/views/schedule-packaging-run";
import { packagingReady, packagingRuns, repackCase, schedulePackagingRun } from "./fixtures/packaging";
import { hazyCloseFields, runClosedHazy } from "./fixtures/production";
import { RunClosedView } from "../components/mgr/views/run-closed";
import { DEMO_TIME_ZONE } from "./fixtures/settings";
import { toPackagingRunsViewProps, toReadyToPackage } from "../lib/mgr/packaging-runs-view";
import { plannedPackageQty, scheduleRunReason, toSchedulePackagingRunView } from "../lib/mgr/schedule-packaging-run-view";
import { breweryDate } from "../lib/date-format";
const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));

describe("packaging views", () => {


  it("keeps fixture actions inert and explicit null slots empty", () => {
    const runs = htmlOf(createElement(PackagingRunsView, { model: toPackagingRunsViewProps(packagingRuns, DEMO_TIME_ZONE) }));
    expect(runs).toMatch(/>Packaging</);
    expect(runs).not.toMatch(/href="\/packaging/);
    expect(htmlOf(createElement(SchedulePackagingRunView, { model: schedulePackagingRun }))).toMatch(/Save run plan/);
    expect(htmlOf(createElement(RepackView, { model: repackCase, footer: null }))).not.toMatch(/Record repack/);
  });

  it("labels material identity and planned quantity separately with the requirements vocabulary", () => {
    const html = htmlOf(createElement(SchedulePackagingRunView, { model: schedulePackagingRun }));
    const headers = [...html.matchAll(/<th\b[^>]*>(.*?)<\/th>/g)].map(match => match[1].replace(/<[^>]*>/g, ""));
    expect(headers).toEqual(["Material", "Planned", "On hand", "Short"]);
    const cells = [...html.matchAll(/<td\b[^>]*>(.*?)<\/td>/g)].map(match => match[1]);
    expect(cells.slice(0, 8)).toEqual(["cans", "2,832 each", "3,100", "0", "ends", "2,832 each", "2,400", "432"]);
    expect(html).toContain("432 ends short");
  });

  it("the live list mounts PackagingRunsView and slots both controlled forms", () => {
    const page = readFileSync("app/(app)/packaging/page.tsx", "utf8");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/packaging-runs"/);
    expect(page).toMatch(/<PackagingRunsView\b/);
    expect(page).toMatch(/<ScheduleRunForm\b/);
    const form = readFileSync("app/(app)/packaging/schedule-run-form.tsx", "utf8");
    expect(form).toMatch(/<SchedulePackagingRunView\b/);
    expect(page).toMatch(/<RepackForm\b/);
    const repackForm = readFileSync("app/(app)/packaging/repack-form.tsx", "utf8");
    expect(repackForm).toMatch(/<RepackView\b/);
    expect(repackForm).toMatch(/toRepackView\(/);
    expect(repackForm).not.toMatch(/Child qty|childSkuId, setChildSkuId/);
    expect(page).not.toMatch(/\bE\./);
  });

  it("an empty list says how to plan a run, and a list with runs has no empty state (#1129)", () => {
    const model = toPackagingRunsViewProps([], DEMO_TIME_ZONE);
    expect(model.empty).toEqual({ title: "No runs planned" });
    const html = htmlOf(createElement(PackagingRunsView, { model, actions: null }));
    expect(html).toContain("No runs planned");
    expect(toPackagingRunsViewProps(packagingRuns, DEMO_TIME_ZONE).empty).toBeUndefined();
  });

  it("does not mistake an empty later history page for no packaging runs", () => {
    const model = toPackagingRunsViewProps([], DEMO_TIME_ZONE);
    const html = htmlOf(createElement(PackagingRunsView, { model, actions: null, pagination: { currentPage: 2 } }));
    expect(html).not.toContain("No runs planned");
    expect(html).toContain("Rows per page");
  });

  it("separates planned facts and preserves zero without inventing a package unit", () => {
    const [upcoming] = toPackagingRunsViewProps([{
      id: "u", run_no: 8, planned_on: "2026-09-05", started_at: null, closed_at: null, cancelled_at: null,
      brand_name: "Pils", vessel_name: null, qty_planned: 0,
    }], DEMO_TIME_ZONE).upcoming;
    expect(upcoming).toMatchObject({ runNo: "RUN-0008", brand: "Pils", date: "Sep 5, 2026", source: null, quantity: "0", verb: "Pick source" });
    expect(upcoming.output).toBeUndefined();
    expect(upcoming.packaged).toBeUndefined();
  });

  it("a finished run is a row link with no Open verb, so it never reads as reopen (#996)", () => {
    const base = { planned_on: "2026-09-01", started_at: "2026-09-03T15:00:00Z", brand_name: "Pils", vessel_name: "FV1", qty_planned: 10 };
    const model = toPackagingRunsViewProps([
      { ...base, id: "closed", run_no: 7, closed_at: "2026-09-04T18:30:00Z", cancelled_at: null },
      { ...base, id: "cancelled", run_no: 8, closed_at: null, cancelled_at: "2026-09-04T18:30:00Z" },
    ], DEMO_TIME_ZONE, (id) => `/packaging/${id}`);
    expect(model.recent.map((row) => row.verb)).toEqual([undefined, undefined]);
    const markup = htmlOf(createElement(PackagingRunsView, { model, actions: null }));
    expect(markup).toContain('href="/packaging/closed"');
    expect(markup).toContain('href="/packaging/cancelled"');
    expect(markup).not.toMatch(/>Open</);
  });

  it("groups finished runs under their planned day, newest day first, with the day's closed runs and barrels", () => {
    const base = { started_at: null, cancelled_at: null, brand_name: "Pils", vessel_name: "FV1", qty_planned: 10 };
    const model = toPackagingRunsViewProps([
      { ...base, id: "old", run_no: 5, planned_on: "2026-09-01", closed_at: "2026-09-09T01:30:00Z", outputs: [{ unit: "case", qty: 1, bbl: 0.1 }] },
      { ...base, id: "a", run_no: 6, planned_on: "2026-09-04", closed_at: "2026-09-09T01:30:00Z", outputs: [{ unit: "case", qty: 90, bbl: 9 }, { unit: "keg", qty: 6, bbl: 3 }] },
      { ...base, id: "b", run_no: 7, planned_on: "2026-09-04", closed_at: "2026-09-09T01:30:00Z", outputs: [{ unit: "keg", qty: 5, bbl: 2.54 }] },
      { ...base, id: "c", run_no: 8, planned_on: "2026-09-04", closed_at: null, cancelled_at: "2026-09-05T01:30:00Z" },
    ], "America/Los_Angeles");
    expect(model.recent.map(row => [row.key, row.heading])).toEqual([
      ["a", "Sep 4, 2026 · 2 runs · 14.5 bbl packaged"], ["b", undefined], ["c", undefined],
      ["old", "Sep 1, 2026 · 1 run · 0.1 bbl packaged"],
    ]);
  });

  it("groups a run closed late under the day it was packaged; one with no packaged day stays under its planned day", () => {
    const base = { started_at: null, cancelled_at: null, brand_name: "Pils", vessel_name: "FV1", qty_planned: 10, planned_on: "2026-09-01", closed_at: "2026-09-09T01:30:00Z" };
    const model = toPackagingRunsViewProps([
      { ...base, id: "late", run_no: 5, packaged_on: "2026-09-04", outputs: [{ unit: "case", qty: 8, bbl: 0.8 }] },
      { ...base, id: "zero", run_no: 6, packaged_on: null, outputs: [{ unit: "case", qty: 0, bbl: 0 }] },
      { ...base, id: "cancelled", run_no: 7, packaged_on: null, closed_at: null, cancelled_at: "2026-09-05T01:30:00Z" },
      { ...base, id: "same", run_no: 8, planned_on: "2026-09-04", packaged_on: "2026-09-04", outputs: [{ unit: "keg", qty: 2, bbl: 1 }] },
    ], "America/Los_Angeles");
    expect(model.recent.map(row => [row.key, row.heading])).toEqual([
      ["late", "Sep 4, 2026 · 2 runs · 1.8 bbl packaged"], ["same", undefined],
      ["zero", "Sep 1, 2026 · 1 run"], ["cancelled", undefined],
    ]);
  });

  it("states a closed run's output by package unit and its share of barrels in kegs", () => {
    const run = { id: "r", run_no: 1, planned_on: "2026-09-05", started_at: null, closed_at: "2026-09-06", cancelled_at: null, brand_name: "Pils", vessel_name: null, qty_planned: 20 };
    const recent = (outputs: NonNullable<Parameters<typeof toPackagingRunsViewProps>[0][number]["outputs"]>) => toPackagingRunsViewProps([{ ...run, outputs }], "UTC").recent[0];
    expect(recent([{ unit: "keg", qty: 6, bbl: 3 }, { unit: "each", qty: 2, bbl: 0 }, { unit: "case", qty: 1, bbl: 9 }])).toMatchObject({ output: "1 case · 6 kegs · 2 units", kegPercent: 25 });
    // A recorded zero is stated; with no barrels there is no share to draw.
    expect(recent([{ unit: "keg", qty: 0, bbl: 0 }])).toMatchObject({ output: "0 kegs", kegPercent: undefined });
    // A format with no volume leaves the share unknown instead of guessing it.
    expect(recent([{ unit: "keg", qty: 1, bbl: null }, { unit: "case", qty: 4, bbl: 0.4 }]).kegPercent).toBeUndefined();
    expect(recent([]).output).toBeUndefined();
    // A day whose barrels are unknown names its runs only.
    expect(recent([{ unit: "keg", qty: 1, bbl: null }]).heading).toBe("Sep 5, 2026 · 1 run");
  });

  it("states barrels packaged against barrels planned, and flags a run under 90% of plan", () => {
    const run = { id: "r", run_no: 1, planned_on: "2026-09-05", started_at: null, closed_at: "2026-09-06", cancelled_at: null, brand_name: "Pils", vessel_name: null, qty_planned: 20 };
    const recent = (bbl: number | null, plannedBbl?: number | null) => toPackagingRunsViewProps([{
      ...run, planned: plannedBbl === undefined ? undefined : [{ unit: "case", qty: 5, bbl: plannedBbl }], outputs: [{ unit: "case", qty: 4, bbl }],
    }], "UTC").recent[0];
    expect(recent(9.64, 10)).toMatchObject({ packaged: "9.6 of 10 bbl", planPercent: 96, belowPlan: false });
    expect(recent(8.94, 10)).toMatchObject({ packaged: "8.9 of 10 bbl", planPercent: 89, belowPlan: true });
    // Over plan: the real numbers, and a bar that stops at full.
    expect(recent(8.1, 7.8)).toMatchObject({ packaged: "8.1 of 7.8 bbl", planPercent: 100, belowPlan: false });
    // Nothing planned, or a planned format with no volume: the packaged barrels alone.
    for (const planned of [0, null, undefined]) {
      expect(recent(6, planned).packaged).toBe("6 bbl");
      expect(recent(6, planned).planPercent).toBeUndefined();
    }
    // A packaged format with no volume has no barrels to state.
    expect(recent(null, 10).packaged).toBeUndefined();
  });

  it("states the plan by package unit and puts a material shortage ahead of physical work", () => {
    const base = { id: "r", run_no: 1, planned_on: "2026-09-05", started_at: null, closed_at: null, cancelled_at: null, brand_name: "Pils", vessel_name: "FV1", qty_planned: 44 };
    const upcoming = (run: Partial<Parameters<typeof toPackagingRunsViewProps>[0][number]>) => toPackagingRunsViewProps([{ ...base, ...run }], "UTC").upcoming[0];
    expect(upcoming({ planned: [{ unit: "keg", qty: 4, bbl: 2 }, { unit: "case", qty: 40, bbl: 4 }] }).quantity).toBe("40 cases · 4 kegs");
    // With no plan by unit supplied, the bare count stands and no unit is guessed.
    expect(upcoming({}).quantity).toBe("44");
    expect(upcoming({ planned: [] }).quantity).toBe("44");
    const ends = { name: "Can ends", short: 1480, unit: "each" };
    for (const started_at of [null, "2026-09-05"]) {
      expect(upcoming({ started_at, shortages: [ends] })).toMatchObject({ shortfall: "1,480 Can ends short", verb: "Resolve", tone: "attention" });
    }
    expect(upcoming({ shortages: [ends, { name: "Trays", short: 2, unit: "each" }, { name: "Labels", short: 9, unit: "each" }] }).shortfall).toBe("1,480 Can ends short, and 2 more materials");
    expect(upcoming({ shortages: [ends, { name: "Trays", short: 2, unit: "each" }] }).shortfall).toBe("1,480 Can ends short, and 1 more material");
    expect(upcoming({ shortages: [] })).toMatchObject({ shortfall: undefined, verb: "Start" });
  });

  it("lists tanks ready to package, each scheduling a run from that tank", () => {
    const tanks = [
      { occupancy_id: "o1", batch_id: "b1", vessel_name: "BT2", brand_name: "Pils", batch_no: 204, bbl: 18.25 },
      { occupancy_id: "o2", batch_id: "b2", vessel_name: null, brand_name: null, batch_no: null, bbl: 6 },
    ];
    const ready = toReadyToPackage(tanks, id => `/packaging?schedule=${id}`, id => `/batches/${id}`);
    expect(ready).toEqual([
      { key: "o1", tank: "BT2", brand: "Pils", batch: "B-0204", volume: "18.3 bbl", href: "/packaging?schedule=o1", batchHref: "/batches/b1" },
      { key: "o2", tank: "Unnamed tank", brand: "No brand", batch: "Batch", volume: "6 bbl", href: "/packaging?schedule=o2", batchHref: "/batches/b2" },
    ]);
    // A role that cannot open Batches (Warehouse) gets the batch as plain text.
    expect(toReadyToPackage(tanks, id => `/packaging?schedule=${id}`)[0].batchHref).toBeUndefined();
    const html = htmlOf(createElement(PackagingRunsView, { model: toPackagingRunsViewProps([], "UTC"), ready, actions: null }));
    expect(html).toContain("Ready to package");
    expect(html).toContain('href="/packaging?schedule=o1"');
    expect(html).toMatch(/<a[^>]*href="\/batches\/b1"[^>]*>B-0204<\/a>/);
    expect(html).toContain("Schedule");
    // Beer waiting in a tank is something to do, so the page is not empty.
    expect(html).not.toContain("No runs planned");
    // The inventory shows the same section with inert links.
    const frame = htmlOf(createElement(PackagingRunsView, { model: toPackagingRunsViewProps(packagingRuns, DEMO_TIME_ZONE), ready: toReadyToPackage(packagingReady) }));
    expect(frame).toContain("Ready to package");
    expect(frame).not.toMatch(/href="\/packaging/);
  });

  it("shows the same draw gap before close and from the saved outputs", () => {
    const packagedBbl = 6 * 0.09677419;
    const preview = htmlOf(createElement(PackagingCloseFields, { model: { ...hazyCloseFields, packagedBbl, bblDrawn: "0.774" } }));
    const closed = htmlOf(createElement(RunClosedView, { model: { ...runClosedHazy, bblDrawn: 0.774,
      outputs: [{ sku_id: "cases", sku_name: "Cases", qty_actual: 6, bbl: packagedBbl }] } }));
    const line = "Packaged 0.581 bbl · 0.193 bbl drawn but not packaged on this run";
    expect(preview).toContain(line);
    expect(preview.indexOf(line)).toBeLessThan(preview.indexOf("Close packaging run"));
    expect(closed).toContain(line);
  });

  it("does not flag an untouched draw when a closed run lands on a half-thousandth", () => {
    const closed = htmlOf(createElement(RunClosedView, { model: { ...runClosedHazy, bblDrawn: 9.168,
      outputs: [{ sku_id: "kegs", sku_name: "Sixtels", qty_actual: 55, bbl: 9.1685 }] } }));
    expect(closed).toContain("Packaged 9.168 bbl · 0 bbl drawn but not packaged on this run");
  });

  it("compares at draw precision without turning a short or missing draw into a loss", () => {
    const preview = (bblDrawn: string) => htmlOf(createElement(PackagingCloseFields, {
      model: { ...hazyCloseFields, packagedBbl: 0.58064514, bblDrawn },
    }));
    expect(preview("0.581")).toContain("Packaged 0.581 bbl · 0 bbl drawn but not packaged");
    expect(preview("0.5")).toContain("0.081 bbl packaged above the draw");
    expect(preview("")).not.toContain("drawn but not packaged");
  });

  it("Close names an actual count finer than two decimals beside its field", () => {
    const [first, ...rest] = hazyCloseFields.outputs;
    const html = htmlOf(createElement(PackagingCloseFields, { model: { ...hazyCloseFields, outputs: [{ ...first, qty: "1.005", whole: false }, ...rest] } }));
    expect(html).toContain("Enter at most two decimal places.");
    const describedBy = html.match(/aria-label="Actual units to record · [^>]*aria-describedby="([^" ]+)/)?.[1];
    expect(html).toContain(`id="${describedBy}"`);
  });

  it("draws each output as one row: its plan, its saved status and its actual field, with no table or card", () => {
    const model = { ...hazyCloseFields, outputs: [
      { id: "cases", name: "Pale cases", planned: 20, recorded: null, qty: "20" },
      { id: "kegs", name: "Pale kegs", planned: 120, recorded: 0, qty: "120", whole: true },
    ] };
    const html = htmlOf(createElement(PackagingCloseFields, { model }));
    const rows = html.match(/<div[^>]*data-row[^>]*>[\s\S]*?aria-label="Actual units to record · [^"]*"[^>]*>/g)!;
    expect(rows[0]).toMatch(/Pale cases[\s\S]*20 planned · not recorded[\s\S]*aria-label="Actual units to record · Pale cases"[^>]*value="20"/);
    expect(rows[1]).toMatch(/Pale kegs[\s\S]*120 planned · 0 recorded[\s\S]*aria-label="Actual units to record · Pale kegs"[^>]*value="120"/);
    expect(html).not.toContain("<table");
    expect(html).not.toContain("<section");
    expect(html).not.toContain("Planned units");
  });

  describe("Close packaging run materials: one row per source", () => {
    const can = { materialId: "can", name: "16oz can", unit: "each", lotTracked: false, qty: 3264, onHand: 9000, onOrder: 0, short: 0, bom: [] };
    const label = { materialId: "label", name: "Label roll", unit: "each", lotTracked: true, qty: 3264, onHand: 4000, onOrder: 480, short: 264, bom: [] };
    const tray = { materialId: "tray", name: "Case tray", unit: "each", lotTracked: false, qty: 136, onHand: 200, onOrder: 0, short: 0, bom: [] };
    const plan = {
      revision: "r", planned: [can, label, tray], lots: [{ id: "lot-1", materialId: "label", code: "L-0790" }],
      materials: [can, label, tray].map(({ materialId, name, unit, lotTracked }) => ({ id: materialId, name, unit, lotTracked })),
      sources: [
        { materialId: "can", locationId: "wh", binId: "dry", lotId: null, qty: 2000 },
        { materialId: "can", locationId: "wh", binId: "cold", lotId: null, qty: 7000 },
        { materialId: "label", locationId: "wh", binId: "dry", lotId: "lot-1", qty: 4000 },
      ],
    };
    const draft = { lotId: null, loss: "0", unused: "0" };
    const actuals = [
      { ...draft, key: "can-0", materialId: "can", locationId: "wh", binId: "dry", used: "2000" },
      { ...draft, key: "can-1", materialId: "can", locationId: "wh", binId: "cold", used: "1264" },
      { ...draft, key: "label-0", materialId: "label", locationId: "wh", binId: "dry", lotId: "lot-1", used: "3264" },
    ];
    const locations = [{ id: "wh", name: "Demo Warehouse" }];
    const bins = [{ id: "dry", location_id: "wh", name: "Dry" }, { id: "cold", location_id: "wh", name: "Cold" }];
    const html = htmlOf(createElement(PackagingCloseFields, { model: { ...hazyCloseFields, plan, actuals, locations, bins } }));
    const count = (text: string) => html.split(text).length - 1;

    it("lists materials once under Materials, with no separate plan table", () => {
      expect(html).toMatch(/<h2[^>]*>Materials<\/h2>/);
      expect(html).not.toContain("Planned materials");
      expect(html).not.toContain("Material actuals to record");
      expect(html).not.toContain("<table");
      expect(count(">Label roll<")).toBe(1);
      expect(count('aria-label="Used · Label roll (each)"')).toBe(1);
    });

    it("puts the plan, stock and shortage in the first row's detail and calls a split an extra source", () => {
      expect(html).toContain("Planned 3,264 each · 9,000 on hand");
      expect(html).toContain("Planned 3,264 each · 4,000 on hand · 480 on order · short 264");
      expect(count("Extra source")).toBe(1);
    });

    it("chooses each row's source with one Location · Bin pick, and a lot only for a lot-tracked material", () => {
      expect(html).not.toContain("Source location");
      expect(html).not.toContain("Source bin");
      expect(count('aria-label="Source · 16oz can"')).toBe(1);
      expect(count('aria-label="Source 2 · 16oz can"')).toBe(1);
      expect(count('aria-label="Source · Label roll"')).toBe(1);
      expect(html).toContain("Demo Warehouse · Cold");
      expect(html).toContain('aria-label="Lot · Label roll"');
      expect(html).not.toContain('aria-label="Lot · 16oz can"');
      expect(html).toContain("2,000 each available at this source");
    });

    it("shortens the visible number labels and keeps the material in each accessible name", () => {
      for (const label of ["Used", "Lost", "Unused"]) expect(html).toMatch(new RegExp(`<label[^>]*>${label}</label>`));
      expect(html).toContain('aria-label="Damaged / lost · 16oz can (each)"');
      expect(html).toContain('aria-label="Unused returned · Label roll (each)"');
      expect(count('aria-label="Remove source · 16oz can"')).toBe(1);
      expect(count('aria-label="Remove source 2 · 16oz can"')).toBe(1);
      expect(count('aria-label="Used 2 · 16oz can (each)"')).toBe(1);
    });

    it("puts Remove on the row's right and the numbers and picks under its title, where they get the row's width", () => {
      expect(html).toMatch(/data-slot="item-actions"[^>]*><button[^>]*aria-label="Remove source · Label roll"/);
      const footer = html.match(/<div[^>]*data-slot="item-footer"[^>]*>(?:(?!data-slot="item-footer")[\s\S])*?aria-label="Lot · Label roll"/)![0];
      expect(footer).toContain('aria-label="Used · Label roll (each)"');
      expect(footer).toContain('aria-label="Source · Label roll"');
    });

    it("keeps a planned material with no source as a row that offers Add source", () => {
      expect(html).toContain("Planned 136 each · no source recorded");
      expect(html).toMatch(/<button[^>]*aria-label="Add source · Case tray"[^>]*>Add source<\/button>/);
    });

    it("keeps one filled button, Close packaging run, and draws Add material source as a ghost", () => {
      const filled = [...html.matchAll(/<button[^>]*data-variant="(default|irreversible|destructive)"[^>]*>([\s\S]*?)<\/button>/g)].map(match => match[2]);
      expect(filled).toEqual(["Close packaging run"]);
      expect(html).toMatch(/<button[^>]*data-variant="ghost"[^>]*>Add material source<\/button>/);
    });

    it("titles a blank row Extra source and puts its Material pick first in the foot, outside the clamped title", () => {
      const blank = htmlOf(createElement(PackagingMaterialActuals, { plan, locations, bins, rows: [{ ...draft, key: "new", materialId: "", locationId: "", binId: "", used: "0" }] }));
      expect(blank).toMatch(/data-slot="item-title"[^>]*>Extra source<[\s\S]*?data-slot="item-description"[^>]*>Choose a material</);
      expect(blank).toMatch(/data-slot="item-footer"[^>]*>(?:(?!aria-label="Used)[\s\S])*?aria-label="Material 1"/);
    });

    it("marks a short row and an overdrawn row with the warning dot", () => {
      const dot = 'aria-label="Needs attention"';
      // Each render plans only the material it shows, so no unsourced row adds a dot of its own.
      const row = (planned: typeof plan.planned, rows: typeof actuals) => htmlOf(createElement(PackagingMaterialActuals, { plan: { ...plan, planned }, locations, bins, rows }));
      expect(row([can], [actuals[0]])).not.toContain(dot);
      expect(row([can], [{ ...actuals[0], used: "2001" }])).toContain(dot);
      expect(row([label], [actuals[2]])).toContain(dot);
    });

    it("passes disabled to Remove and Add source", () => {
      const off = htmlOf(createElement(PackagingMaterialActuals, { plan, locations, bins, rows: actuals, disabled: true }));
      expect(off).toMatch(/<button[^>]*aria-label="Remove source · Label roll"[^>]*disabled=""|<button[^>]*disabled=""[^>]*aria-label="Remove source · Label roll"/);
      expect(off).toMatch(/<button[^>]*aria-label="Add source · Case tray"[^>]*disabled=""|<button[^>]*disabled=""[^>]*aria-label="Add source · Case tray"/);
    });

    it("says the correction's available stock is after reversal", () => {
      const correction = htmlOf(createElement(PackagingMaterialCorrection, { plan, rows: actuals, locations, bins, reason: "" }));
      expect(correction).toContain("2,000 each available after reversal");
      expect(correction).not.toContain("available at this source");
    });
  });

  it("withholds closing for missing actual outputs and permits recovery of the saved close", () => {
    const model = { ...hazyCloseFields, outputs: [{ ...hazyCloseFields.outputs[0], qty: "" }] };
    const incomplete = htmlOf(createElement(PackagingCloseFields, { model }));
    expect(incomplete).toContain("an actual count for every output");
    expect(incomplete).toMatch(/<button\b[^>]*disabled=""[^>]*>Close packaging run<\/button>/);
    const retry = htmlOf(createElement(PackagingCloseFields, { model, disabled: true, retry: true }));
    expect(retry).toMatch(/<button\b(?![^>]*disabled=)[^>]*>Retry unchanged close<\/button>/);
    expect(retry).not.toContain("an actual count for every output");
  });

  it("Correct counts edits the recorded counts and draw, and asks for a bin only when the run made no stock", () => {
    const model = { ...hazyCloseFields, reason: "Counted the pallet again", choosesBin: false, bblDrawn: "0", outputs: [
      { id: "cases", name: "Pale cases", planned: 20, recorded: 20, qty: "0" },
      { id: "kegs", name: "Pale kegs", planned: 4, recorded: 0, qty: "0", whole: true },
    ] };
    const render = (patch: Partial<typeof model> = {}) => htmlOf(createElement(PackagingCountCorrection, { model: { ...model, ...patch } }));
    const ready = render();
    expect(ready).toMatch(/Pale cases[\s\S]*20 planned · 20 recorded[\s\S]*aria-label="Actual units to record · Pale cases"[^>]*value="0"/);
    expect(ready).toMatch(/<button\b(?![^>]*disabled=)[^>]*>Correct counts<\/button>/);
    expect(ready).not.toContain("Finished goods");
    for (const [patch, message] of [
      [{ reason: " " }, "Still needed: a correction reason."],
      [{ bblDrawn: "" }, "Still needed: barrels drawn of zero or more."],
      [{ bblDrawn: "-1" }, "Still needed: barrels drawn of zero or more."],
      [{ outputs: [{ ...model.outputs[0], qty: "" }] }, "Still needed: an actual count for every output."],
      [{ outputs: [{ ...model.outputs[1], qty: "1.5" }] }, "Still needed: valid actual counts (whole numbers for kegs, at most two decimal places for the rest)."],
      [{ choosesBin: true, locationId: "", binId: "" }, "Still needed: a finished goods location and a finished goods bin."],
    ] as const) {
      const html = render(patch as Partial<typeof model>);
      expect(html).toContain(message);
      expect(html).toMatch(/<button\b[^>]*disabled=""[^>]*>Correct counts<\/button>/);
    }
    expect(render({ choosesBin: true })).toContain("Finished goods bin");
    const retry = htmlOf(createElement(PackagingCountCorrection, { model: { ...model, reason: "" }, disabled: true, retry: true }));
    expect(retry).not.toContain("Still needed");
    expect(retry).toMatch(/<button\b(?![^>]*disabled=)[^>]*>Retry unchanged correction<\/button>/);
  });

  it("requires a correction reason and complete replacement material actuals", () => {
    const { plan, actuals: rows, locations, bins } = hazyCloseFields;
    const complete = { plan, rows, locations, bins, reason: "Counted damaged cans" };
    expect(htmlOf(createElement(PackagingMaterialCorrection, complete))).toMatch(/<button\b(?![^>]*disabled=)[^>]*>Correct material actuals<\/button>/);
    const incomplete = "Still needed: complete material actuals within source stock for every planned material.";
    for (const { props, message } of [
      { props: { ...complete, reason: " " }, message: "Still needed: a correction reason." },
      { props: { ...complete, rows: [] }, message: incomplete },
      { props: { ...complete, plan: { ...plan, sources: [] } }, message: incomplete },
    ]) {
      const html = htmlOf(createElement(PackagingMaterialCorrection, props));
      expect(html).toContain(message);
      expect(html).toMatch(/<button\b[^>]*disabled=""[^>]*>Correct material actuals<\/button>/);
    }
    const retry = htmlOf(createElement(PackagingMaterialCorrection, { ...complete, reason: "", rows: [], disabled: true, retry: true }));
    expect(retry).not.toContain("Still needed");
    expect(retry).toMatch(/<button\b(?![^>]*disabled=)[^>]*>Retry unchanged correction<\/button>/);
  });

  it("labels each material actual by its material, not by a row number that reads as a quantity", () => {
    const row = { key: "a", materialId: "shell", locationId: "", binId: "", lotId: null, used: "0", loss: "0", unused: "0" };
    const html = htmlOf(createElement(PackagingMaterialActuals, {
      plan: { revision: "1", planned: [], sources: [], materials: [{ id: "shell", name: "Keg shell", unit: "each", lotTracked: false }], lots: [] },
      locations: [], bins: [], rows: [row, { ...row, key: "b", materialId: "" }],
    }));
    expect(html).toContain("Used · Keg shell (each)");
    expect(html).toContain("Damaged / lost · Keg shell (each)");
    expect(html).toContain("Unused returned · source 2 (base units)");
    expect(html).not.toMatch(/Used 1 \(/);
  });

  it("always draws Upcoming, saying so when no run is scheduled", () => {
    const closed = { id: "r", run_no: 1, planned_on: "2026-09-05", started_at: null, closed_at: "2026-09-06", cancelled_at: null, brand_name: "Pils", vessel_name: null, qty_planned: 20 };
    const html = htmlOf(createElement(PackagingRunsView, { model: toPackagingRunsViewProps([closed], "UTC"), actions: null }));
    expect(html).toMatch(/Upcoming[\s\S]*No runs scheduled\.[\s\S]*Recent/);
  });

  it("Recent shows run, brand, output and barrels packaged of planned, and marks a cancelled run", () => {
    const run = { id: "r", run_no: 1, planned_on: "2026-09-05", started_at: null, closed_at: "2026-09-06", cancelled_at: null, brand_name: "Pils", vessel_name: null, qty_planned: 20 };
    const table = (runs: Parameters<typeof toPackagingRunsViewProps>[0]) => htmlOf(createElement(PackagingRunsView, { model: toPackagingRunsViewProps(runs, "UTC") })).match(/<table\b[\s\S]*?<\/table>/)![0];
    const text = (html: string, tag: string) => [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g"))].map(match => match[1].replace(/<[^>]*>/g, ""));
    const listed = table([{ ...run, planned: [{ unit: "case", qty: 5, bbl: 0.5 }], outputs: [{ unit: "case", qty: 4, bbl: 0.4 }] }, { ...run, id: "x", run_no: 2, closed_at: null, cancelled_at: "2026-09-06" }]);
    expect(text(listed, "th")).toEqual(["Run", "Brand", "Output", "Packaged of planned"]);
    expect(text(listed, "td")).toEqual(["Sep 5, 2026 · 1 run · 0.4 bbl packaged", "RUN-0001", "Pils", "4 cases", "0.4 of 0.5 bbl", "RUN-0002", "Pils", "Cancelled", ""]);
    // With no barrels on any run, the column is left out.
    expect(text(table([{ ...run, outputs: [{ unit: "keg", qty: 1, bbl: null }] }]), "th")).toEqual(["Run", "Brand", "Output"]);
  });

  it("explains every missing scheduling requirement without requiring a source tank (#1256)", () => {
    const model = toSchedulePackagingRunView({ brands: [], occupancies: [], skus: [] }, { brandId: "", occupancyId: "", plannedOn: "", qty: {} });
    expect(scheduleRunReason(model)).toBe("Still needed: a brand, a planned date, and a positive planned output quantity.");
    const dated = { ...model, brandId: "b1", plannedOn: "2026-10-23" };
    expect(scheduleRunReason(dated)).toBe("Still needed: a positive planned output quantity.");
    for (const qty of ["", "0", "-1", "not a quantity"]) {
      expect(scheduleRunReason({ ...dated, outputs: [{ key: "s1", title: "Keg", detail: "", qty }] })).not.toBeNull();
    }
    const ready = { ...dated, outputs: [{ key: "s1", title: "Keg", detail: "", qty: "2" }] };
    expect(scheduleRunReason(ready)).toBeNull();
    expect(scheduleRunReason({ ...ready, brandId: "" })).toBe("Still needed: a brand.");
    expect(scheduleRunReason({ ...ready, plannedOn: "" })).toBe("Still needed: a planned date.");
    const readyHtml = htmlOf(createElement(SchedulePackagingRunView, { model: ready }));
    expect(readyHtml).not.toContain("Still needed:");
    expect(readyHtml.match(/<button[^>]*>Save run plan/)?.[0]).not.toContain(' disabled=""');
    const html = htmlOf(createElement(SchedulePackagingRunView, { model }));
    expect(html).toContain("Still needed:");
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Save run plan/);
  });

  it("explains empty brands and open tanks beside real pickers (#1256)", () => {
    const model = toSchedulePackagingRunView({ brands: [], occupancies: [], skus: [] }, { brandId: "", occupancyId: "", plannedOn: "", qty: {} });
    const html = htmlOf(createElement(SchedulePackagingRunView, { model, catalogHref: "/catalog" }));
    expect(html).toContain("No brands yet.");
    expect(html).toMatch(/href="\/catalog"[^>]*>Add a brand in Catalog/);
    expect(html).toContain("No occupied tanks yet. Leave the source blank and pick it before starting the run.");
    expect(html).toMatch(/<button[^>]*role="combobox"[^>]*aria-label="Source tank · optional"/);
    expect(html).not.toMatch(/<input[^>]*placeholder="No source yet"/);
    expect(htmlOf(createElement(SchedulePackagingRunView, { model }))).not.toContain('href="/catalog"');
    const nonCreator = htmlOf(createElement(SchedulePackagingRunView, { model, catalogHref: null }));
    expect(nonCreator).toContain("An admin or sales member can add a brand in Catalog.");
    expect(nonCreator).not.toMatch(/<a [^>]*>Add a brand in Catalog/);
    const populated = htmlOf(createElement(SchedulePackagingRunView, { model: schedulePackagingRun }));
    expect(populated).not.toContain("No brands yet.");
    expect(populated).not.toContain("No occupied tanks yet.");
  });

  it("builds the live Schedule run model from the page's reads, gating what they cannot say", () => {
    const data = {
      brands: [{ id: "b1", name: "Pils" }, { id: "b2", name: "Stout", alias: "Field Notes #14" }],
      occupancies: [{ occupancy_id: "o1", vessel_name: "FV1", brand_name: "Pils", batch_no: 12, bbl: 20 }],
      skus: [
        { id: "s1", name: "Pils ½ bbl", brand_id: "b1", format_volume: { bbl_per_unit: 0.5 } },
        { id: "s2", name: "Pils case", brand_id: "b1", format_volume: null },
        { id: "s3", name: "Stout ½ bbl", brand_id: "b2", format_volume: { bbl_per_unit: 0.5 } },
      ],
    };
    const empty = toSchedulePackagingRunView(data, { brandId: "", occupancyId: "", plannedOn: "", qty: {} });
    // A brand's staff-only alias follows its name in the picker (brand-alias.md).
    expect(empty.brandOptions).toEqual([{ value: "b1", label: "Pils" }, { value: "b2", label: "Stout · Field Notes #14" }]);
    expect(empty.outputs).toEqual([]);
    expect(empty.sourceOptions[0]).toEqual({ value: "", label: "No source yet" });
    expect(empty.source).toBe("");
    expect(empty.leftInSource).toBeUndefined();
    // No shortfall read exists, so the model never claims a materials table.
    expect(empty.materials).toBeUndefined();

    const model = toSchedulePackagingRunView(data, { brandId: "b1", occupancyId: "o1", plannedOn: "2026-10-01", qty: { s1: "10", s3: "4" } });
    expect(model.outputs.map((o) => o.key)).toEqual(["s1", "s2"]);
    expect(model.outputs[0]).toEqual({ key: "s1", title: "Pils ½ bbl", detail: "5 bbl", qty: "10" });
    expect(model.outputs[1].detail).toBe("");
    expect(model.source).toBe("FV1 · Pils");
    expect(model.sourceDetail).toBe("B-0012 · 20 bbl");
    expect(model).toMatchObject({ leftLabel: "Left in FV1", leftInSource: "15 bbl" });
    // Kegs and cases rarely multiply out evenly: a barrel or more shows at most three decimals.
    const uneven = toSchedulePackagingRunView({ ...data, skus: [{ id: "s1", name: "Pils sixtel", brand_id: "b1", format_volume: { bbl_per_unit: 0.16129032 } }] },
      { brandId: "b1", occupancyId: "o1", plannedOn: "", qty: { s1: "48" } });
    expect([uneven.outputs[0].detail, uneven.leftInSource]).toEqual(["7.742 bbl", "12.258 bbl"]);
    const over = toSchedulePackagingRunView({ ...data, skus: [{ id: "s1", name: "Pils case", brand_id: "b1", format_volume: { bbl_per_unit: 0.09677419 } }] },
      { brandId: "b1", occupancyId: "o1", plannedOn: "", qty: { s1: "240" } });
    expect(over.leftInSource).toBe("−3.226 bbl");
    expect(over.sourceWarning).toBeDefined();
    // 120 sixtels are the whole 20 bbl; the stored size rounds up, which is not a shortage.
    const exact = toSchedulePackagingRunView({ ...data, skus: [{ id: "s1", name: "Pils sixtel", brand_id: "b1", format_volume: { bbl_per_unit: 0.16666667 } }] },
      { brandId: "b1", occupancyId: "o1", plannedOn: "", qty: { s1: "120" } });
    expect([exact.leftInSource, exact.sourceWarning]).toEqual(["0 bbl", undefined]);
    // A count the field refuses plans nothing, so it does not ask for materials either.
    expect(plannedPackageQty("1.005")).toBe(0);
    // A planned SKU with no known barrels per unit leaves the remainder unknown, not guessed.
    expect(toSchedulePackagingRunView(data, { brandId: "b1", occupancyId: "o1", plannedOn: "", qty: { s2: "3" } }).leftInSource).toBeUndefined();
  });

  it("requires whole planned kegs without rejecting fractional non-keg packages or dropping an invalid spare line (#1380)", () => {
    const data = {
      brands: [{ id: "b", name: "Fictional Pils" }], occupancies: [],
      skus: [
        { id: "keg", name: "Draft package", brand_id: "b", formats: { package_type: "keg" }, format_volume: { bbl_per_unit: 0.5 } },
        { id: "case", name: "Keg-named case", brand_id: "b", formats: { package_type: "can" }, format_volume: { bbl_per_unit: 0.1 } },
      ],
    };
    const draft = { brandId: "b", occupancyId: "", plannedOn: "2026-10-25", qty: { keg: "1.5", case: "2" } };
    expect(scheduleRunReason(toSchedulePackagingRunView(data, draft))).not.toBeNull();
    expect(scheduleRunReason(toSchedulePackagingRunView(data, { ...draft, qty: { keg: "2", case: "1.5" } }))).toBeNull();
    // A typed count that is refused is one problem, not also a missing one.
    expect(scheduleRunReason(toSchedulePackagingRunView(data, { ...draft, qty: { case: "1.005" } }))).toMatch(/^Still needed: valid planned quantities/);
    for (const keg of ["1e1", "-1", "NaN"]) {
      expect(scheduleRunReason(toSchedulePackagingRunView(data, { ...draft, qty: { keg, case: "2" } }))).not.toBeNull();
    }
  });

  it("warns about a selected tank shortage but permits that plan and a legitimate no-source plan (#1380)", () => {
    const data = {
      brands: [{ id: "b", name: "Fictional Pils" }],
      occupancies: [{ occupancy_id: "o", vessel_name: "Fictional brite", brand_name: "Fictional Pils", batch_no: 1, bbl: 5 }],
      skus: [{ id: "keg", name: "Draft package", brand_id: "b", formats: { package_type: "keg" }, format_volume: { bbl_per_unit: 0.5 } }],
    };
    const draft = { brandId: "b", occupancyId: "o", plannedOn: "2026-10-25", qty: { keg: "11" } };
    const model = toSchedulePackagingRunView(data, draft);
    expect(model.sourceWarning).toContain("more beer");
    expect(scheduleRunReason(model)).toBeNull();
    const noSource = toSchedulePackagingRunView(data, { ...draft, occupancyId: "" });
    expect(noSource.sourceWarning).toBeUndefined();
    expect(noSource.leftInSource).toBeUndefined();
    expect(scheduleRunReason(noSource)).toBeNull();
  });

  it("warns only before brewery-local today and visibly marks only active overdue plans (#1380)", () => {
    const at = new Date("2026-10-26T01:00:00Z");
    const today = breweryDate("America/Los_Angeles", at);
    const draft = { brandId: "", occupancyId: "", plannedOn: "2026-10-24", qty: {} };
    const data = { brands: [], occupancies: [], skus: [] };
    expect(toSchedulePackagingRunView(data, draft, today).dateWarning).toContain("past");
    expect(toSchedulePackagingRunView(data, { ...draft, plannedOn: today }, today).dateWarning).toBeUndefined();
    const base = { run_no: 1, planned_on: "2026-10-24", started_at: null, closed_at: null, cancelled_at: null, brand_name: "Fictional Pils", vessel_name: null, qty_planned: 2 };
    const model = toPackagingRunsViewProps([
      { ...base, id: "old" }, { ...base, id: "today", planned_on: today },
      { ...base, id: "started", vessel_name: "FV1", started_at: "2026-10-24T18:00:00Z" },
      { ...base, id: "started today", planned_on: today, vessel_name: "FV1", started_at: at.toISOString() },
      { ...base, id: "reconcile", packaging_pending: true },
      { ...base, id: "closed", closed_at: at.toISOString() }, { ...base, id: "cancelled", cancelled_at: at.toISOString() },
    ], "America/Los_Angeles", undefined, at);
    expect(model.upcoming.map(row => row.overdue)).toEqual([true, false, true, false, undefined]);
    expect(model.recent.every(row => !row.overdue)).toBe(true);
    expect(htmlOf(createElement(PackagingRunsView, { model }))).toContain("Overdue");
  });

  it("offers empty-package recovery only to catalog creators and keeps inventory destinations inert (#1380)", () => {
    const model = toSchedulePackagingRunView({ brands: [{ id: "b", name: "Fictional Pils" }], occupancies: [], skus: [] }, { brandId: "b", occupancyId: "", plannedOn: "", qty: {} });
    expect(htmlOf(createElement(SchedulePackagingRunView, { model, catalogHref: "/catalog" }))).toMatch(/href="\/catalog"[^>]*>Add a package in Catalog/);
    const denied = htmlOf(createElement(SchedulePackagingRunView, { model, catalogHref: null }));
    expect(denied).toContain("An admin or sales member can add a package in Catalog.");
    expect(denied).not.toContain('href="/catalog"');
    expect(htmlOf(createElement(SchedulePackagingRunView, { model }))).not.toContain('href="/catalog"');
  });

  // #1125: copy and labels only; repack has no damage input.
  it("labels the Repack fields and says on the page that repack records no damage", () => {
    const view = createElement(RepackView, { model: repackCase, footer: null });
    const html = htmlOf(view);
    const forId = /<label[^>]*for="([^"]+)"[^>]*>Packages to repack<\/label>/.exec(html)?.[1];
    expect(forId).toBeTruthy();
    expect(html).toMatch(new RegExp(`<input[^>]*id="${forId}"`));
    expect(html).toMatch(/>Package to break down</);
    expect(html).not.toMatch(/Damaged on break/);
    expect(html).toMatch(/<input[^>]*aria-describedby="[^"]+-qty-note"/);
    expect(html).toContain(">Repack does not record damage.<");
    expect(helpTexts(view)["Packages to repack"]).toMatch(/Up to two decimal places, and what it makes must fit two as well\.$/);
  });

  it("explains Untracked stock beside the Lot picker that offers it", () => {
    // The inventory fixture carries the lot list, so the frame shows the picker and its help.
    expect(helpTexts(createElement(RepackView, { model: repackCase, footer: null })).Lot).toBe("Untracked stock was recorded without a lot. If this bin holds lotted packages, pick their lot.");
  });
});
