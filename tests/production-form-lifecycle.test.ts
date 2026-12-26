import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FormEvent } from "react";
import type * as React from "react";
import type * as CommandClient from "@/lib/commands/client";
import { BatchCompletionForm } from "@/app/(app)/cellar/batch-completion-form";
import { ReadingForm } from "@/app/(app)/cellar/[occupancyId]/reading/reading-form";
import { LossReviewForm } from "@/app/(app)/compliance/[period]/loss-review-form";
import { CloseRunForm } from "@/app/(app)/packaging/[id]/run-actions";
import { CancelRun } from "@/app/(app)/plan-actions";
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
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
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
  occupancyId: "33333333-3333-4333-8333-333333333333", identity: { vessel: "FV1" }, unit: "plato", timeZone: "UTC", roles: ["brewer"],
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
  expect(router.push).toHaveBeenCalledWith("/cellar/next/reading");
  expect(router.push).not.toHaveBeenCalledWith("/cellar");
});

it("refreshes after Save and next tank, so Back does not show the saved tank as still due", async () => {
  prepareReading();
  vi.mocked(command).mockResolvedValueOnce({});
  await reading().props.children.props.onSubmit(event(true));
  expect(router.push).toHaveBeenCalledWith("/cellar/next/reading");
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
  expect(router.push).toHaveBeenCalledWith("/cellar/next/reading");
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

it("refreshes source balances even when the packaging BOM revision is unchanged, and withholds an overspend", async () => {
  const initial = hazyCloseFields;
  const close = () => render(() => CloseRunForm({
    runId: "run", outputs: initial.outputs.map(row => ({ id: row.id, sku_id: row.id, sku_name: row.name, qty_planned: Number(row.qty), qty_actual: null, whole: false, bbl_per_unit: 0.1 })),
    locations: initial.locations, bins: initial.bins, today: initial.packagedOn, initialPlan: initial.plan,
  }));
  close().props.onField("lotCode", "LOT");
  const response = Promise.withResolvers<unknown>();
  vi.mocked(command).mockReturnValueOnce(response.promise);
  const submit = close().props.onSubmit;
  submit(); submit();
  expect(command).toHaveBeenCalledOnce();
  response.resolve({ ...initial.plan, sources: initial.plan.sources.map(source => ({ ...source, qty: 0 })) });
  await response.promise;
  await Promise.resolve();
  expect(action.run).not.toHaveBeenCalled();
  expect(close().props.model.plan.sources.every((source: { qty: number }) => source.qty === 0)).toBe(true);
  expect(action.setError).toHaveBeenCalledWith("The available material stock changed. Check the current sources and actuals, then close again.");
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
  });
});

it("lets Correct counts choose a bin for a run that never made stock", () => {
  const { locations, bins } = hazyCloseFields;
  const correction = () => render(() => CountCorrection({
    runId: "run", previousCorrectionId: "earlier", bblDrawn: 0, finishedBin: null, locations, bins,
    outputs: [{ sku_id: "cases", sku_name: "Cases", qty_planned: 20, qty_actual: 0, whole: false }],
  }));
  expect(correction().props.model).toMatchObject({ choosesBin: true, locationId: "warehouse", binId: "dry" });
});
