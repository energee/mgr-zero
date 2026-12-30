import { formatLatestReading, formatVesselReading } from "@/lib/mgr/vessel-detail-view";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BatchesView } from "@/components/mgr/views/batches";
import { batchesFromQuery, fermentationState, toBatchesViewProps } from "@/lib/mgr/batches-view";

it("keeps split occupancies and absent readings explicit with exact recording links", () => {
  const batch = { id: "batch", batch_no: 1, planned_on: "2026-09-27", planned_bbl: 10, brewed_on: "2026-09-27", closed_at: null, cancelled_at: null, brand_name: "Pils", recipe_name: null, vessel_name: "FV1, FV2", active_occupancies: [
    { id: "first", vessel_name: "FV1", latest_reading: { id: "reading", at: "2026-09-27T12:00:00Z", temp_f: 68, gravity_plato: 5, ph: null, note: null } },
    { id: "second", vessel_name: "FV2", latest_reading: null },
  ] };
  const model = batchesFromQuery([batch], { batch: id => `/batches/${id}`, reading: id => `/cellar/${id}/reading` });
  expect(model.active?.[0]).toMatchObject({ batchNo: "B-0001", brand: "Pils", recipe: null, href: "/batches/batch", readings: [
    { key: "first", vessel: "FV1", reading: expect.stringContaining("5.0 °P"), href: "/cellar/first/reading" },
    { key: "second", vessel: "FV2", reading: "No readings yet", href: "/cellar/second/reading" },
  ] });
  expect(batchesFromQuery([batch]).active?.[0].readings?.[0].href).toBeUndefined();
  // No open occupancy is an empty list, not a reading and not a string glued to another fact.
  expect(batchesFromQuery([{ ...batch, active_occupancies: [] }]).active?.[0].readings).toEqual([]);
});

it("preserves an absent temperature instead of printing a synthetic value", () => {
  expect(formatVesselReading({ id: "r", at: "2026-09-27", temp_f: null, gravity_plato: 5, ph: null, note: null }, "plato")).toBe("5.0 °P");
});

it("leaves the note out of a list's latest reading and keeps it on Vessel detail", () => {
  const reading = { id: "r", at: "2026-09-27T12:00:00Z", temp_f: 69, gravity_plato: 5, ph: 4.14, note: "Lolev fermentation" };
  const latest = formatLatestReading(reading, "plato", new Date("2026-09-29T12:00:00Z"));
  // A list line says how long ago, like a Cellar tile, not a full date and time.
  expect(latest).toBe("5.0 °P · 69 °F · pH 4.14 · 2d ago");
  expect(latest).not.toContain("Lolev fermentation");
  expect(formatVesselReading(reading, "plato")).toBe("5.0 °P · 69 °F · pH 4.14 · Lolev fermentation");
});

it("gives a tank its current ABV and attenuation from the batch's first gravity and the tank's newest gravity", () => {
  const latest = { id: "latest", at: "2026-09-29T12:00:00Z", temp_f: 68, gravity_plato: 5 as number | null, ph: null, note: null };
  const noGravity = { id: "batch", batch_no: 1, planned_on: "2026-09-27", planned_bbl: 10, brewed_on: "2026-09-27", closed_at: null, cancelled_at: null, brand_name: "Pils", recipe_name: null, vessel_name: "FV1",
    active_occupancies: [{ id: "first", vessel_name: "FV1", latest_reading: latest, current_gravity: { id: "latest", gravity_plato: 5 } as { id: string; gravity_plato: number } | null }] };
  const batch = { ...noGravity, og_reading: { id: "og", gravity_plato: 20 } };
  const tank = (row: typeof batch | typeof noGravity) => batchesFromQuery([row]).active![0].readings![0];
  expect(tank(batch)).toMatchObject({ abv: "8.9%", attenuation: "76%" });
  // One gravity reading is the OG alone: nothing has fermented yet, so there is no figure.
  expect(tank({ ...batch, og_reading: { id: "latest", gravity_plato: 5 } })).not.toHaveProperty("abv");
  // A tank with no gravity reading, and a batch with no gravity reading, give none either.
  expect(tank({ ...batch, active_occupancies: [{ id: "first", vessel_name: "FV1", latest_reading: { ...latest, gravity_plato: null }, current_gravity: null }] })).not.toHaveProperty("attenuation");
  expect(tank(noGravity)).not.toHaveProperty("abv");
});

it("gives a completed batch its final ABV and attenuation from its first and last gravity readings", () => {
  const batch = { id: "batch", batch_no: 1, planned_on: "2026-09-27", planned_bbl: 10, brewed_on: "2026-09-27", closed_at: "2026-10-10T00:00:00Z", cancelled_at: null, brand_name: "Pils", recipe_name: null, vessel_name: null,
    og_reading: { id: "og", gravity_plato: 20 }, fg_reading: { id: "fg", gravity_plato: 5 }, active_occupancies: [] };
  const done = (row: typeof batch) => batchesFromQuery([row]).completed![0];
  expect(done(batch)).toMatchObject({ abv: "8.9%", attenuation: "76%" });
  // One gravity reading is both first and last: the figures stay blank, and the columns still draw.
  expect(done({ ...batch, fg_reading: batch.og_reading })).toMatchObject({ abv: "", attenuation: "" });
});

it("leaves ABV and Attenuation out of a phone card with no figure, and draws them where there is one", () => {
  const batch = { id: "batch", batch_no: 1, planned_on: "2026-09-27", planned_bbl: 10, knockout_bbl: 9.75 as number | null, brewed_on: "2026-09-27", closed_at: null, cancelled_at: null, brand_name: "Pils", recipe_name: null, vessel_name: "FV1",
    og_reading: { id: "og", gravity_plato: 20 }, active_occupancies: [{ id: "first", vessel_name: "FV1", latest_reading: null, current_gravity: null as { id: string; gravity_plato: number } | null }] };
  const card = (row: typeof batch) => [...renderToStaticMarkup(createElement(BatchesView, { model: toBatchesViewProps(batchesFromQuery([row])) })).matchAll(/<dt[^>]*>([^<]*)</g)].map(match => match[1]);
  expect(card(batch)).toEqual(["Brand", "Recipe", "Brewed on", "Knockout barrels", "Vessel and latest reading"]);
  expect(card({ ...batch, knockout_bbl: null })).not.toContain("Knockout barrels");
  expect(card({ ...batch, active_occupancies: [{ ...batch.active_occupancies[0], current_gravity: { id: "latest", gravity_plato: 5 } }] })).toEqual(expect.arrayContaining(["ABV", "Attenuation"]));
});

const gravity = (at: string, gravity_plato: number) => ({ id: at, at, gravity_plato });

it("calls a tank Finished once its last two gravities hold within 0.2 °P at least a day apart", () => {
  expect(fermentationState([])).toBeUndefined();
  expect(fermentationState([gravity("2026-09-27T12:00:00Z", 5)])).toBeUndefined();
  expect(fermentationState([gravity("2026-09-28T12:00:00Z", 4.8), gravity("2026-09-27T12:00:00Z", 5)])).toBe("Finished");
  // Under a day apart proves nothing yet; a falling gravity is still fermenting.
  expect(fermentationState([gravity("2026-09-28T11:00:00Z", 5), gravity("2026-09-27T12:00:00Z", 5)])).toBe("Fermenting");
  expect(fermentationState([gravity("2026-09-29T12:00:00Z", 4.5), gravity("2026-09-27T12:00:00Z", 5)])).toBe("Fermenting");
});

it("figures ABV from the newest gravity reading, so a later temperature check does not blank it", () => {
  const batch = { id: "batch", batch_no: 1, planned_on: "2026-09-20", planned_bbl: 10, brewed_on: "2026-09-20", closed_at: null, cancelled_at: null, brand_name: "Pils", recipe_name: null, vessel_name: "FV1",
    og_reading: { id: "og", gravity_plato: 15 }, active_occupancies: [{ id: "first", vessel_name: "FV1",
      latest_reading: { id: "temp", at: "2026-09-29T12:00:00Z", temp_f: 34, gravity_plato: null, ph: null, note: null },
      current_gravity: gravity("2026-09-28T12:00:00Z", 3), recent_gravity: [gravity("2026-09-28T12:00:00Z", 3), gravity("2026-09-27T12:00:00Z", 3.1)] }] };
  expect(batchesFromQuery([batch]).active?.[0].readings?.[0]).toMatchObject({ abv: expect.stringMatching(/^\d+\.\d%$/), attenuation: expect.stringMatching(/%$/), state: "Finished" });
});
