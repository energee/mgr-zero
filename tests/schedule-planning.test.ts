import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SchedulePackagingRunView } from "@/components/mgr/views/schedule-packaging-run";
import { scheduleRunSelection, scheduleRunReason, toSchedulePackagingRunView, type ScheduleRunData } from "@/lib/mgr/schedule-packaging-run-view";

const data: ScheduleRunData = {
  brands: [{ id: "pils", name: "Pils" }, { id: "stout", name: "Stout" }],
  occupancies: [
    { occupancy_id: "fv1", vessel_name: "FV1", brand_id: "pils", brand_name: "Pils", batch_no: 1, bbl: 2 },
    { occupancy_id: "fv2", vessel_name: "FV2", brand_id: "stout", brand_name: "Stout", batch_no: 2, bbl: 3 },
    { occupancy_id: "unbranded", vessel_name: "FV3", brand_id: null, brand_name: null, batch_no: 3, bbl: 1 },
  ],
  skus: [{ id: "case", name: "Pils cases", brand_id: "pils", format_volume: { bbl_per_unit: 0.1 } }],
};
const draft = { brandId: "pils", occupancyId: "fv1", plannedOn: "2026-12-29", qty: { case: "8" } };
const run = { id: "other", run_no: 3, occupancy_id: "fv1", closed_at: null, cancelled_at: null, planned: [{ bbl: 1.5 }] };

describe("packaging planning", () => {
  it("keeps the brand fixed while editing packages and tank, with date changes left to Reschedule", () => {
    const html = renderToStaticMarkup(createElement(SchedulePackagingRunView, {
      model: toSchedulePackagingRunView(data, draft), editing: true,
    }));
    expect(html).toContain("Pils");
    expect(html).toContain("Source tank");
    expect(html).toContain("Planned outputs");
    expect(html).not.toContain('id="schedule-run-brand"');
    expect(html).not.toContain("Planned date");
  });
  it("subtracts only other unfinished loads on the chosen tank and keeps overbooking advisory", () => {
    const model = toSchedulePackagingRunView({ ...data, runs: [
      run,
      { ...run, id: "self", run_no: 4, planned: [{ bbl: 0.8 }] },
      { ...run, id: "closed", closed_at: "2026-12-28" },
      { ...run, id: "cancelled", cancelled_at: "2026-12-28" },
      { ...run, id: "elsewhere", occupancy_id: "fv2" },
    ] }, draft, "2026-12-29", "self");
    expect(model.alreadyPlanned).toEqual(["1.5 bbl (RUN-0003)"]);
    expect(model.leftInSource).toBe("−0.3 bbl");
    expect(model.sourceWarning).toBe("The runs planned from this tank need more beer than it holds. You can still save it.");
    expect(scheduleRunReason(model)).toBeNull();
  });

  it("explains an unavailable planned source without preventing a quantity-only edit", () => {
    for (const occupancies of [[], [{ ...data.occupancies[0], brand_id: "stout" }]]) {
      const model = toSchedulePackagingRunView({ ...data, occupancies }, draft, undefined, "self");
      expect(model.sourceUnavailable).toContain("planned tank is no longer available");
      expect(model.sourceOptions).toContainEqual({ value: "fv1", label: "Keep planned source (unavailable)" });
      expect(model.leftInSource).toBeUndefined();
      expect(scheduleRunReason(model)).toBeNull();
    }
  });

  it("names unknown-volume runs without inventing a total or a remainder", () => {
    const model = toSchedulePackagingRunView({ ...data, runs: [run, { ...run, id: "unknown", run_no: 5, planned: [{ bbl: null }] }] }, draft);
    expect(model.alreadyPlanned).toEqual(["1.5 bbl (RUN-0003)", "RUN-0005 · volume unknown"]);
    expect(model.leftInSource).toBeUndefined();
    expect(toSchedulePackagingRunView({ ...data, runs: [run] }, { ...draft, occupancyId: "" }).alreadyPlanned).toEqual([]);
  });

  it("chooses the tank's brand, clears mismatches on brand changes, and retains unbranded tanks", () => {
    expect(scheduleRunSelection(data, { ...draft, brandId: "" }, "occupancyId", "fv2")).toMatchObject({ brandId: "stout", occupancyId: "fv2" });
    expect(scheduleRunSelection(data, draft, "brandId", "stout")).toMatchObject({ brandId: "stout", occupancyId: "" });
    expect(scheduleRunSelection(data, { ...draft, occupancyId: "unbranded" }, "brandId", "stout")).toMatchObject({ brandId: "stout", occupancyId: "unbranded" });
    expect(scheduleRunSelection(data, draft, "occupancyId", "unbranded")).toMatchObject({ brandId: "pils", occupancyId: "unbranded" });
    expect(toSchedulePackagingRunView(data, draft).sourceOptions.map(option => option.value)).toEqual(["", "fv1", "unbranded"]);
    expect(toSchedulePackagingRunView(data, { ...draft, brandId: "" }).sourceOptions.map(option => option.value)).toEqual(["", "fv1", "fv2", "unbranded"]);
  });
});
