import { describe, expect, it } from "vitest";
import { destinationChange, plannedBatchChoices, transferDestinations, transferPreview, transferReason } from "../lib/mgr/cellar-transfer-view";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CellarTransferView } from "../components/mgr/views/cellar-transfer";
import { cellarTransferPils, cellarTransferPlannedBatch } from "../lib/mgr/fixtures/production";

describe("cellar transfer preview", () => {
  it("shares the blend, remainder and explicit partial-loss controls without replacing the footer", () => {
    const html = renderToStaticMarkup(createElement(CellarTransferView, { model: cellarTransferPils, footer: null, messages: "Transfer failed", submitting: true }));
    expect(html).toContain("Blend preview: BT1 7 + 3 = 10 / 10 bbl");
    expect(html).toContain("B-0412");
    expect(html).toContain("9.8 bbl");
    expect(html).toContain("Loss (bbl) · optional");
    expect(html).toContain("Transfer failed");
    expect(html).toContain("disabled");
    expect(html).not.toContain("Record transfer");
  });
  it("never treats an untransferred remainder as loss", () => {
    expect(transferPreview(12.8, "3", "")).toEqual({ moving: 3, loss: 0, remainder: 9.8, valid: true });
    expect(transferPreview(12.8, "3", "2")).toEqual({ moving: 3, loss: 2, remainder: 7.8, valid: true });
    expect(transferPreview(12.8, "3", "9.8").remainder).toBe(0);
  });
  it("rejects missing, nonfinite, negative and overdrawn quantities", () => {
    for (const [available, moving, loss] of [[undefined, "3", ""], [12, "", ""], [12, "Infinity", ""], [12, "3", "-1"], [12, "3", "10"], [12, "-3", ""]] as const) {
      expect(transferPreview(available, moving, loss).valid).toBe(false);
    }
  });
  it("excludes the source vessel and invalidates a stale same-vessel destination", () => {
    const source = cellarTransferPils.occupancies.find(o => o.occupancy_id === cellarTransferPils.fromId)!;
    expect(transferDestinations(cellarTransferPils).some(v => v.id === source.vessel_id)).toBe(false);
    expect(transferReason({ ...cellarTransferPils, toId: source.vessel_id })).toContain("destination");
    expect(transferReason(cellarTransferPils)).toBeNull();
  });
  it("names every blocked quantity, including exponent notation and over-source loss", () => {
    for (const volume of ["0", "-1", "", "1e1"]) {
      expect(transferReason({ ...cellarTransferPils, volume })).toContain("barrels moving above zero");
      expect(transferPreview(12.8, volume, "").valid).toBe(false);
    }
    expect(transferReason({ ...cellarTransferPils, volume: "13" })).toContain("at most 12.8 bbl");
    expect(transferReason({ ...cellarTransferPils, volume: "3", loss: "10" })).toContain("at most 12.8 bbl");
    expect(transferReason({ ...cellarTransferPils, loss: "-1" })).toContain("loss of zero or more");
    expect(transferReason({ ...cellarTransferPils, occupancies: [] })).toContain("source tank");
  });
  it("says the barrels exceed the tank instead of showing a negative remainder", () => {
    const source = cellarTransferPils.occupancies.find(o => o.occupancy_id === cellarTransferPils.fromId)!;
    const html = renderToStaticMarkup(createElement(CellarTransferView, { model: { ...cellarTransferPils, volume: "13" }, footer: null }));
    expect(html).toContain(`More than ${source.vessel_name} holds (12.8 bbl)`);
    expect(html).not.toContain("-0.2 bbl");
    expect(renderToStaticMarkup(createElement(CellarTransferView, { model: { ...cellarTransferPils, volume: "3", loss: "10" }, footer: null }))).toContain(`More than ${source.vessel_name} holds (12.8 bbl)`);
  });
  it("#1479 holds the volume to the room left in the destination", () => {
    // BT1 holds 7 of 10 bbl; BT2 is empty at 10 bbl.
    expect(transferReason({ ...cellarTransferPils, volume: "3.5" })).toBe("Still needed: at most 3 bbl into BT1.");
    expect(transferReason({ ...cellarTransferPils, volume: "3" })).toBeNull();
    expect(transferReason({ ...cellarTransferPils, toId: "bt2", volume: "10.5" })).toBe("Still needed: at most 10 bbl into BT2.");
    expect(transferReason({ ...cellarTransferPils, toId: "bt2", volume: "10" })).toBeNull();
  });
  it("says no other vessel exists, with Add a vessel for an admin and Ask Admin otherwise (#1481)", () => {
    const only = { ...cellarTransferPils, toId: "", vessels: [{ id: "fv1", name: "FV1", capacity_bbl: 15 }] };
    expect(transferDestinations(only)).toEqual([]);
    expect(transferReason(only)).toContain("another vessel to transfer into");
    expect(transferReason(only)).not.toContain("a different destination vessel");
    const render = (addVesselHref?: string | null) => renderToStaticMarkup(createElement(CellarTransferView, { model: { ...only, addVesselHref }, footer: null }));
    expect(render("/cellar/vessels/new")).toMatch(/No other vessel\. <a[^>]*href="\/cellar\/vessels\/new"[^>]*>Add a vessel<\/a>/);
    expect(render()).toMatch(/<a(?=[^>]*href="#")(?=[^>]*data-to="New vessel")[^>]*>Add a vessel<\/a>/);
    const brewer = render(null);
    expect(brewer).toContain("No other vessel. Ask Admin to add one.");
    expect(brewer).not.toContain("Add a vessel");
    expect(renderToStaticMarkup(createElement(CellarTransferView, { model: cellarTransferPils, footer: null }))).not.toContain("No other vessel");
  });
  it("starts a planned batch only in an empty destination", () => {
    // BT2 is empty; BT1 holds B-0412.
    expect(transferReason(cellarTransferPlannedBatch)).toBeNull();
    expect(transferReason({ ...cellarTransferPlannedBatch, toId: "bt1" })).toBe("Still needed: an empty destination vessel to start a planned batch.");
    expect(transferReason({ ...cellarTransferPlannedBatch, toId: "bt1", toBatchId: "" })).toBeNull();
  });
  it("names a planned batch like an occupancy, brand then batch number", () => {
    expect(plannedBatchChoices([{ id: "a", batch_no: 420, brand_name: "Dry-Hopped Pils" }, { id: "b", batch_no: 421, brand_name: null }]))
      .toEqual([{ id: "a", label: "Dry-Hopped Pils · B-0420" }, { id: "b", label: "No brand yet · B-0421" }]);
  });
  it("offers Start a planned batch only for an empty destination with a planned batch to start", () => {
    const render = (model: typeof cellarTransferPlannedBatch) => renderToStaticMarkup(createElement(CellarTransferView, { model, footer: null }));
    const offered = render(cellarTransferPlannedBatch);
    expect(offered).toContain("Start a planned batch");
    // The preview names the batch the transfer starts; with none chosen the tank just opens a new occupancy.
    expect(offered).toContain("starts Dry-Hopped Pils · B-0420");
    expect(render({ ...cellarTransferPlannedBatch, toBatchId: "" })).toContain("opens a new occupancy");
    expect(offered).toContain("Dry-Hopped Pils · B-0420");
    expect(offered).toContain("The beer moved becomes that batch.");
    expect(render({ ...cellarTransferPlannedBatch, toId: "bt1" })).not.toContain("Start a planned batch");
    expect(render({ ...cellarTransferPlannedBatch, toId: "" })).not.toContain("Start a planned batch");
    expect(render({ ...cellarTransferPlannedBatch, toBatchId: "", plannedBatches: [] })).not.toContain("Start a planned batch");
  });
  it("clears the chosen batch when the destination changes to a tank that holds beer", () => {
    expect(destinationChange(cellarTransferPlannedBatch, "bt1")).toEqual({ toId: "bt1", toBatchId: "" });
    expect(destinationChange({ ...cellarTransferPlannedBatch, toId: "bt1" }, "bt2")).toEqual({ toId: "bt2" });
  });
});
