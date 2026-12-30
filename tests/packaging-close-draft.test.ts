import { beforeEach, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import { createElement, type ComponentProps, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const state = vi.hoisted(() => ({ slots: [] as unknown[], next: 0, effects: [] as (() => void)[], run: vi.fn(), command: vi.fn(), toast: vi.fn(), pending: null as null | { name: string; input: unknown; requestId: string }, context: { actorId: "actor", breweryId: "brewery", roles: ["admin"] } }));
vi.mock("react", async original => ({
  ...await original<typeof ReactModule>(),
  useState: (initial: unknown) => {
    const slot = state.next++;
    if (!(slot in state.slots)) state.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [state.slots[slot], (value: unknown) => { state.slots[slot] = typeof value === "function" ? value(state.slots[slot]) : value; }];
  },
  useRef: (initial: unknown) => {
    const slot = state.next++;
    if (!(slot in state.slots)) state.slots[slot] = { current: initial };
    return state.slots[slot];
  },
  useEffect: (effect: () => void) => { state.effects.push(effect); },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: state.toast } }));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => state.context.breweryId, useCommandContext: () => state.context }));
vi.mock("@/lib/commands/client", () => ({ command: state.command }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: false, blocked: !!state.pending, pending: state.pending, error: null, setError: vi.fn(), run: state.run }) }));

import { ClearCloseRunDraft, CloseRunForm } from "@/app/(app)/packaging/[id]/run-actions";
import { PackagingCloseFields } from "@/components/mgr/views/close-packaging-run";
import { CountCorrection } from "@/app/(app)/packaging/[id]/count-correction";
import { MaterialCorrection } from "@/app/(app)/packaging/[id]/material-correction";
import { RunClosedView } from "@/components/mgr/views/run-closed";

const props: ComponentProps<typeof CloseRunForm> = {
  runId: "run", today: "2026-12-29", packages: [],
  outputs: [{ id: "output", sku_id: "sku", qty_planned: 8, qty_actual: null, sku_name: "Pils case", whole: true, bbl_per_unit: 0.1 }],
  locations: [{ id: "warehouse", name: "Warehouse" }, { id: "taproom", name: "Taproom" }],
  bins: [{ id: "cold", location_id: "warehouse", name: "Cold" }],
  initialPlan: { revision: "first", planned: [{ materialId: "can", name: "Can", unit: "each", lotTracked: false, qty: 8, bom: [{ skuId: "sku", qtyPerUnit: 1 }] }], materials: [{ id: "can", name: "Can", unit: "each", lotTracked: false }], lots: [], sources: [{ materialId: "can", locationId: "warehouse", binId: "cold", lotId: null, qty: 100 }] },
};
let tab: Map<string, string>;
function draw(current = props) {
  state.next = 0;
  return (CloseRunForm(current) as ReactElement<ComponentProps<typeof PackagingCloseFields>>).props;
}
function load(current = props) {
  state.slots = []; state.effects = [];
  draw(current);
  state.effects.forEach(effect => effect());
  return draw(current);
}
function enter() {
  load().onOutput!("sku", "6");
  draw().onField!("lotCode", "PILS-6");
  draw().onField!("packagedOn", "2026-12-28");
  draw().onField!("bestBy", "2027-03-01");
  draw().onField!("bblDrawn", "0.7");
  draw().onField!("locationId", "warehouse");
  const row = draw().model.actuals[0];
  draw().onActual!(row.key, { used: "5", loss: "1", unused: "2" });
}
beforeEach(() => {
  tab = new Map(); state.pending = null; state.context = { actorId: "actor", breweryId: "brewery", roles: ["admin"] };
  state.command.mockReset(); state.run.mockReset(); state.toast.mockReset();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => tab.set(key, value), removeItem: (key: string) => tab.delete(key) });
  return () => { vi.unstubAllGlobals(); };
});
it("restores counts, dates, lot, destination and manually entered material figures after leaving or reloading", () => {
  enter();
  const view = load();
  expect(view.model).toMatchObject({ lotCode: "PILS-6", packagedOn: "2026-12-28", bestBy: "2027-03-01", bblDrawn: "0.7", locationId: "warehouse", binId: "cold", outputs: [{ qty: "6" }], actuals: [{ used: "5", loss: "1", unused: "2" }] });
  expect(renderToStaticMarkup(view.messages)).toContain("Restored what you had entered");
});
it("drops only material edits when the plan changed, explaining why while keeping the count and lot", () => {
  enter();
  const view = load({ ...props, initialPlan: { ...props.initialPlan, revision: "new", planned: [{ ...props.initialPlan.planned[0], bom: [{ skuId: "sku", qtyPerUnit: 2 }] }] } });
  expect(view.model).toMatchObject({ lotCode: "PILS-6", outputs: [{ qty: "6" }], actuals: [{ used: "12", loss: "0", unused: "0" }] });
  expect(renderToStaticMarkup(view.messages)).toContain("material plan changed");
});
it("keeps manual materials after adding a package and then reloading without another edit", async () => {
  enter();
  const added = { ...props.outputs[0], id: "new-output", sku_id: "new-sku", qty_planned: 0 };
  const updatedPlan = { ...props.initialPlan, revision: "added-package", planned: [{ ...props.initialPlan.planned[0], bom: [...props.initialPlan.planned[0].bom, { skuId: added.sku_id, qtyPerUnit: 1 }] }] };
  state.command.mockResolvedValueOnce({ outputs: props.outputs }).mockResolvedValueOnce(updatedPlan);
  state.run.mockResolvedValueOnce(true);
  await draw().onAddPackage!(added.sku_id);
  const view = load({ ...props, outputs: [...props.outputs, added], initialPlan: updatedPlan });
  expect(view.model).toMatchObject({ lotCode: "PILS-6", actuals: [{ used: "5", loss: "1", unused: "2" }] });
  expect(renderToStaticMarkup(view.messages)).not.toContain("material plan changed");
});

it("uses today's date after a reload unless the operator picked a packaged date", () => {
  load().onOutput!("sku", "6");
  expect(load({ ...props, today: "2026-12-30" }).model.packagedOn).toBe("2026-12-30");
  draw().onField!("packagedOn", "2026-12-28");
  expect(load({ ...props, today: "2026-12-30" }).model.packagedOn).toBe("2026-12-28");
});

it("asks for a current destination instead of sending a deleted or moved saved bin", () => {
  enter();
  const view = load({ ...props, bins: [{ ...props.bins[0], location_id: "taproom" }] });
  expect(view.model).toMatchObject({ locationId: "warehouse", binId: "" });
  view.onSubmit!();
  expect(state.command).not.toHaveBeenCalled();
  expect(state.run).not.toHaveBeenCalled();
  const removedLocation = load({ ...props, locations: [{ id: "taproom", name: "Taproom" }] });
  expect(removedLocation.model).toMatchObject({ locationId: "", binId: "" });
});

it("isolates unfinished entries by person, brewery and run", () => {
  enter();
  expect(load({ ...props, runId: "other" }).model.lotCode).toBe("");
  state.context = { ...state.context, actorId: "other" };
  expect(load().model.lotCode).toBe("");
  state.context = { ...state.context, actorId: "actor", breweryId: "other" };
  expect(load().model.lotCode).toBe("");
  state.context = { ...state.context, breweryId: "brewery" };
  expect(load().model.lotCode).toBe("PILS-6");
});
it("keeps a failed close's entries and clears them only after the unchanged request succeeds", async () => {
  enter();
  state.pending = { name: "close_packaging_run", input: { runId: "run", lotCode: "original-frozen-payload" }, requestId: "saved-request" };
  state.run.mockResolvedValueOnce(false);
  load().onSubmit!();
  await Promise.resolve();
  expect(load().model.lotCode).toBe("PILS-6");
  state.run.mockImplementationOnce(async (_name, _input, success) => { success(); return true; });
  draw().onSubmit!();
  await Promise.resolve();
  expect(state.run).toHaveBeenLastCalledWith("close_packaging_run", state.pending.input, expect.any(Function), { requestId: "saved-request" });
  expect(load().model.lotCode).toBe("");
});
it("freezes restored entries while an uncertain close is waiting for unchanged replay", () => {
  enter();
  state.pending = { name: "close_packaging_run", input: { runId: "run" }, requestId: "saved-request" };
  const view = load();
  expect(view.disabled).toBe(true);
  expect(renderToStaticMarkup(view.messages)).not.toContain("Start over");
});
it("removes unfinished entries when opening a closed or cancelled run without touching another run", () => {
  enter();
  load({ ...props, runId: "other" }).onField!("lotCode", "OTHER");
  state.effects = [];
  ClearCloseRunDraft({ runId: "run" });
  state.effects.forEach(effect => effect());
  expect(load().model.lotCode).toBe("");
  expect(load({ ...props, runId: "other" }).model.lotCode).toBe("OTHER");
});
it("fills a sole bin on location selection and disables both destination pickers' bin until a location is chosen", () => {
  const empty = load();
  const markup = renderToStaticMarkup(createElement(PackagingCloseFields, empty));
  expect(markup).toMatch(/disabled[\s\S]*?Choose a location first/);
  empty.onField!("locationId", "warehouse");
  expect(draw().model.binId).toBe("cold");
});

it("lists every correction's original and replacement counts, draw, day and reason without empty history", () => {
  const model = { title: "Run 1", state: "Closed", source: "BT1", plannedOn: "2026-12-20", closedAt: "2026-12-21T12:00:00Z", timeZone: "America/New_York" };
  const history = [
    { id: "one", created_at: "2026-12-22T01:00:00Z", reason: "One case damaged", previous_bbl_drawn: 0.6, replacement_bbl_drawn: 0.5, previous_outputs: [{ sku_id: "sku", qty_actual: 6 }], replacement_outputs: [{ sku_id: "sku", qty_actual: 5 }] },
    { id: "two", created_at: "2026-12-23T12:00:00Z", reason: "Recounted pallet", previous_bbl_drawn: 0.5, replacement_bbl_drawn: 0.4, previous_outputs: [{ sku_id: "sku", qty_actual: 5 }], replacement_outputs: [{ sku_id: "sku", qty_actual: 4 }] },
  ];
  const markup = renderToStaticMarkup(createElement(RunClosedView, { model: { ...model, countHistory: history } }));
  for (const text of ["Count history", "One case damaged", "Recounted pallet", "6 → 5", "5 → 4", "0.6 bbl → 0.5 bbl", "Dec 21, 2026", "Dec 23, 2026"]) expect(markup).toContain(text);
  expect(renderToStaticMarkup(createElement(RunClosedView, { model: { ...model, countHistory: [] } }))).not.toContain("Count history");
});

it.each(["counts", "materials"])("confirms a successful %s correction, including unchanged replay, but not a failed save", async kind => {
  state.slots = []; state.effects = [];
  const record = { id: "record", created_at: "2026-12-20T12:00:00Z", corrects_id: null, correction_reason: null, planned: props.initialPlan.planned, actuals: [{ material_id: "can", location_id: "warehouse", bin_id: "cold", lot_id: null, material_name: "Can", unit: "each", location_name: "Warehouse", bin_name: "Cold", lot_code: null, qty_used: 6, qty_loss: 0, qty_unused: 0 }] };
  const render = () => {
    state.next = 0;
    return kind === "counts"
      ? CountCorrection({ runId: "run", previousCorrectionId: null, bblDrawn: 0.6, outputs: props.outputs.map(row => ({ ...row, qty_actual: 6 })), finishedBin: { location_id: "warehouse", bin_id: "cold" }, locations: props.locations, bins: props.bins })
      : MaterialCorrection({ runId: "run", record, plan: props.initialPlan, locations: props.locations, bins: props.bins });
  };
  const first = render().props;
  if (kind === "counts") first.onField("reason", "Recounted");
  else first.onReason("Recounted");
  state.run.mockResolvedValueOnce(false);
  render().props.onSubmit();
  await Promise.resolve();
  expect(state.toast).not.toHaveBeenCalled();
  state.run.mockImplementation(async (_name, _input, success) => { success(); return true; });
  render().props.onSubmit();
  await Promise.resolve();
  expect(state.toast).toHaveBeenCalledWith(kind === "counts" ? "Counts corrected" : "Material actuals corrected");
  state.toast.mockClear();
  state.pending = { name: kind === "counts" ? "correct_packaging_run_outputs" : "correct_packaging_material_record", input: { frozen: true }, requestId: "saved" };
  render().props.onSubmit();
  await Promise.resolve();
  expect(state.run).toHaveBeenLastCalledWith(state.pending.name, state.pending.input, expect.any(Function), { requestId: "saved" });
  expect(state.toast).toHaveBeenCalledOnce();
});

it("warns when entries cannot be kept instead of restoring an older draft", () => {
  enter();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => tab.get(key) ?? null, removeItem: (key: string) => tab.delete(key), setItem: () => { throw new Error("full"); } });
  draw().onField!("lotCode", "LATEST");
  expect(renderToStaticMarkup(draw().messages)).toContain("could not be kept");
  expect(load().model.lotCode).toBe("");
});
