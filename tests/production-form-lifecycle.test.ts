import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FormEvent } from "react";
import type * as React from "react";
import type * as CommandClient from "@/lib/commands/client";
import { BatchCompletionForm } from "@/app/(app)/cellar/batch-completion-form";
import { ReadingForm } from "@/app/(app)/cellar/[occupancyId]/reading/reading-form";
import { FileButton } from "@/app/(app)/compliance/[period]/file-button";
import { LossReviewForm } from "@/app/(app)/compliance/[period]/loss-review-form";
import { CloseRunForm } from "@/app/(app)/packaging/[id]/run-actions";
import { packagingBalance, packagingCloseReason } from "@/lib/mgr/close-packaging-run-view";
import { CancelRun, ChangePlan } from "@/app/(app)/plan-actions";
import { CountCorrection } from "@/app/(app)/packaging/[id]/count-correction";
import { command, CommandResponseError } from "@/lib/commands/client";
import { readOutbox } from "@/lib/composer/outbox";
import { monthlyComplianceAugust } from "./fixtures/monthly-compliance";
import { hazyCloseFields } from "./fixtures/production";

// Run the real form callbacks with retained hook slots; no DOM, server, or database is needed.
const hooks = vi.hoisted(() => ({ cursor: 0, values: [] as unknown[] }));
vi.mock("react", async original => {
  const react = await original<typeof React>();
  function slot(initial: unknown) {
    const index = hooks.cursor++;
    if (!(index in hooks.values)) hooks.values[index] = initial;
    return [hooks.values[index], (next: unknown) => { hooks.values[index] = typeof next === "function" ? next(hooks.values[index]) : next; }];
  }
  return { ...react,
    useState: (initial: unknown) => slot(typeof initial === "function" ? initial() : initial),
    useRef: (initial: unknown) => slot({ current: initial })[0],
    useEffect: () => {},
    useCallback: (callback: unknown) => callback,
  };
});
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
const action = vi.hoisted(() => ({ busy: false, blocked: false, pending: null, error: null as string | null, setError: vi.fn(), run: vi.fn() }));
const context = { actorId: "11111111-1111-4111-8111-111111111111", breweryId: "22222222-2222-4222-8222-222222222222" };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => context.breweryId, useCommandContext: () => context }));
const useCommandAction = vi.hoisted(() => vi.fn());
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: (...args: unknown[]) => { useCommandAction(...args); return action; } }));
vi.mock("@/lib/commands/client", async original => ({ ...await original<typeof CommandClient>(), command: vi.fn() }));

function render<T>(component: () => T): T { hooks.cursor = 0; return component(); }
function event(next = false): FormEvent {
  return { preventDefault: vi.fn(), stopPropagation: vi.fn(), nativeEvent: { submitter: { getAttribute: () => next ? "next" : null } } } as unknown as FormEvent;
}
const preview = {
  batchId: "batch", closedAt: null, baselineBbl: 10, packagedBbl: 9.5, attributedBbl: 0,
  residualBbl: 0.5, thresholdBbl: 0.05, adjustmentId: null, inTankBbl: 0.5, inTankRequiresConfirmation: true,
  inTank: [{ occupancyId: "occupancy", vesselId: "vessel", vesselName: "FV1", bbl: 0.5 }], today: "2026-12-12",
};
const completion = () => render(() => BatchCompletionForm({ batches: [{ id: "batch", label: "Batch" }] }));
async function reviewCompletion() {
  vi.mocked(command).mockResolvedValueOnce(preview);
  completion().props.onOpenChange(true);
  await completion().props.onReview("batch");
  completion().props.onConfirmInTank(true);
}
const reading = () => render(() => ReadingForm({
  occupancyId: "33333333-3333-4333-8333-333333333333", identity: { vessel: "FV1" }, unit: "plato", timeZone: "UTC", roles: ["brewer"], startedAt: "2026-01-05T12:00:00Z",
  returnHref: "/cellar", nextHref: "/cellar/next/reading",
}));
function prepareReading() {
  reading().props.onOpenChange(true);
  reading().props.children.props.onChange("tempF", "68");
}
const lossForm = () => render(() => LossReviewForm({ loss: monthlyComplianceAugust.losses[0] }));

beforeEach(() => {
  hooks.values = [];
  vi.clearAllMocks();
  vi.mocked(command).mockReset();
  action.run.mockResolvedValue(true);
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() { return values.size; }, key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); },
  });
  vi.stubGlobal("navigator", { onLine: true });
});
afterEach(() => vi.unstubAllGlobals());

it("locks a completion synchronously against duplicate submits and same-tick dismissal", async () => {
  await reviewCompletion();
  const response = Promise.withResolvers<unknown>();
  vi.mocked(command).mockReturnValueOnce(response.promise);
  const callbacks = completion().props;
  const pending = callbacks.onSubmit(event());
  await callbacks.onSubmit(event());
  callbacks.onOpenChange(false);
  expect(completion().props).toMatchObject({ open: true, phase: "submitting", confirmInTank: true });
  expect(command).toHaveBeenCalledTimes(2); // One review and one write.
  response.resolve({ ...preview, closedAt: "2026-12-12T00:00:00Z" });
  await pending;
  expect(completion().props.phase).toBe("saved");
  expect(router.refresh).toHaveBeenCalledOnce();
});

it("invalidates a definitively refused completion instead of retaining a stale acknowledgement", async () => {
  await reviewCompletion();
  vi.mocked(command).mockRejectedValueOnce(new CommandResponseError("Tanks changed. Review again.", 400, "bad_request"));
  await completion().props.onSubmit(event());
  expect(completion().props).toMatchObject({ preview: null, confirmInTank: false, phase: "idle" });
  await completion().props.onSubmit(event());
  expect(command).toHaveBeenCalledTimes(2);
  vi.mocked(command).mockResolvedValueOnce({ ...preview, inTankBbl: 0.6 });
  await completion().props.onReview("batch");
  expect(completion().props).toMatchObject({ phase: "ready", confirmInTank: false, preview: { inTankBbl: 0.6 } });
});

it("preserves the exact completion after a response explicitly marks the outcome unknown", async () => {
  await reviewCompletion();
  vi.mocked(command).mockRejectedValueOnce(new CommandResponseError("Result unknown", 400, "bad_request", undefined, true));
  await completion().props.onSubmit(event());
  expect(completion().props.phase).toBe("unknown");
  const original = vi.mocked(command).mock.calls.at(-1)!;
  vi.mocked(command).mockResolvedValueOnce({ ...preview, closedAt: "2026-12-12T00:00:00Z" });
  await completion().props.onSubmit(event());
  expect(vi.mocked(command).mock.calls.at(-1)).toEqual(original);
});

it("completes on the emptied day shown, keeps it through a refusal, and forgets it for another batch", async () => {
  await reviewCompletion();
  expect(completion().props.emptiedOn).toBe("2026-12-12");
  completion().props.onEmptiedOn("2026-12-09");
  vi.mocked(command).mockRejectedValueOnce(new CommandResponseError("The batch has entries after 2026-12-09.", 400, "bad_request"));
  await completion().props.onSubmit(event());
  expect(command).toHaveBeenLastCalledWith(context.breweryId, "complete_batch",
    { batchId: "batch", completedOn: "2026-12-09", confirmInTankBbl: 0.5 }, expect.any(String), context);

  vi.mocked(command).mockResolvedValueOnce(preview);
  await completion().props.onReview("batch");
  expect(completion().props.emptiedOn).toBe("2026-12-09");
  vi.mocked(command).mockResolvedValueOnce({ ...preview, batchId: "other" });
  await completion().props.onReview("other");
  expect(completion().props.emptiedOn).toBe("2026-12-12");
});

it("captures one reading before React rerenders and does not let a second submit change its destination", async () => {
  prepareReading();
  const response = Promise.withResolvers<unknown>();
  vi.mocked(command).mockReturnValueOnce(response.promise);
  const dialog = reading();
  const submit = dialog.props.children.props.onSubmit;
  const pending = submit(event(true));
  await submit(event(false));
  dialog.props.onOpenChange(false);
  expect(reading().props.open).toBe(true);
  expect(readOutbox(localStorage)).toHaveLength(1);
  expect(command).toHaveBeenCalledOnce();
  response.resolve({});
  await pending;
  expect(readOutbox(localStorage)).toEqual([]);
  expect(router.replace).toHaveBeenCalledWith("/cellar/next/reading");
  expect(router.replace).not.toHaveBeenCalledWith("/cellar");
});

it("refreshes after Save and next tank, so Back does not show the saved tank as still due", async () => {
  prepareReading();
  vi.mocked(command).mockResolvedValueOnce({});
  await reading().props.children.props.onSubmit(event(true));
  expect(router.replace).toHaveBeenCalledWith("/cellar/next/reading");
  expect(router.refresh).toHaveBeenCalledOnce();
});

it("reuses an offline reading captured before the next render rather than minting a second request", async () => {
  vi.stubGlobal("navigator", { onLine: false });
  prepareReading();
  const submit = reading().props.children.props.onSubmit;
  await submit(event());
  const first = readOutbox(localStorage)[0];
  vi.mocked(command).mockRejectedValueOnce(new TypeError("offline"));
  await submit(event());
  expect(readOutbox(localStorage).map(row => row.id)).toEqual([first.id]);
  expect(command).toHaveBeenCalledWith(context.breweryId, "record_fermentation_reading", first.input, first.requestId, context);
});

it("still goes on to the next tank when Save and next tank is finished by Retry", async () => {
  vi.stubGlobal("navigator", { onLine: false });
  prepareReading();
  await reading().props.children.props.onSubmit(event(true));
  vi.mocked(command).mockResolvedValueOnce({});
  await reading().props.children.props.onSubmit(event());
  expect(readOutbox(localStorage)).toEqual([]);
  expect(router.replace).toHaveBeenCalledWith("/cellar/next/reading");
});

it("takes the finished reading sheet out of history, so Back never reopens it blank (#2808)", async () => {
  prepareReading();
  vi.mocked(command).mockResolvedValueOnce({});
  await reading().props.children.props.onSubmit(event());
  prepareReading();
  reading().props.onOpenChange(false);
  expect(router.replace.mock.calls).toEqual([["/cellar"], ["/cellar"]]);
  expect(router.push).not.toHaveBeenCalled();
});

it("locks a loss allocation before render and does not reinterpret an uncertain response as a fresh allocation", async () => {
  lossForm().props.onOpenChange(true);
  lossForm().props.children.props.onTarget("destruction");
  const response = Promise.withResolvers<unknown>();
  vi.mocked(command).mockReturnValueOnce(response.promise);
  const dialog = lossForm();
  const pending = dialog.props.children.props.onSubmit(event());
  await dialog.props.children.props.onSubmit(event());
  dialog.props.onOpenChange(false);
  expect(lossForm().props.open).toBe(true);
  expect(command).toHaveBeenCalledOnce();
  response.reject(new CommandResponseError("Result unknown", 400, "bad_request", undefined, true));
  await pending;
  expect(lossForm().props.children.props.phase).toBe("unknown");
  const first = vi.mocked(command).mock.calls[0];
  vi.mocked(command).mockResolvedValueOnce({});
  await lossForm().props.children.props.onSubmit(event());
  expect(vi.mocked(command).mock.calls[1]).toEqual(first);
});

it("closes the filing sheet on a refusal, so refreshed figures are seen before the next Save, and keeps the note (#2738)", async () => {
  const form = () => render(() => FileButton({ jurisdiction: "TTB", periodStart: "2026-08-01", periodEnd: "2026-08-31", expectedVersion: "reviewed", reason: null })).props;
  form().onNote("Tracking 0042");
  const answer = (kind: "definitive" | "unknown") => action.run.mockImplementationOnce(async (_name, _input, _onSuccess, options) => { options.onFailure({ kind, message: "no" }); return false; });
  answer("definitive");
  expect(await form().onFile()).toBe(true); // true closes the sheet
  expect(router.refresh).toHaveBeenCalledOnce();
  expect(form().note).toBe("Tracking 0042");
  // A lost reply is not a refusal: the sheet stays, so the next press repeats the same request.
  answer("unknown");
  expect(await form().onFile()).toBe(false);
  expect(router.refresh).toHaveBeenCalledOnce();
});

it("refreshes source balances even when the packaging BOM revision is unchanged, and withholds an overspend", async () => {
  const initial = hazyCloseFields;
  const close = () => render(() => CloseRunForm({
    runId: "run", outputs: initial.outputs.map(row => ({ id: row.id, sku_id: row.id, sku_name: row.name, qty_planned: Number(row.qty), qty_actual: null, whole: false, bbl_per_unit: 0.1 })),
    locations: initial.locations, bins: initial.bins, today: initial.packagedOn, initialPlan: initial.plan, packages: [],
  }));
  close().props.onField("lotCode", "LOT");
  const response = Promise.withResolvers<unknown>();
  vi.mocked(command).mockReturnValueOnce(response.promise).mockResolvedValueOnce({ outputs: initial.outputs.map(row => ({ sku_id: row.id })) });
  const submit = close().props.onSubmit;
  submit(); submit();
  expect(command).toHaveBeenCalledTimes(2); // One read each of the plan and the packages.
  response.resolve({ ...initial.plan, sources: initial.plan.sources.map(source => ({ ...source, qty: 0 })) });
  await vi.waitFor(() => expect(action.setError).toHaveBeenLastCalledWith(expect.any(String)));
  expect(action.run).not.toHaveBeenCalled();
  expect(close().props.model.plan.sources.every((source: { qty: number }) => source.qty === 0)).toBe(true);
  expect(action.setError).toHaveBeenCalledWith("The available material stock changed. Check the current sources and actuals, then close again.");
});

const closeRun = (extra: Partial<Parameters<typeof CloseRunForm>[0]> = {}) => render(() => CloseRunForm({
  runId: "run", outputs: hazyCloseFields.outputs.map(row => ({ id: row.id, sku_id: row.id, sku_name: row.name, qty_planned: Number(row.qty), qty_actual: null, whole: false, bbl_per_unit: 0.1 })),
  locations: hazyCloseFields.locations, bins: hazyCloseFields.bins, today: hazyCloseFields.packagedOn, initialPlan: hazyCloseFields.plan, packages: [], ...extra,
}));

it("adds an unplanned package by sending every saved line, and keeps the counts already typed", async () => {
  const packages = [...hazyCloseFields.outputs.map(row => ({ id: row.id, name: row.name })), { id: "extra", name: "Hazy sixtel" }];
  const tray = { materialId: "tray", name: "Sixtel cap", unit: "each", lotTracked: false, qty: 0, bom: [{ skuId: "extra", qtyPerUnit: 1 }] };
  const form = () => closeRun({ packages });
  expect(form().props.addable).toEqual([{ value: "extra", label: "Hazy sixtel" }]);
  const [first] = hazyCloseFields.outputs;
  form().props.onOutput(first.id, "7");
  // Another tab changed a plan line since this page loaded; the saved lines are what goes back.
  const saved = hazyCloseFields.outputs.map((row, index) => ({ sku_id: row.id, qty_planned: 40 + index }));
  const current = { ...hazyCloseFields.plan, revision: "next", planned: [...hazyCloseFields.plan.planned, tray] };
  vi.mocked(command).mockResolvedValueOnce({ outputs: saved }).mockResolvedValueOnce(current);
  action.run.mockResolvedValueOnce(true);
  await form().props.onAddPackage("extra");
  expect(action.run).toHaveBeenCalledWith("update_packaging_run", {
    runId: "run", outputs: [...saved.map(row => ({ skuId: row.sku_id, qtyPlanned: row.qty_planned })), { skuId: "extra", qtyPlanned: 0 }],
  });
  expect(form().props.model.plan).toEqual(current);
  // Its count is not known yet, so neither is what it used: both start blank.
  expect(form().props.model.actuals.at(-1)).toMatchObject({ materialId: "tray", used: "" });
  expect(action.setError).toHaveBeenLastCalledWith(null);
  const outputs = [...hazyCloseFields.outputs.map(row => ({ id: row.id, sku_id: row.id, sku_name: row.name, qty_planned: Number(row.qty), qty_actual: null, whole: false, bbl_per_unit: 0.1 })),
    { id: "o", sku_id: "extra", sku_name: "Hazy sixtel", qty_planned: 0, qty_actual: null, whole: true, bbl_per_unit: 0.1 }];
  const after = closeRun({ packages, outputs }).props;
  expect(after.addable).toEqual([]);
  expect(after.model.outputs.map((row: { qty: string }) => row.qty)).toEqual(["7", ...hazyCloseFields.outputs.slice(1).map(row => String(Number(row.qty))), ""]);
});

it("works out barrels drawn and materials from the counts until someone changes them", () => {
  const form = () => closeRun().props;
  const shown = () => [form().model.bblDrawn, form().model.actuals[0].used];
  expect(shown()).toEqual(["11.8", "2832"]);
  form().onOutput("cases", "90");
  expect(shown()).toEqual(["9", "2160"]);
  form().onActual(form().model.actuals[0].key, { used: "2170" });
  form().onOutput("cases", "80");
  expect(shown()).toEqual(["8", "2170"]);
  form().onField("bblDrawn", "8.5");
  form().onOutput("cases", "70");
  expect(shown()).toEqual(["8.5", "2170"]);
  expect(form().model.packagedBbl).toBe(7);
});

it.each([[55, 0.1667], [65, 0.1667], [5, 0.0363], [55, 0.16666667]])("shows no gap for the untouched draw of %i units at %s bbl", (qty, bbl) => {
  const { model } = closeRun({ outputs: [{
    id: "cases", sku_id: "cases", sku_name: "Cases", qty_planned: qty, qty_actual: null, whole: true, bbl_per_unit: bbl,
  }] }).props;
  expect(packagingBalance(model.packagedBbl, model.bblDrawn)).toBe(`Packaged ${model.bblDrawn} bbl · 0 bbl drawn but not packaged on this run`);
});

it("closes with the materials and barrels the counts need", async () => {
  const form = () => closeRun().props;
  form().onField("lotCode", "LOT");
  form().onOutput("cases", "90");
  vi.mocked(command).mockResolvedValueOnce(hazyCloseFields.plan).mockResolvedValueOnce({ outputs: hazyCloseFields.outputs.map(row => ({ sku_id: row.id })) });
  form().onSubmit();
  await vi.waitFor(() => expect(action.run).toHaveBeenCalledWith("close_packaging_run", expect.objectContaining({
    bblDrawn: 9, outputs: [{ skuId: "cases", qtyActual: 90 }], actuals: [expect.objectContaining({ materialId: "cans", used: 2160 })],
  }), expect.any(Function)));
});

it("keeps the sources it sent when the close is refused, even if a different lot would now be suggested", async () => {
  const form = () => closeRun().props;
  form().onField("lotCode", "LOT");
  const shown = form().model.actuals;
  const [source, ...others] = hazyCloseFields.plan.sources;
  const newer = { ...source, lotId: "earlier", lotCode: "EARLIER" };
  vi.mocked(command).mockResolvedValueOnce({ ...hazyCloseFields.plan, sources: [newer, source, ...others] })
    .mockResolvedValueOnce({ outputs: hazyCloseFields.outputs.map(row => ({ sku_id: row.id })) });
  action.run.mockResolvedValueOnce(false);
  form().onSubmit();
  await vi.waitFor(() => expect(action.run).toHaveBeenCalledOnce());
  expect(form().model.actuals).toEqual(shown);
});

it.each([
  ["says so when new stock changes a row already on the form", { lotId: "earlier", lotCode: "EARLIER" }, true],
  ["says nothing when only the amount in stock grew", { qty: 9000 }, false],
])("shows current stock when a package is added, and %s", async (_, received, announced) => {
  const form = () => closeRun({ packages: [{ id: "extra", name: "Hazy sixtel" }] }).props;
  const shown = form().model.actuals;
  const [source, ...others] = hazyCloseFields.plan.sources;
  const sources = [{ ...source, ...received }, ...(announced ? [source] : []), ...others];
  vi.mocked(command).mockResolvedValueOnce({ outputs: [] }).mockResolvedValueOnce({ ...hazyCloseFields.plan, sources });
  action.run.mockResolvedValueOnce(true);
  await form().onAddPackage("extra");
  expect(form().model.plan.sources).toEqual(sources);
  if (announced) expect(action.setError).toHaveBeenLastCalledWith(expect.stringContaining("material stock changed"));
  else expect(action.setError).toHaveBeenLastCalledWith(null);
  expect(JSON.stringify(form().model.actuals) === JSON.stringify(shown)).toBe(!announced);
});

it("leaves the materials alone when adding a package is refused", async () => {
  vi.mocked(command).mockResolvedValueOnce({ outputs: [] });
  action.run.mockResolvedValueOnce(false);
  await closeRun({ packages: [{ id: "extra", name: "Hazy sixtel" }] }).props.onAddPackage("extra");
  expect(command).toHaveBeenCalledOnce();
  expect(closeRun().props.model.plan).toEqual(hazyCloseFields.plan);
});

it("asks for a count instead of closing when a package was added since the form opened", async () => {
  const saved = [...hazyCloseFields.outputs.map(row => ({ sku_id: row.id })), { sku_id: "extra" }];
  closeRun().props.onField("lotCode", "LOT");
  // The revision stays the same here, as it does for a package with no materials, so the packages alone show the change.
  const tray = { materialId: "tray", name: "Sixtel cap", unit: "each", lotTracked: false, qty: 0, bom: [{ skuId: "extra", qtyPerUnit: 1 }] };
  vi.mocked(command).mockResolvedValueOnce({ ...hazyCloseFields.plan, planned: [...hazyCloseFields.plan.planned, tray] }).mockResolvedValueOnce({ outputs: saved });
  closeRun().props.onSubmit();
  await vi.waitFor(() => expect(router.refresh).toHaveBeenCalledOnce());
  expect(action.setError).toHaveBeenLastCalledWith(expect.stringContaining("packages on this run changed"));
  expect(closeRun().props.model.actuals.at(-1)).toMatchObject({ materialId: "tray", used: "" });
  expect(action.run).not.toHaveBeenCalled();
});

it("closes when the run's packages are the ones the form shows, sending the finished goods bin for a material with nothing used", async () => {
  const [material] = hazyCloseFields.plan.planned;
  const plan = { ...hazyCloseFields.plan, planned: [material], sources: [] };
  const form = () => closeRun({ initialPlan: plan });
  form().props.onField("lotCode", "LOT");
  const [row] = form().props.model.actuals;
  expect(row).toMatchObject({ locationId: "", binId: "" });
  form().props.onActual(row.key, { used: "0" });
  vi.mocked(command).mockResolvedValueOnce(plan).mockResolvedValueOnce({ outputs: hazyCloseFields.outputs.map(output => ({ sku_id: output.id })) });
  form().props.onSubmit();
  await vi.waitFor(() => expect(action.run).toHaveBeenCalledWith("close_packaging_run", expect.objectContaining({
    runId: "run", actuals: [expect.objectContaining({ materialId: material.materialId, locationId: "warehouse", binId: "dry", used: 0 })],
  }), expect.any(Function)));
});

it.each([
  ["a new amount for a planned material", ([material, ...rest]: typeof hazyCloseFields.plan.planned) => [{ ...material, qty: material.qty * 2 }, ...rest]],
  ["a material newly on a planned package", (planned: typeof hazyCloseFields.plan.planned) => [...planned, { materialId: "tray", name: "Tray", unit: "each", lotTracked: false, qty: 100 }]],
  ["a planned material that is gone", (planned: typeof hazyCloseFields.plan.planned) => planned.slice(1)],
])("says the material plan changed when adding a package brings in %s", async (_, change) => {
  vi.mocked(command).mockResolvedValueOnce({ outputs: [] })
    .mockResolvedValueOnce({ ...hazyCloseFields.plan, revision: "next", planned: change(hazyCloseFields.plan.planned) });
  action.run.mockResolvedValueOnce(true);
  await closeRun({ packages: [{ id: "extra", name: "Hazy sixtel" }] }).props.onAddPackage("extra");
  expect(action.setError).toHaveBeenLastCalledWith(expect.stringContaining("material plan changed"));
});

it("does not count an untouched Add source row as nothing used", () => {
  const [material] = hazyCloseFields.plan.planned;
  const form = () => closeRun({ initialPlan: { ...hazyCloseFields.plan, planned: [material] } });
  form().props.onField("lotCode", "LOT");
  for (const row of form().props.model.actuals) form().props.onRemove(row.key);
  form().props.onAdd(material.materialId);
  expect(packagingCloseReason(form().props.model)).toContain("complete material actuals");
  form().props.onActual(form().props.model.actuals[0].key, { used: "0" });
  expect(packagingCloseReason(form().props.model)).toBeNull();
});

it("starts a package saved at 0 planned with no count and no material use, so a reopened form still asks for both", () => {
  const cap = { materialId: "cap", name: "Sixtel cap", unit: "each", lotTracked: false, qty: 0, bom: [{ skuId: "extra", qtyPerUnit: 1 }] };
  const { model } = closeRun({
    outputs: [{ id: "o", sku_id: "extra", sku_name: "Hazy sixtel", qty_planned: 0, qty_actual: null, whole: true, bbl_per_unit: 0.1 }],
    initialPlan: { ...hazyCloseFields.plan, planned: [cap], sources: [] },
  }).props;
  expect(model.outputs[0].qty).toBe("");
  expect(model.actuals).toMatchObject([{ materialId: "cap", used: "" }]);
});

it("holds Cancel run behind an unresolved close of the same run", () => {
  render(() => CancelRun({ runId: "run" }));
  // The shared target is what makes the second request on a run wait for the first (beginRecovery's exclusiveTarget).
  expect(useCommandAction).toHaveBeenLastCalledWith("run");
});

it("starts Correct counts from what is recorded and sends every count to the original bin", () => {
  const { locations, bins } = hazyCloseFields;
  const correction = () => render(() => CountCorrection({
    runId: "run", previousCorrectionId: null, bblDrawn: 2, finishedBin: { location_id: "warehouse", bin_id: "dry" }, locations, bins,
    outputs: [{ sku_id: "cases", sku_name: "Cases", qty_planned: 20, qty_actual: 20, whole: false }, { sku_id: "kegs", sku_name: "Kegs", qty_planned: 2, qty_actual: 0, whole: true }],
  }));
  expect(correction().props.model).toMatchObject({ bblDrawn: "2", choosesBin: false, outputs: [{ qty: "20", recorded: 20 }, { qty: "0", recorded: 0 }] });
  correction().props.onSubmit();
  expect(action.run).not.toHaveBeenCalled(); // No reason yet.
  correction().props.onField("reason", "Counted the pallet again");
  correction().props.onOutput("cases", "16");
  correction().props.onField("bblDrawn", "1.6");
  correction().props.onSubmit();
  expect(action.run).toHaveBeenCalledWith("correct_packaging_run_outputs", {
    runId: "run", previousCorrectionId: null, reason: "Counted the pallet again", bblDrawn: 1.6, locationId: "warehouse", binId: "dry",
    outputs: [{ skuId: "cases", qtyActual: 16 }, { skuId: "kegs", qtyActual: 0 }],
  }, expect.any(Function));
});

it("lets Correct counts choose a bin for a run that never made stock", () => {
  const { locations, bins } = hazyCloseFields;
  const correction = () => render(() => CountCorrection({
    runId: "run", previousCorrectionId: "earlier", bblDrawn: 0, finishedBin: null, locations, bins,
    outputs: [{ sku_id: "cases", sku_name: "Cases", qty_planned: 20, qty_actual: 0, whole: false }],
  }));
  expect(correction().props.model).toMatchObject({ choosesBin: true, locationId: "warehouse", binId: "dry" });
});

it("saves a reading only from its buttons: Enter in a box does nothing (#2736)", () => {
  const view = reading().props.children;
  const form = view.type(view.props) as React.ReactElement<{ onKeyDown: (event: unknown) => void }>;
  const press = (key: string, tagName: string) => {
    const preventDefault = vi.fn();
    form.props.onKeyDown({ key, target: { tagName }, preventDefault });
    return preventDefault.mock.calls.length > 0;
  };
  expect(press("Enter", "INPUT")).toBe(true);
  expect(press("Enter", "BUTTON")).toBe(false);
  expect(press("Enter", "SUMMARY")).toBe(false);
  expect(press("Tab", "INPUT")).toBe(false);
});

it("starts Change plan afresh when the plan changed elsewhere, so old barrels are not sent back (#2729)", () => {
  const key = (plannedOn: string, plannedBbl: number) => render(() => ChangePlan({ kind: "batch", id: "b1", plannedOn, plannedBbl })).key;
  expect(key("2026-12-15", 9)).not.toBe(key("2026-12-15", 6));
  expect(key("2026-12-16", 6)).not.toBe(key("2026-12-15", 6));
  expect(key("2026-12-15", 6)).toBe(key("2026-12-15", 6));
});

it("withholds a reading dated before the tank took the beer (#2735)", () => {
  const change = (field: string, value: string) => reading().props.children.props.onChange(field, value);
  change("tempF", "66"); change("observedAt", "2026-01-04T12:00:00");
  expect(reading().props.children.props.timeError).toBe("Enter a time on or after Jan 5, 2026, the day the tank took this beer.");
  change("observedAt", "2026-01-05T08:00:00");
  expect(reading().props.children.props.timeError).toBeUndefined();
});
