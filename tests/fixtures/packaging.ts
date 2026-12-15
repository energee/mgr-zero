import type { PackagingRunSnapshot, ReadyTank } from "@/lib/mgr/packaging-runs-view";
import type { RepackViewModel } from "@/lib/mgr/repack-view";
import type { SchedulePackagingRunViewModel } from "@/lib/mgr/schedule-packaging-run-view";

export const packagingRuns: PackagingRunSnapshot[] = [
  { id: "run31", run_no: 31, planned_on: "2026-09-05", started_at: null, closed_at: null, cancelled_at: null, brand_name: "Hazy cans", vessel_name: "FV3", qty_planned: 118, planned: [{ unit: "case", qty: 118, bbl: 11.4 }], shortages: [{ name: "Ends", short: 480, unit: "each" }] },
  { id: "run32", run_no: 32, planned_on: "2026-09-09", started_at: null, closed_at: null, cancelled_at: null, brand_name: "Pils ½ bbl", vessel_name: "FV1", qty_planned: 40, planned: [{ unit: "keg", qty: 40, bbl: 20 }] },
  { id: "run33", run_no: 33, planned_on: "2026-09-11", started_at: null, closed_at: null, cancelled_at: null, brand_name: "Stout cans", vessel_name: null, qty_planned: 0 },
  { id: "run30", run_no: 30, planned_on: "2026-09-02", started_at: "2026-09-02", closed_at: "2026-09-02", cancelled_at: null, brand_name: "Pils cans", vessel_name: "FV1", qty_planned: 96, planned: [{ unit: "case", qty: 99, bbl: 9.6 }], outputs: [{ unit: "case", qty: 96, bbl: 9.3 }] },
  { id: "run29", run_no: 29, planned_on: "2026-09-02", started_at: "2026-09-02", closed_at: "2026-09-02", cancelled_at: null, brand_name: "Hazy IPA", vessel_name: "FV3", qty_planned: 98, planned: [{ unit: "case", qty: 72, bbl: 7 }, { unit: "keg", qty: 26, bbl: 13 }], outputs: [{ unit: "case", qty: 62, bbl: 6 }, { unit: "keg", qty: 26, bbl: 13 }] },
  { id: "run28", run_no: 28, planned_on: "2026-08-27", started_at: "2026-08-27", closed_at: "2026-08-27", cancelled_at: null, brand_name: "Helles cans", vessel_name: "FV2", qty_planned: 110, planned: [{ unit: "case", qty: 126, bbl: 12.2 }], outputs: [{ unit: "case", qty: 110, bbl: 10.6 }] },
];

export const packagingReady: ReadyTank[] = [
  { occupancy_id: "bt2", batch_id: "batch-418", vessel_name: "BT2", brand_name: "Amber", batch_no: 418, bbl: 18.5 },
];

export const schedulePackagingRun: SchedulePackagingRunViewModel = {
  plannedOn: "2026-09-05",
  brandId: "hazy",
  brandOptions: [{ value: "hazy", label: "Hazy IPA" }, { value: "pils", label: "Pils" }],
  occupancyId: "fv3",
  sourceOptions: [{ value: "", label: "No source yet" }, { value: "fv3", label: "FV3 · Hazy IPA · 42 bbl" }, { value: "fv1", label: "FV1 · Pils · 38 bbl" }],
  source: "FV3 · Hazy IPA",
  sourceDetail: "B-0416 · 42.0 bbl · gravity 2.1 · ready",
  outputs: [
    { key: "case", title: "Hazy · case · 24×16 oz", detail: "39.6 bbl · on the wholesale list", qty: "118", listed: true },
    { key: "half", title: "Hazy · ½ bbl keg", detail: "2.0 bbl · on the wholesale list", qty: "4", whole: true, listed: true },
    { key: "sixth", title: "Hazy · ⅙ bbl keg", detail: "not listed this run", qty: "0", whole: true, listed: false },
  ],
  leftInSource: "0.4 bbl · loss at close unless held",
  leftLabel: "Left in FV3",
  materials: [["cans", "2,832 each", "3,100", "0"], ["ends", "2,832 each", "2,400", "432"], ["labels", "2,832 each", "5,000", "0"], ["trays", "118 each", "140", "0"]],
  warning: "432 ends short. Save the plan now; closing requires enough stock for confirmed used plus lost quantities.",
};

export const repackCase: RepackViewModel = {
  parent: "Hazy IPA · case · 24×16oz",
  location: "Warehouse · Walk-in",
  // A lot list (and a bin, so the picker is live) draws the Lot picker with its Untracked stock help (#1125).
  binId: "walk-in",
  lots: [{ id: "l-260901-hz", name: "L-260901-HZ · 12 available" }],
  lotId: "l-260901-hz",
  qty: "1",
  unit: "case",
  tape: [["−1 case · repack", "0.096774 bbl"], ["+6 four-pack · repack", "derived from the case total"], ["Case tray ×1", "return to stock"], ["PakTech ×6", "consumed"]],
  preview: "Preview: conserves 0.096774 bbl · same location and bin · not a TTB removal",
};
