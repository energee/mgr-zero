// tests/reading-correction.test.ts — what Correct sends for a reading
// (readingCorrection), and how a log draws a voided one (ReadingHistory, Vessel detail).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type * as CommandForm from "@/lib/commands/use-command-form";

const { useCommandForm } = vi.hoisted(() => ({ useCommandForm: vi.fn((command: string, options: { target?: string }) => ({ command, options, open: false, setOpen() {}, submitting: false, error: null, submit() {} })) }));
vi.mock("@/lib/commands/use-command-form", async original => ({ ...await original<typeof CommandForm>(), useCommandForm }));
import { VoidReadingForm } from "@/app/(app)/cellar/void-reading-form";
import { ReadingHistory } from "@/components/mgr/views/reading-history";
import { VesselDetailView } from "@/components/mgr/views/vessel-detail";
import { correctionValues, readingCorrection } from "@/lib/mgr/fermentation-reading-view";
import { productionWorkflow } from "@/lib/mgr/production-workflow";
import { vesselFv3 } from "./fixtures/production";

const reading = { id: "r", at: "2026-10-12T12:00:00Z", temp_f: 68, gravity_plato: 11.87, ph: null, note: "final" };

it("starts at the saved values and waits for a change", () => {
  expect(correctionValues(reading, "plato")).toEqual({ tempF: "68", gravity: "11.87", ph: "", note: "final" });
  expect(readingCorrection(correctionValues(reading, "sg"), reading, "sg").reason).toMatch(/a changed value/);
});

it("sends the untouched gravity exactly, not as its rounded SG text reads back", () => {
  const values = { ...correctionValues(reading, "sg"), tempF: "66" };
  expect(readingCorrection(values, reading, "sg")).toMatchObject({ reason: null, replacement: { tempF: 66, gravityPlato: 11.87, ph: undefined, note: "final" } });
  expect(readingCorrection({ ...values, gravity: "1.010" }, reading, "sg").replacement!.gravityPlato).toBeCloseTo(2.56, 1);
});

it("lets a value be cleared, but not every measurement, and refuses one out of range", () => {
  expect(readingCorrection({ tempF: "", gravity: "2.4", ph: "", note: "" }, reading, "plato"))
    .toMatchObject({ reason: null, errors: {}, replacement: { tempF: undefined, gravityPlato: 2.4, note: undefined } });
  expect(readingCorrection({ tempF: "", gravity: "", ph: "", note: "final" }, reading, "plato").reason).toMatch(/a temperature, gravity or pH/);
  const bad = readingCorrection({ tempF: "680", gravity: "2.4", ph: "", note: "" }, reading, "plato");
  expect(bad).toMatchObject({ errors: { tempF: expect.stringContaining("25 to 212") }, replacement: null });
});

const history = [
  { key: "bad", title: "Oct 12", detail: "24.0 °P", voided: "Typed wrong", action: "Correct" },
  { key: "good", title: "Oct 11", detail: "2.6 °P", action: "Correct" },
];

it("keeps a voided reading in the log, marked with its reason and with nothing left to correct", () => {
  const html = renderToStaticMarkup(createElement(ReadingHistory, { rows: history }));
  expect(html).toContain("Voided: Typed wrong");
  expect(html.match(/Correct/g)).toHaveLength(1);
});

it("never shows a voided reading as a tank's last one", () => {
  const html = renderToStaticMarkup(createElement(VesselDetailView, { model: { ...vesselFv3, readings: { history } } }));
  expect(html.slice(html.indexOf("Last reading"), html.indexOf("Reading history"))).toContain("2.6 °P");
  expect(html.slice(html.indexOf("Last reading"), html.indexOf("Reading history"))).not.toContain("24.0 °P");
});

it("reads the gravity trend from the newest tank's live readings only", () => {
  const at = (day: number, gravity_plato: number, more = {}) => ({ id: String(day), at: `2026-10-${day}T12:00:00Z`, gravity_plato, occupancy_id: "fv1", ...more });
  const state = (rows: object[]) => productionWorkflow("list_fermentation_readings", rows)?.state;
  expect(state([at(14, 24, { void_reason: "Typed wrong" }), at(13, 2.4), at(11, 2.4)])).toBe("gravity_stable");
  expect(state([at(14, 2.4), at(13, 9, { occupancy_id: "fv2" }), at(11, 2.4)])).toBe("gravity_stable");
});

it("keeps one reading's unanswered correction from blocking another's", () => {
  renderToStaticMarkup(createElement(VoidReadingForm, { reading, takenAt: "Oct 12", unit: "plato", canReadAgain: true }));
  expect(useCommandForm).toHaveBeenCalledWith("void_fermentation_reading", expect.objectContaining({ target: reading.id }));
});
