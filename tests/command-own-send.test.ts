// tests/command-own-send.test.ts — A targeted action reports an earlier unresolved request only when one is
// saved: not before storage has been read (first paint), and not for its own first send.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
const effects = vi.hoisted(() => [] as (() => (() => void) | void)[]);
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useEffect: (effect: () => (() => void) | void) => effects.push(effect) }));
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const context = vi.hoisted(() => ({ actorId: "actor", breweryId: "brewery" }));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => context.breweryId, useCommandContext: () => context }));
import { useCommandAction, type CommandAction } from "@/lib/commands/use-command-form";
import { beginRecovery, discardRecovery, readRecoveries } from "@/lib/commands/recovery";
import { RouteForm } from "@/app/(app)/routes/route-form";
import { TransferActions } from "@/app/(app)/transfers/[id]/transfer-actions";
import { RefusedReturnForm } from "@/app/(app)/work/deliveries/[id]/return/return-form";
import { TaproomCountForm } from "@/app/(app)/taproom/count-form";
import { toTransferDetailViewProps } from "@/lib/mgr/transfer-detail-view";
import { transferDetailSubmitted } from "./fixtures/transfers";

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
  vi.stubGlobal("location", { pathname: "/materials" });
  vi.stubGlobal("fetch", vi.fn(async () => ({ status: 200, json: async () => ({ ok: true, data: {} }) })));
});
afterEach(() => { effects.length = 0; router.refresh.mockReset(); vi.unstubAllGlobals(); });

function mount(target: string) {
  let action!: CommandAction;
  function Harness() { action = useCommandAction(target); return null; }
  renderToStaticMarkup(createElement(Harness));
  const cleanup = effects[0]();
  return { action, cleanup };
}

it("keeps refresh: false for a targeted action's own successful send", async () => {
  const { action, cleanup } = mount("bin");
  expect(await action.run("record_material_count", { binId: "bin" }, undefined, { refresh: false })).toBe(true);
  expect(router.refresh).not.toHaveBeenCalled();
  cleanup?.();
});

it("does not refresh away the message when the server refuses a targeted action's own send", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ status: 400, json: async () => ({ ok: false, error: "kegs must be whole", code: "bad_request" }) })));
  const { action, cleanup } = mount("stop");
  expect(await action.run("confirm_delivery", { deliveryId: "stop" })).toBe(false);
  expect(router.refresh).not.toHaveBeenCalled();
  expect(readRecoveries(sessionStorage, context)).toEqual([]);
  cleanup?.();
});

it("ignores a double tap, but says a changed request was not sent", async () => {
  let answer!: () => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise(resolve => { answer = () => resolve({ status: 200, json: async () => ({ ok: true, data: {} }) }); })));
  const { action, cleanup } = mount("route");
  const failed = vi.fn();
  const first = action.run("save_route", { name: "North" });
  expect(await action.run("save_route", { name: "North" }, undefined, { onFailure: failed })).toBe(false);
  expect(failed).not.toHaveBeenCalled();
  expect(await action.run("save_route", { name: "South" }, undefined, { onFailure: failed })).toBe(false);
  expect(failed).toHaveBeenCalledWith(expect.objectContaining({ message: "This request is still being sent. Wait for its outcome." }));
  answer();
  expect(await first).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(1);
  cleanup?.();
});

it("still refreshes when an earlier saved request for the target, and only that target, is resolved elsewhere", () => {
  const other = beginRecovery(sessionStorage, context, "/materials", "record_material_count", { binId: "other" }, { target: "other" });
  const saved = beginRecovery(sessionStorage, context, "/materials", "record_material_count", { binId: "bin" }, { target: "bin" });
  const { cleanup } = mount("bin");
  discardRecovery(sessionStorage, context, other.attempt.requestId);
  expect(router.refresh).not.toHaveBeenCalled();
  discardRecovery(sessionStorage, context, saved.attempt.requestId);
  expect(router.refresh).toHaveBeenCalledTimes(1);
  cleanup?.();
});

// Effects are collected, not run, so each form is drawn as on first paint: storage unread, pending undefined.
it.each([
  ["route", () => createElement(RouteForm, { route: null, candidates: [{ id: "sh-1", label: "ORD-0001 · Ridgeline", detail: "1 keg", kind: "shipment" as const }], drivers: [], today: "2026-10-27" })],
  ["transfer", () => createElement(TransferActions, { model: toTransferDetailViewProps({ ...transferDetailSubmitted, roles: ["warehouse"] }), transferId: "transfer", status: "submitted", onRoute: false, lines: [], stock: [] })],
  ["refused return", () => createElement(RefusedReturnForm, { deliveryId: "stop", routeId: "route", model: { title: "Check in", locationId: "warehouse", locations: [], bins: [], lines: [] } })],
])("does not announce an earlier %s request before storage has been read", (_name, form) => {
  expect(renderToStaticMarkup(form())).not.toContain("Retry saved request");
});

it("draws the taproom count worksheet on first paint", () => {
  const snapshot = { location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [{ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Actual keg", brand_id: "brand", brand_name: "Actual brand", bbl_per_unit: 0.5, lot_id: null, qty_before: 3 }] };
  const html = renderToStaticMarkup(createElement(TaproomCountForm, { breweryId: "brewery", timeZone: "America/New_York", snapshot, projection: null as never /* countDraftFromSnapshot draws without one */, lotLabels: {}, roles: ["taproom"] }));
  expect(html).toContain("Actual keg");
});
