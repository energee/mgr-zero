import { describe, expect, it } from "vitest";
import { batchCompletionWorkflow, batchPhase, cellarWorkflow, packagingMaterialsWorkflow, packagingPhase, productionWorkflow, vesselPhase } from "@/lib/mgr/production-workflow";
import { toCellarMapViewProps } from "@/lib/mgr/cellar-map-view";
import { toPackagingRunsViewProps } from "@/lib/mgr/packaging-runs-view";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BrewDayView } from "@/components/mgr/views/brew-day";
import { brewCorrectionModel, brewTurnModel, canRecordBrewDay } from "@/lib/mgr/brew-day-view";
import { brewDayTurnsHazy } from "./fixtures/production";

const batch = { cancelled_at: null, closed_at: null, brewed_on: null };
const run = { cancelled_at: null, closed_at: null, started_at: null, occupancy_id: null };

describe("production workflow decisions", () => {
  it("keeps transferred and completed batches out of brew preparation", () => {
    expect(batchPhase(batch, false)).toBe("planned");
    expect(batchPhase(batch, true)).toBe("active");
    expect(batchPhase({ ...batch, brewed_on: "2026-10-01" }, false)).toBe("active");
    expect(productionWorkflow("get_brew_day", { batch, occupancy: { id: "tank" } })?.state).toBe("active");
    const completed = productionWorkflow("get_brew_day", { batch: { ...batch, brewed_on: "2026-10-01", closed_at: "2026-10-02" }, occupancy: null });
    expect(completed).toEqual({ state: "completed" });
    expect(productionWorkflow("get_brew_day_plan", { batch: { ...batch, cancelled_at: "2026-10-02" } })).toEqual({ state: "cancelled" });
  });

  it("requires completion review instead of claiming an open batch can immediately close", () => {
    const decision = productionWorkflow("get_brew_day", { batch: { ...batch, brewed_on: "2026-10-01" }, occupancy: null });
    expect(decision?.actions).toContainEqual({ command: "get_batch_completion_preview", label: "Review batch completion" });
    expect(decision?.actions?.some(action => action.command === "complete_batch")).toBe(false);
  });

  it("honors the database acknowledgement flag, not a duplicated volume threshold", () => {
    const review = { closedAt: null, inTankRequiresConfirmation: true };
    expect(batchCompletionWorkflow(review).actions).toContainEqual({ command: "complete_batch", label: "Complete batch", blockedBy: "in_tank_loss_acknowledgement_required" });
    expect(batchCompletionWorkflow(review, true).state).toBe("ready");
    expect(batchCompletionWorkflow({ closedAt: null, inTankRequiresConfirmation: false }).state).toBe("ready");
    expect(productionWorkflow("get_batch_completion_preview", review)?.state).toBe("acknowledgement_required");
    expect(batchCompletionWorkflow({ closedAt: "2026-10-02" })).toEqual({ state: "completed" });
    expect(batchCompletionWorkflow({ closedAt: null }).state).toBe("review_required");
  });

  it("keeps material shortages advisory for planning rather than claiming they block saving a run", () => {
    const planned = [{ short: "2" }, { short: 0 }];
    expect(productionWorkflow("get_packaging_material_plan", { planned })).toEqual(packagingMaterialsWorkflow(planned));
    expect(packagingMaterialsWorkflow(planned)).toMatchObject({ state: "materials_short", attention: ["packaging_material_shortage"] });
    expect(packagingMaterialsWorkflow(planned).recovery).toContain("do not prevent saving");
    expect(packagingMaterialsWorkflow([{ short: 0 }, {}])).toEqual({ state: "materials_planned" });
  });

  it("keeps cancelled runs terminal even when they lack a source", () => {
    const cancelled = { ...run, cancelled_at: "2026-10-02" };
    expect(packagingPhase(cancelled, false)).toBe("cancelled");
    expect(productionWorkflow("get_packaging_run", { run: cancelled })).toEqual({ state: "cancelled" });
    const closed = productionWorkflow("get_packaging_run", { run: { ...run, started_at: "2026-10-01", closed_at: "2026-10-02" } });
    expect(closed?.state).toBe("closed");
    expect(closed?.actions?.some(action => ["update_packaging_run", "close_packaging_run", "complete_batch"].includes(action.command))).toBe(false);
  });

  it("distinguishes choosing a source, starting and reviewing a close without assuming missing guards", () => {
    expect(productionWorkflow("get_packaging_run", { run })?.state).toBe("needs_source");
    expect(productionWorkflow("get_packaging_run", { run: { ...run, occupancy_id: "tank" } })?.state).toBe("planned");
    const started = productionWorkflow("get_packaging_run", { run: { ...run, occupancy_id: "tank", started_at: "2026-10-01" } });
    expect(started?.actions).toContainEqual({ command: "close_packaging_run", label: "Close packaging run", blockedBy: "packaging_close_review_required" });
    expect(started?.actions).toContainEqual({ command: "cancel_packaging_run", label: "Cancel a run started by mistake" });
    expect(started?.actions?.some(action => action.command === "reschedule_packaging_run")).toBe(false);
    expect(productionWorkflow("get_packaging_close_plan", {})?.actions).toEqual([{ command: "get_packaging_run", label: "Review current packaging run" }]);
  });

  it("blocks work on an empty cellar and never selects a tank from a list", () => {
    const decision = productionWorkflow("list_occupancies", []);
    const view = toCellarMapViewProps([], []);
    expect(view.actionsOff).toBe(true);
    expect(decision?.state).toBe("empty");
    expect(decision?.attention).toEqual(["no_matching_occupancy"]);
    expect(productionWorkflow("list_occupancies", [{ occupancy_id: "first" }, { occupancy_id: "second" }])).toEqual(cellarWorkflow(true));
    expect(cellarWorkflow(true).actions).toBeUndefined();
  });

  it("does not confuse an active vessel with an empty vessel or an empty filtered tank list with an empty brewery", () => {
    expect(vesselPhase(true)).toBe("available");
    expect(vesselPhase(true, true)).toBe("occupied");
    expect(vesselPhase(true, false)).toBe("empty");
    expect(vesselPhase(false, false)).toBe("retired");
    expect(productionWorkflow("list_vessels", [{ active: false }])?.state).toBe("no_active_vessels");
    expect(productionWorkflow("list_vessels", [{ active: true }])?.state).toBe("active_vessels");
    expect(productionWorkflow("list_occupancies", [])?.recovery).not.toContain("No tank holds beer");
  });

  it("uses current packaging lifecycle for both list verbs and machine guidance", () => {
    const model = toPackagingRunsViewProps([
      { id: "pick", run_no: 1, planned_on: "2026-10-01", ...run, brand_name: null, vessel_name: null, qty_planned: 1 },
      { id: "start", run_no: 2, planned_on: "2026-10-01", ...run, brand_name: null, vessel_name: "FV1", qty_planned: 1 },
      { id: "close", run_no: 3, planned_on: "2026-10-01", ...run, started_at: "2026-10-01", brand_name: null, vessel_name: "FV1", qty_planned: 1 },
    ], "UTC", undefined, new Date("2026-10-01T00:00:00Z"));
    expect(model.upcoming.map(row => row.verb)).toEqual(["Pick source", "Start", "Close"]);
  });

  it("uses gravity readings past temperature-only checks without treating stable gravity as permission to package", () => {
    const decision = productionWorkflow("list_fermentation_readings", [
      { id: "temp", at: "2026-10-04T00:00:00Z", gravity_plato: null },
      { id: "last", at: "2026-10-03T00:00:00Z", gravity_plato: 4.8 },
      { id: "prior", at: "2026-10-02T00:00:00Z", gravity_plato: 5 },
    ]);
    expect(decision?.state).toBe("gravity_stable");
    expect(decision?.actions?.some(action => ["schedule_packaging_run", "complete_batch"].includes(action.command))).toBe(false);
    expect(productionWorkflow("list_fermentation_readings", [{ id: "one", at: "2026-10-01", gravity_plato: 5 }])?.state).toBe("insufficient_gravity_readings");
  });

  it("keeps ingredient and process corrections on completed and emptied brew sheets, without a new turn", () => {
    const completed = { ...brewDayTurnsHazy, completion: { on: "2026-10-02", writeOffBbl: null, packagedBbl: 10 } };
    const empty = { ...brewDayTurnsHazy, vesselId: "", vesselName: undefined };
    for (const model of [completed, empty]) {
      const html = renderToStaticMarkup(createElement(BrewDayView, { model }));
      expect(html).toContain("Original brew record");
      // correct_brew_record refuses only a knockout volume change on a closed batch or occupancy.
      expect(html).toContain("Correct turn 1");
      expect(html).not.toContain("Add brew turn");
    }
    expect(canRecordBrewDay({ ...brewTurnModel(completed), confirmEmpty: true, actuals: [] })).toBe(false);
    expect(canRecordBrewDay({ ...brewCorrectionModel(completed, completed.records![0]), correctionReason: "Fix", confirmEmpty: true, actuals: [] })).toBe(true);
    const active = renderToStaticMarkup(createElement(BrewDayView, { model: brewDayTurnsHazy }));
    expect(active).toContain("Correct turn 1");
    expect(active).toContain("Add brew turn");
  });

  it("does not infer current batch or run eligibility from frozen records", () => {
    expect(productionWorkflow("get_brew_record", { records: [{ id: "turn" }] })?.actions).toEqual([{ command: "get_brew_day", label: "Review current batch" }]);
    expect(productionWorkflow("get_packaging_material_record", { records: [{ id: "revision" }] })?.actions).toEqual([{ command: "get_packaging_run", label: "Review current packaging run" }]);
    expect(productionWorkflow("list_batches", [])?.state).toBe("no_matching_batches");
    expect(productionWorkflow("unrelated_query", {})).toBeUndefined();
  });
});
