import { describe, expect, it } from "vitest";
import { keepsMaterialEdits, latePackagingConfirmationReason, latePackagingDraft } from "../lib/mgr/late-packaging-form";
import type { LatePackagingSource } from "../lib/mgr/late-packaging";
import type { ScheduleRunData } from "../lib/mgr/schedule-packaging-run-view";

const source: LatePackagingSource = {
  occupancyId: "stay", batchId: "batch", batchNo: 1, brandId: "brand", brandName: "Pils",
  vesselName: "FV1", startedOn: "2026-12-01", endedOn: "2026-12-10", kind: "pending",
  availableBbl: 2, lossId: null, lossBbl: 0, runId: null, runNo: null,
};
const skus: ScheduleRunData["skus"] = [
  { id: "keg", name: "Half barrel", brand_id: "brand", formats: { package_type: "keg" }, format_volume: { bbl_per_unit: 0.5 } },
  { id: "case", name: "Case", brand_id: "brand", formats: { package_type: "case" }, format_volume: { bbl_per_unit: 0.1 } },
];
const draft = { brandId: "brand", packagedOn: source.endedOn, qty: { keg: "4", case: "" } };

describe("late packaging confirmation", () => {
  it("requires a human reason and explicit review even without a posted loss", () => {
    expect(latePackagingConfirmationReason(source, "", true, false)).toContain("reason");
    expect(latePackagingConfirmationReason(source, "Late package count", false, false)).toContain("preview");
  });

  it("requires confirming a posted loss but not an unposted completion residual", () => {
    expect(latePackagingConfirmationReason({ lossId: "loss" }, "Found packages", true, false)).toContain("loss");
    expect(latePackagingConfirmationReason({ lossId: "loss" }, "Found packages", true, true)).toBeNull();
    expect(latePackagingConfirmationReason({ lossId: null }, "Found packages", true, false)).toBeNull();
  });
});

describe("late packaging draft", () => {
  it("uses the batch's own brand even when the form opened before it was set", () => {
    const unset = { ...draft, brandId: "" };
    expect(latePackagingDraft({ ...source, brandId: null }, unset, skus).reason).toContain("a brand");
    expect(latePackagingDraft(source, unset, skus)).toMatchObject({ reason: null, input: { brandId: "brand", outputs: [{ skuId: "keg", qtyActual: 4 }] } });
  });

  it("keeps material edits across a date change but not a brand, count or material plan change", () => {
    const { input } = latePackagingDraft(source, draft, skus);
    const previous = { input, plan: { revision: "r1" } };
    expect(keepsMaterialEdits(previous, { ...input, packagedOn: "2026-12-05" }, "r1")).toBe(true);
    expect(keepsMaterialEdits(null, input, "r1")).toBe(false);
    expect(keepsMaterialEdits(previous, input, "r2")).toBe(false);
    expect(keepsMaterialEdits(previous, { ...input, brandId: "other" }, "r1")).toBe(false);
    expect(keepsMaterialEdits(previous, { ...input, outputs: [{ skuId: "keg", qtyActual: 8 }] }, "r1")).toBe(false);
  });

  it("omits unused package formats but retains an exact full-source output", () => {
    const result = latePackagingDraft(source, draft, skus);
    expect(result.reason).toBeNull();
    expect(result.addedBbl).toBe(2);
    expect(result.input.outputs).toEqual([{ skuId: "keg", qtyActual: 4 }]);
  });

  it("allows a pending measurement review but never overdraws a recorded loss", () => {
    expect(latePackagingDraft(source, { ...draft, qty: { keg: "5" } }, skus).reason).toBeNull();
    expect(latePackagingDraft({ ...source, kind: "completion", lossId: "loss", lossBbl: 2 }, { ...draft, qty: { keg: "5" } }, skus).reason).toContain("available");
  });

  it.each(["1.5", "1e2", "-1", "10000000000"])("does not hide an invalid keg quantity %s behind other valid outputs", value => {
    expect(latePackagingDraft(source, { ...draft, qty: { keg: value, case: "1" } }, skus).reason).not.toBeNull();
  });

  it("refuses sub-cent package counts rather than silently rounding stock", () => {
    expect(latePackagingDraft(source, { ...draft, qty: { case: "1.001" } }, skus).reason).toContain("two decimal");
  });

  it("refuses positive outputs whose volume cannot be calculated", () => {
    expect(latePackagingDraft(source, draft, [{ ...skus[0], format_volume: null }]).reason).toContain("volume");
  });

  it("requires pending packaging on the empty day and keeps corrections within the original stay", () => {
    expect(latePackagingDraft(source, { ...draft, packagedOn: "2026-12-09" }, skus).reason).toContain("emptied");
    const correction = { ...source, kind: "transfer" as const, lossId: "loss", lossBbl: 2 };
    expect(latePackagingDraft(correction, { ...draft, packagedOn: "2026-11-30" }, skus).reason).toContain("original stay");
    expect(latePackagingDraft(correction, { ...draft, packagedOn: "2026-12-11" }, skus).reason).toContain("original stay");
    expect(latePackagingDraft(correction, { ...draft, packagedOn: correction.startedOn }, skus).reason).toBeNull();
  });
});
