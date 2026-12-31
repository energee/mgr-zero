// tests/cellar-action-forms.test.ts — #1115: the live Cellar Transfer and
// Addition triggers are off when the map model says no tank holds beer
// (CellarMapViewModel.actionsOff), and on otherwise. The page passes that one
// flag to both forms, so the rule lives only in toCellarMapViewProps.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/commands/use-command-form", () => ({ useCommandForm: () => ({ open: false, setOpen() {}, submitting: false, error: null, submit() {} }) }));
vi.mock("@/components/mgr/command-form", async (original) => {
  const real = await original<typeof import("@/components/mgr/command-form")>();
  return { ...real, CommandForm: (props: { title: string; trigger: unknown; children: unknown; footer: unknown }) =>
    createElement("div", null, ...((props.title === "Free a tank, count packages later" || props.title === "Free tank") ? [props.children as never, props.footer as never] : [props.trigger as never])) };
});
import { CellarTransferForm } from "@/app/(app)/cellar/cellar-transfer-form";
import { CellarAdditionForm } from "@/app/(app)/cellar/cellar-addition-form";
import { CellarReleaseForm } from "@/app/(app)/cellar/cellar-release-form";
import { cellarAdditionCitra, cellarTransferPils } from "./fixtures/production";

const off = (verb: string) => new RegExp(`<button[^>]*disabled=""[^>]*>${verb}</button>`);
const { occupancies, vessels } = cellarTransferPils;
const { materials, lotsByMaterial } = cellarAdditionCitra;

describe("cellar action triggers (#1115)", () => {
  it("turns Transfer off when the map says no tank holds beer", () => {
    expect(renderToStaticMarkup(createElement(CellarTransferForm, { occupancies: [], vessels, plannedBatches: [], brands: [], recipes: [], today: "2026-09-08", addVesselHref: null, disabled: true }))).toMatch(off("Transfer"));
    expect(renderToStaticMarkup(createElement(CellarTransferForm, { occupancies, vessels, plannedBatches: [], brands: [], recipes: [], today: "2026-09-08", addVesselHref: null, disabled: false }))).not.toMatch(off("Transfer"));
  });

  it("offers tank release actions before any transfer, including at exactly zero", () => {
    const render = (fromId?: string, rows = occupancies) => renderToStaticMarkup(createElement(CellarTransferForm, {
      occupancies: rows, vessels, plannedBatches: [], brands: [], recipes: [], today: "2026-09-08", addVesselHref: null, fromId,
    }));
    expect(render()).toContain("More transfer actions");
    expect(render(occupancies[0].occupancy_id)).toContain("More transfer actions");
    expect(render(occupancies[2].occupancy_id)).toContain("More transfer actions");
    expect(render(undefined, [{ ...occupancies[0], bbl: 0 }])).toContain("More transfer actions");
  });

  it("requires confirmation of the exact released balance and explains the pending work", () => {
    const markup = renderToStaticMarkup(createElement(CellarReleaseForm, {
      source: { ...occupancies[2], bbl: 10.125 },
      today: "2026-09-08", onClose() {},
    }));
    expect(markup).toContain("10.125 bbl");
    expect(markup).toContain("physically empty");
    expect(markup).toContain("without recording a loss or packaged beer");
    expect(markup).toContain("before completing the batch or filing a report covering this date");
    expect(markup).toContain('href="/packaging#pending-reconciliation"');
    expect(markup).toContain("Emptied on");
    expect(markup).toContain('value="2026-09-08"');
    expect(markup).toMatch(off("Release tank — packaging pending"));
  });

  it("warns about count corrections without asking to reconcile an already-counted empty tank", () => {
    const markup = renderToStaticMarkup(createElement(CellarReleaseForm, {
      source: { ...occupancies[0], bbl: 0 }, today: "2026-09-08", onClose() {},
    }));
    expect(markup).toContain("Check the counts first. Barrels drawn cannot be lowered after the tank is freed.");
    expect(markup).toContain("No packaging reconciliation is pending");
    expect(markup).not.toContain('href="/packaging#pending-reconciliation"');
    expect(markup).toMatch(off("Free tank"));
  });

  it("turns Addition off when the map says no tank holds beer", () => {
    expect(renderToStaticMarkup(createElement(CellarAdditionForm, { occupancies: [], materials, lotsByMaterial, today: "2026-09-08", disabled: true }))).toMatch(off("Addition"));
    expect(renderToStaticMarkup(createElement(CellarAdditionForm, { occupancies, materials, lotsByMaterial, today: "2026-09-08", disabled: false }))).not.toMatch(off("Addition"));
  });

  it("the page hands both forms the map's one flag", () => {
    const page = readFileSync("app/(app)/cellar/page.tsx", "utf8");
    expect(page).toMatch(/<CellarTransferForm[^>]*disabled=\{model\.actionsOff\}/);
    expect(page).toMatch(/<CellarAdditionForm[^>]*disabled=\{model\.actionsOff\}/);
  });
});
