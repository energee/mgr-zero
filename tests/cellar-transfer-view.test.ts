import { describe, expect, it } from "vitest";
import { destinationChange, NEW_BATCH, plannedBatchChoices, splitRecipe, transferDestinations, transferPreview, transferReason, transferSubmission } from "../lib/mgr/cellar-transfer-view";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CellarTransferView } from "../components/mgr/views/cellar-transfer";
import { cellarTransferPils, cellarTransferPlannedBatch } from "./fixtures/production";
import { helpTexts } from "./help-texts";

describe("cellar transfer preview", () => {
  it("shares the blend, remainder and explicit partial-loss controls without replacing the footer", () => {
    const html = renderToStaticMarkup(createElement(CellarTransferView, { model: cellarTransferPils, footer: null, messages: "Transfer failed", submitting: true }));
    expect(html).toContain("Blend preview: BT1 7 + 3 = 10 / 10 bbl");
    expect(html).toContain("B-0412");
    expect(html).toContain("9.8 bbl");
    expect(html).toContain("Loss (bbl) · optional");
    expect(html).toContain("This cannot be undone.");
    expect(html).not.toContain("Increase Loss");
    expect(html).not.toContain("Decrease Loss");
    expect(html).toContain("Transfer failed");
    expect(html).toContain("disabled");
    expect(html).not.toContain("Record transfer");
  });
  it("requires an explicit choice for the current remainder, including splits and partial losses", () => {
    const transfer = { ...cellarTransferPlannedBatch, keepBbl: null };
    for (const toBatchId of ["", "b-0420", NEW_BATCH]) {
      const model = { ...transfer, toBatchId, newBrandId: "fruited" };
      expect(transferReason(model)).toContain("remainder");
      expect(transferReason({ ...model, keepBbl: 9.8 })).toBeNull();
      expect(transferSubmission({ ...model, keepBbl: 9.8 }).input.lossBbl).toBeUndefined();
      expect(transferReason({ ...model, loss: "9.8" })).toBeNull();
      expect(transferSubmission({ ...model, loss: "9.8" }).input.lossBbl).toBe(9.8);
      expect(transferReason({ ...model, loss: "2", keepBbl: 9.8 })).toContain("remainder");
      expect(transferReason({ ...model, loss: "2", keepBbl: 7.8 })).toBeNull();
    }
  });
  it("does not prompt for an empty source, and explains how to handle a backdated loss", () => {
    const model = { ...cellarTransferPils, keepBbl: null, volume: "3", on: "2026-09-02" };
    const empty = { ...model, occupancies: [{ ...model.occupancies[0], bbl: 3 }] };
    expect(transferReason(empty)).toBeNull();
    const render = (value: typeof model) => renderToStaticMarkup(createElement(CellarTransferView, { model: value }));
    expect(render(empty)).not.toContain("What happens to the remainder");
    expect(render(model)).toContain("Record what is left as loss");
    expect(transferReason({ ...model, keepBbl: 9.8 })).toBeNull();
    expect(transferReason({ ...model, loss: "9.8" })).toContain("no loss");
  });
  it("never treats an untransferred remainder as loss", () => {
    expect(transferPreview(12.8, "3", "")).toEqual({ moving: 3, loss: 0, remainder: 9.8, valid: true });
    expect(transferPreview(12.8, "3", "2")).toEqual({ moving: 3, loss: 2, remainder: 7.8, valid: true });
    expect(transferPreview(12.8, "3", "9.8").remainder).toBe(0);
  });
  it.each([
    ["9.4994", 9.499, 0.501],
    ["9.4995", 9.5, 0.5],
    ["9.4996", 9.5, 0.5],
    ["4.0005", 4.001, 5.999],
  ])("records the remainder of rounded movement %s as exactly conserving loss", (volume, moving, loss) => {
    const held = transferPreview(10, volume, "").remainder;
    expect(held).toBe(loss);
    expect(transferPreview(10, volume, String(held))).toEqual({ moving, loss, remainder: 0, valid: true });
    for (const toBatchId of ["", "b-0420", NEW_BATCH]) {
      const model = {
        ...cellarTransferPlannedBatch, volume, loss: String(held), toBatchId, newBrandId: "fruited",
        occupancies: cellarTransferPlannedBatch.occupancies.map(o => o.occupancy_id === cellarTransferPlannedBatch.fromId ? { ...o, bbl: 10 } : o),
      };
      expect(transferReason(model)).toBeNull();
      expect(transferSubmission(model).input).toMatchObject({ volumeBbl: Number(volume), lossBbl: loss });
    }
  });
  it("refuses explicit rounded overdraw and still enforces raw source and destination limits", () => {
    const model = {
      ...cellarTransferPlannedBatch, volume: "9.4995", loss: "0.5005",
      occupancies: cellarTransferPlannedBatch.occupancies.map(o => o.occupancy_id === cellarTransferPlannedBatch.fromId ? { ...o, bbl: 10 } : o),
    };
    expect(transferPreview(10, model.volume, model.loss)).toMatchObject({ remainder: -0.001, valid: false });
    expect(transferReason(model)).toContain("at most 10 bbl moving and loss combined");
    // Rounded movement plus loss fits, but the raw total exceeds the half-tick allowance.
    expect(transferPreview(10, "9.49949", "0.50102").valid).toBe(false);
    expect(transferReason({ ...model, volume: "9.49949", loss: "0.50102" })).toContain("at most 10 bbl moving and loss combined");
    expect(transferReason({ ...cellarTransferPils, volume: "3.0004" })).toContain("at most 3 bbl into BT1");
  });
  it("keeps explicit unrounded movement and loss in the submitted request", () => {
    const model = { ...cellarTransferPlannedBatch, volume: "9.4994", loss: "0.5006" };
    expect(transferSubmission(model).input).toMatchObject({ volumeBbl: 9.4994, lossBbl: 0.5006 });
  });
  it("previews the stored movement and exact remainder for a fourth-decimal entry", () => {
    const model = {
      ...cellarTransferPlannedBatch, volume: "9.4995",
      occupancies: cellarTransferPlannedBatch.occupancies.map(o => o.occupancy_id === cellarTransferPlannedBatch.fromId ? { ...o, bbl: 10 } : o),
    };
    const html = renderToStaticMarkup(createElement(CellarTransferView, { model, footer: null }));
    expect(html).toContain("BT2 0 + 9.5 = 9.5 / 10 bbl");
    expect(html).toContain("0.5 bbl");
    expect(html).not.toContain("0.5005 bbl");
  });
  it("rejects missing, nonfinite, negative and overdrawn quantities", () => {
    for (const [available, moving, loss] of [[undefined, "3", ""], [12, "", ""], [12, "Infinity", ""], [12, "3", "-1"], [12, "3", "-0.0001"], [12, "3", "10"], [12, "-3", ""]] as const) {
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
    expect(transferReason({ ...cellarTransferPils, toId: "bt2", volume: "10", keepBbl: 2.8 })).toBeNull();
  });
  it("says no other vessel exists, with Add a vessel for an admin and Ask Admin otherwise (#1481)", () => {
    const only = { ...cellarTransferPils, toId: "", vessels: [{ id: "fv1", name: "FV1", capacity_bbl: 15 }] };
    expect(transferDestinations(only)).toEqual([]);
    expect(transferReason(only)).toContain("another vessel to transfer into");
    expect(transferReason(only)).not.toContain("a different destination vessel");
    const render = (addVesselHref?: string | null) => renderToStaticMarkup(createElement(CellarTransferView, { model: { ...only, addVesselHref }, footer: null }));
    expect(render("/cellar/vessels/new")).toMatch(/No other vessel\. <a[^>]*href="\/cellar\/vessels\/new"[^>]*>Add a vessel<\/a>/);
    const brewer = render(null);
    expect(brewer).toContain("No other vessel. Ask Admin to add one.");
    expect(brewer).not.toContain("Add a vessel");
    expect(renderToStaticMarkup(createElement(CellarTransferView, { model: cellarTransferPils, footer: null }))).not.toContain("No other vessel");
  });
  it("starts a planned batch only in an empty destination", () => {
    // BT2 is empty; BT1 holds B-0412.
    expect(transferReason(cellarTransferPlannedBatch)).toBeNull();
    expect(transferReason({ ...cellarTransferPlannedBatch, toId: "bt1" })).toBe("Still needed: an empty destination vessel to start another batch.");
    expect(transferReason({ ...cellarTransferPlannedBatch, toId: "bt1", toBatchId: "" })).toBeNull();
  });
  it("names a planned batch like an occupancy, brand then batch number", () => {
    expect(plannedBatchChoices([{ id: "a", batch_no: 420, brand_name: "Dry-Hopped Pils" }, { id: "b", batch_no: 421, brand_name: null }]))
      .toEqual([{ id: "a", label: "Dry-Hopped Pils · B-0420" }, { id: "b", label: "No brand yet · B-0421" }]);
  });
  it("offers Split into another batch only for an empty destination with a planned batch or a brand to start", () => {
    const render = (model: typeof cellarTransferPlannedBatch) => renderToStaticMarkup(createElement(CellarTransferView, { model, footer: null }));
    const offered = render(cellarTransferPlannedBatch);
    expect(offered).toContain("Split into another batch");
    // The preview names the batch the transfer starts when one is chosen.
    expect(offered).toContain("starts Dry-Hopped Pils · B-0420");
    expect(render({ ...cellarTransferPlannedBatch, toBatchId: "" })).not.toContain("occupancy");
    expect(offered).toContain("Dry-Hopped Pils · B-0420");
    expect(helpTexts(createElement(CellarTransferView, { model: cellarTransferPlannedBatch, footer: null }))["Split into another batch"]).toBe("The beer moved becomes that batch.");
    expect(render({ ...cellarTransferPlannedBatch, toId: "bt1" })).not.toContain("Split into another batch");
    expect(render({ ...cellarTransferPlannedBatch, toId: "" })).not.toContain("Split into another batch");
    expect(render({ ...cellarTransferPlannedBatch, toBatchId: "", plannedBatches: [] })).toContain("Split into another batch");
    expect(render({ ...cellarTransferPlannedBatch, toBatchId: "", plannedBatches: [], brands: [] })).not.toContain("Split into another batch");
  });
  // #1970: the split plans its own batch, so no New batch step comes first.
  it("splits into a new batch of a chosen brand in one command", () => {
    const fresh = { ...cellarTransferPlannedBatch, toBatchId: NEW_BATCH };
    const render = (model: typeof fresh) => renderToStaticMarkup(createElement(CellarTransferView, { model, footer: null }));
    expect(render(fresh)).toContain("A new batch");
    expect(render(fresh)).toContain("New batch&#x27;s brand");
    expect(render(cellarTransferPlannedBatch)).not.toContain("New batch&#x27;s brand");
    expect(transferReason(fresh)).toBe("Still needed: a brand for the new batch.");
    const chosen = { ...fresh, newBrandId: "fruited" };
    expect(transferReason(chosen)).toBeNull();
    expect(render(chosen)).toContain("starts a new Fruited Sour batch");
    expect(transferSubmission(chosen)).toEqual({ command: "split_batch",
      input: { fromOccupancyId: "fv1-occupancy", toVesselId: "bt2", volumeBbl: 3, lossBbl: undefined, intendedBrandId: "fruited", transferredOn: undefined } });
    expect(transferSubmission(cellarTransferPlannedBatch)).toEqual({ command: "record_cellar_transfer",
      input: { fromOccupancyId: "fv1-occupancy", toVesselId: "bt2", volumeBbl: 3, lossBbl: undefined, toBatchId: "b-0420", transferredOn: undefined } });
  });
  // #1970: a transfer entered late lands on the day the beer moved.
  it("sends Transferred on only for an earlier day, and refuses a missing or future one", () => {
    const html = renderToStaticMarkup(createElement(CellarTransferView, { model: cellarTransferPils, footer: null }));
    expect(html).toContain("Transferred on");
    expect(html).toContain(`value="${cellarTransferPils.today}"`);
    expect(transferSubmission({ ...cellarTransferPils, on: "2026-09-02" }).input.transferredOn).toBe("2026-09-02");
    expect(transferSubmission(cellarTransferPils).input.transferredOn).toBeUndefined();
    expect(transferReason({ ...cellarTransferPils, on: "2026-09-09" })).toBe("Still needed: a transfer date no later than today.");
    expect(transferReason({ ...cellarTransferPils, on: "" })).toBe("Still needed: a transfer date no later than today.");
    expect(transferReason({ ...cellarTransferPils, on: "2026-09-02", loss: "0.5" })).toBe("Still needed: no loss on a transfer dated before today.");
    expect(transferReason({ ...cellarTransferPils, loss: "0.5", keepBbl: 9.3 })).toBeNull();
  });
  it("clears the chosen batch when the destination changes to a tank that holds beer", () => {
    expect(destinationChange(cellarTransferPlannedBatch, "bt1")).toEqual({ toId: "bt1", toBatchId: "" });
    expect(destinationChange({ ...cellarTransferPlannedBatch, toId: "bt1" }, "bt2")).toEqual({ toId: "bt2" });
  });
});

// The recipe split_batch gives the new batch when none is passed (20261215052200_recipe_base.sql).
describe("splitRecipe", () => {
  const sour = { id: "sour", brand_id: "sour-brand", title: "Sour Base", latest_version_id: "sour-v1", base_recipe_id: null };
  const compass = { id: "compass", brand_id: "compass-brand", title: "Compass Jellyfish", latest_version_id: "compass-v2", base_recipe_id: "sour" };
  it("names the one recipe that brews the brand, and the base it starts from", () => {
    expect(splitRecipe("compass-brand", [sour, compass])).toMatchObject({ latest_version_id: "compass-v2", title: "Compass Jellyfish", baseTitle: "Sour Base" });
    expect(splitRecipe("sour-brand", [sour, compass])).toMatchObject({ latest_version_id: "sour-v1", baseTitle: null });
  });
  it("names none for no brand, no recipe of the brand, several, or one with no version", () => {
    expect(splitRecipe("", [sour, compass])).toBeNull();
    expect(splitRecipe("other-brand", [sour, compass])).toBeNull();
    expect(splitRecipe("compass-brand", [sour, compass, { ...compass, id: "compass-2", latest_version_id: null }])).toBeNull();
    expect(splitRecipe("compass-brand", [sour, { ...compass, latest_version_id: null }])).toBeNull();
  });
  it("says on the sheet which recipe the new batch takes, or that it takes none", () => {
    const model = { ...cellarTransferPlannedBatch, toBatchId: NEW_BATCH, brands: [{ id: "compass-brand", name: "Compass Jellyfish" }], recipes: [sour, compass] };
    const html = (newBrandId: string) => renderToStaticMarkup(createElement(CellarTransferView, { model: { ...model, newBrandId }, footer: null }));
    expect(html("compass-brand")).toContain("Recipe: Compass Jellyfish, starts from Sour Base.");
    expect(html("other-brand")).toContain("No recipe: the new batch starts without one. Set it on the batch&#x27;s page.");
    expect(html("")).not.toContain("Recipe:");
  });
});
