// tests/taproom-count-form.test.ts — the weekly count form keeps typed counts when stock changes under it
// and through a reload. Hooks run on plain slots, so the form is called like a function, without a DOM.
import { beforeEach, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0, effects: [] as (() => void)[], changed: false }));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useState: (initial: unknown) => {
    const slot = hooks.at++;
    if (!(slot in hooks.slots)) hooks.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [hooks.slots[slot], (next: unknown) => { hooks.slots[slot] = typeof next === "function" ? next(hooks.slots[slot]) : next; hooks.changed = true; }];
  },
  useEffect: (effect: () => void, deps: unknown[]) => {
    const slot = hooks.at++;
    if (JSON.stringify(hooks.slots[slot]) !== JSON.stringify(deps)) { hooks.slots[slot] = deps; hooks.effects.push(effect); }
  },
}));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
type Failure = { kind: "unknown"; status: number; message: string };
const action = vi.hoisted(() => ({ busy: false, error: null as string | null, failure: null as Failure | null, sent: [] as string[] }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ ...action, pending: null, setError: (error: string | null) => { action.error = error; },
  run: async (_name: string, _input: unknown, onSuccess: (data: unknown) => void, options: { requestId: string; onFailure: (failure: Failure) => void }) => {
    action.sent.push(options.requestId);
    if (action.failure) { options.onFailure(action.failure); return false; }
    onSuccess({ id: "saved" }); return true;
  } }) }));
import { TaproomCountCorrection, TaproomCountForm } from "@/app/(app)/taproom/count-form";
import type { TaproomCorrectionState, TaproomCountState } from "@/lib/mgr/taproom-count-state";

const line = (lot: string, qty: number) => ({ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Keg", brand_id: "beer", brand_name: "Beer", bbl_per_unit: .5, lot_id: lot, qty_before: qty });
const snapshot = (revision: string, ...lines: ReturnType<typeof line>[]) => ({ location_id: "bar", counted_on: "2026-12-24", prior_count: null, revision, lines });
type Submit = (event: { preventDefault: () => void }) => Promise<void>;
type ViewProps = { state: TaproomCountState; onQuantity: (key: string, value: string) => void; onSubmit: Submit };

/** Draws the form until no state changes, as React would. */
function settle<Props>(render: () => unknown) {
  let view: ReactElement<Props>;
  do {
    hooks.at = 0; hooks.changed = false; hooks.effects = [];
    view = render() as ReactElement<Props>;
    if (!hooks.changed) hooks.effects.forEach(effect => effect());
  } while (hooks.changed);
  return view.props;
}
const draw = (shown: ReturnType<typeof snapshot>) => settle<ViewProps>(() => TaproomCountForm({ breweryId: "brewery", timeZone: "UTC", snapshot: shown, projection: null as never, lotLabels: {}, roles: ["taproom"] }));
const reload = () => { hooks.slots = []; };
const quantities = (view: ReturnType<typeof draw>) => view.state.draft.lines.map(item => item.quantity);

let tab: Map<string, string>;
beforeEach(() => {
  reload(); tab = new Map(); action.busy = false; action.error = null; action.failure = null; action.sent = [];
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => { tab.set(k, v); }, removeItem: (k: string) => { tab.delete(k); } });
  return () => { vi.unstubAllGlobals(); };
});

it("keeps the counts whose recorded stock is unchanged when the page brings new stock", () => {
  const before = snapshot("one", line("a", 4), line("b", 2));
  for (const [index, value] of ["3", "2"].entries()) { const view = draw(before); view.onQuantity(view.state.draft.lines[index].key, value); }
  expect(quantities(draw(before))).toEqual(["3", "2"]);
  const view = draw(snapshot("two", line("a", 4), line("b", 5)));
  expect(view.state.draft.revision).toBe("two");
  expect(quantities(view)).toEqual(["3", ""]);
});

it("leaves a count alone while it is being sent, then moves to the new stock", () => {
  draw(snapshot("one", line("a", 4)));
  action.busy = true;
  expect(draw(snapshot("two", line("a", 5))).state.draft.revision).toBe("one");
  action.busy = false;
  expect(draw(snapshot("two", line("a", 5))).state.draft.revision).toBe("two");
});

it("says why a count was refused when new stock arrived while it was being sent", () => {
  draw(snapshot("one", line("a", 4)));
  action.error = "stock or prior count changed";
  const view = draw(snapshot("two", line("a", 5)));
  expect(view.state.attempt).toEqual({ kind: "error", message: "stock or prior count changed" });
  view.onQuantity(view.state.draft.lines[0].key, "5");
  expect(draw(snapshot("two", line("a", 5))).state.attempt).toEqual({ kind: "idle" });
});

it("moves to a new day even when stock is unchanged, and says so when that clears counts", () => {
  const today = snapshot("one", line("a", 4)), tomorrow = { ...today, counted_on: "2026-12-25" };
  draw(today);
  expect(draw(tomorrow).state).toMatchObject({ attempt: { kind: "idle" }, draft: { countedOn: "2026-12-25" } });
  reload();
  const view = draw(today);
  view.onQuantity(view.state.draft.lines[0].key, "4");
  const moved = draw(tomorrow);
  expect(quantities(moved)).toEqual([""]);
  expect(moved.state.cleared).toBe(true);
  reload();
  expect(draw(tomorrow).state.cleared).toBe(true);
});

it("says which counts to redo, not the old refusal, once new stock clears one", () => {
  const before = snapshot("one", line("a", 4), line("b", 2));
  for (const [index, value] of ["3", "2"].entries()) { const view = draw(before); view.onQuantity(view.state.draft.lines[index].key, value); }
  action.error = "stock or prior count changed";
  expect(draw(snapshot("two", line("a", 4), line("b", 5))).state).toMatchObject({ attempt: { kind: "idle" }, cleared: true });
});

it("keeps the notice through a second refresh, and gives none once that day's count is saved", () => {
  const first = snapshot("one", line("a", 4));
  const view = draw(first);
  view.onQuantity(view.state.draft.lines[0].key, "3");
  draw(snapshot("two", line("a", 5)));
  expect(draw(snapshot("three", line("a", 6))).state.cleared).toBe(true);
  // Saved from the unresolved-request banner, which leaves the kept copy in the tab.
  reload();
  const saved = { ...snapshot("four", line("a", 3)), counted_on: "2026-12-31", prior_count: { id: "saved", counted_on: "2026-12-24" } };
  expect(draw(saved as never).state.cleared).toBe(false);
});

it("gives the counts back after a reload, and drops them once the count is saved", async () => {
  const stock = snapshot("one", line("a", 4));
  const first = draw(stock);
  first.onQuantity(first.state.draft.lines[0].key, "3");
  reload();
  const again = draw(stock);
  expect(quantities(again)).toEqual(["3"]);
  await again.onSubmit({ preventDefault: () => {} });
  expect(router.push).toHaveBeenCalledWith("/taproom?location=bar&count=saved");
  expect(tab.size).toBe(0);
});

it("opens a blank worksheet when the kept count cannot be read", () => {
  tab.set("mgr:weekly-count:actor:brewery:bar", "not-json");
  expect(quantities(draw(snapshot("one", line("a", 4))))).toEqual([""]);
});

it("keeps the counts, the request ID and the server's reference when a save fails on the server", async () => {
  const stock = snapshot("one", line("a", 4));
  const view = draw(stock);
  view.onQuantity(view.state.draft.lines[0].key, "3");
  action.failure = { kind: "unknown", status: 500, message: "database error. Reference: ref-1" };
  await draw(stock).onSubmit({ preventDefault: () => {} });
  const failed = draw(stock);
  expect(quantities(failed)).toEqual(["3"]);
  expect(failed.state.attempt).toMatchObject({ kind: "unknown", message: "database error. Reference: ref-1" });
  action.failure = null;
  await failed.onSubmit({ preventDefault: () => {} });
  expect(action.sent).toHaveLength(2);
  expect(action.sent[1]).toBe(action.sent[0]);
});

// useCommandAction words a refused retry so it does not read as proof that the first save failed.
const refusedRetry = "The original result is still unknown. Check the record before starting over. stock changed";

it("says a count's original result is still unknown when its unchanged retry is refused", async () => {
  const stock = snapshot("one", line("a", 4));
  const view = draw(stock);
  view.onQuantity(view.state.draft.lines[0].key, "3");
  action.failure = { kind: "unknown", status: 409, message: "stock changed" };
  await draw(stock).onSubmit({ preventDefault: () => {} });
  action.error = refusedRetry;
  expect(draw(stock).state.attempt).toMatchObject({ kind: "unknown", requestId: action.sent[0], message: refusedRetry });
});

it("says a correction's original result is still unknown when its unchanged retry is refused", async () => {
  const lines = [{ id: "saved-line", lot_id: null, qty_before: 7, qty_counted: 3 }];
  const correction = () => settle<{ state: TaproomCorrectionState; onQuantity: (id: string, value: string) => void; onReason: (reason: string) => void; onSubmit: Submit }>(
    () => TaproomCountCorrection({ locationId: "bar", countId: "saved", lines: lines as never }));
  correction().onQuantity("saved-line", "2");
  correction().onReason("Miscounted");
  action.failure = { kind: "unknown", status: 409, message: "stock changed" };
  await correction().onSubmit({ preventDefault: () => {} });
  action.error = refusedRetry;
  expect(correction().state.attempt).toMatchObject({ kind: "unknown", requestId: action.sent[0], message: refusedRetry });
});
