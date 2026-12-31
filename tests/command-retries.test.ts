// tests/command-retries.test.ts — Shared command transport retains failed submission identity and resets new intent.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
let renderedContext = { actorId: "actor-a", breweryId: "brewery-a" };
vi.mock("@/lib/brewery-provider", () => ({
  useBrewery: () => renderedContext.breweryId,
  useCommandContext: () => renderedContext,
}));
import { useCommandAction, useCommandForm, type CommandAction } from "@/lib/commands/use-command-form";
import { CommandRecovery } from "@/components/mgr/command-recovery";
import { brandDraftKey } from "@/lib/mgr/brand-draft";
import { beginRecovery, inFlightRequests, readRecoveries, RECORD_FIELD } from "@/lib/commands/recovery";
import { getCommandDefinition } from "@/lib/commands/registry";
import "@/lib/commands/all";
import { z } from "zod";
import { useExactCommand } from "@/components/mgr/views/pos-controls";
import { readFileSync } from "node:fs";
import { command, COMMAND_DATA_CHANGED } from "@/lib/commands/client";
import { submitEvent } from "./helpers";
import { deliveryDraftKey } from "@/lib/mgr/confirm-delivery-view";
let retrySaved: (id: string) => Promise<void>;
let discardSaved: (id: string) => void;
vi.mock("@/components/mgr/views/command-recovery", () => ({
  CommandRecoveryView: (props: { onRetry: typeof retrySaved; onDiscard: typeof discardSaved }) => { retrySaved = props.onRetry; discardSaved = props.onDiscard; return null; },
}));
beforeEach(() => {
  renderedContext = { actorId: "actor-a", breweryId: "brewery-a" };
  const values = new Map<string, string>();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
  vi.stubGlobal("location", { pathname: "/test-form" });
});
afterEach(() => vi.unstubAllGlobals());

it("retains a failed submission ID and rendered context, blocks changed intent, and resets after success", async () => {
  const requests: { requestId: string; expectedContext: unknown }[] = [];
  let fail = true;
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    requests.push(JSON.parse(init.body));
    if (fail) throw new Error("network failed after commit");
    return { status: 200, json: async () => ({ ok: true, data: { ok: true } }) };
  }));
  let action: ReturnType<typeof useCommandAction>;
  function Harness() { action = useCommandAction(); return null; }
  renderToStaticMarkup(createElement(Harness));
  await action!.run("set_brewery_quiet_hours", { start: "21:00" });
  renderedContext = { actorId: "actor-b", breweryId: "brewery-b" };
  await action!.run("set_brewery_quiet_hours", { start: "21:00" });
  await action!.run("set_brewery_quiet_hours", { start: "22:00" });
  expect(requests[0].requestId).toBe(requests[1].requestId);
  expect(requests[0].expectedContext).toEqual({ actorId: "actor-a", breweryId: "brewery-a" });
  expect(requests[1].expectedContext).toEqual(requests[0].expectedContext);
  expect(requests).toHaveLength(2); // Edited intent must not issue another write while the outcome is unknown.
  fail = false;
  await action!.run("set_brewery_quiet_hours", { start: "21:00" });
  await action!.run("set_brewery_quiet_hours", { start: "22:00" });
  expect(requests[2].requestId).toBe(requests[1].requestId);
  expect(requests[3].requestId).not.toBe(requests[2].requestId);
  await command("brewery-a", "unchanged_three_argument_caller", {});
  expect(requests[4].requestId).toMatch(/^[0-9a-f-]{36}$/);
  renderedContext = { actorId: "actor-a", breweryId: "brewery-a" };
});

it("only hands a committed result to the form receipt after success, including exact retry", async () => {
  const receipt = { id: "movement-id", bbl: 0.129, bin_id: "bin-id", dest_state: "PA" };
  let fail = true;
  const ids: string[] = [], received: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    ids.push(JSON.parse(init.body).requestId);
    if (fail) throw new Error("response lost");
    return { status: 200, json: async () => ({ ok: true, data: receipt }) };
  }));
  let form: ReturnType<typeof useCommandForm>;
  function Harness() { form = useCommandForm("record_movement", { build: () => ({ qty: 2 }), reset: vi.fn(), onSuccess: data => received.push(data) }); return null; }
  renderToStaticMarkup(createElement(Harness));
  await form!.submit(submitEvent().event);
  expect(received).toEqual([]);
  fail = false;
  await form!.submit(submitEvent().event);
  expect(ids[0]).toBe(ids[1]);
  expect(received).toEqual([receipt]);
});

it("replays a saved chat movement with its original provenance after the proposal unmounts", async () => {
  const previewToken = "11111111-1111-4111-8111-111111111111";
  const provenance = { origin: "chat" as const, conversationId: "conversation", previewToken };
  const saved = beginRecovery(sessionStorage, renderedContext, "/inventory", "record_movement", { qty: 2 }, { requestId: previewToken, provenance }).attempt;
  vi.stubGlobal("location", { pathname: "/inventory", reload: vi.fn() });
  const fetch = vi.fn(async (_url, init) => {
    expect(JSON.parse(init.body)).toMatchObject({ requestId: previewToken, input: saved.input, ...provenance });
    return { status: 200, json: async () => ({ ok: true, data: { id: "original" } }) };
  });
  vi.stubGlobal("fetch", fetch);
  renderToStaticMarkup(createElement(CommandRecovery));
  await retrySaved(previewToken);
  expect(fetch).toHaveBeenCalledOnce();
  expect(readRecoveries(sessionStorage, renderedContext)).toEqual([]);
});

it("does not send a competing sheet action in the same render as submit", async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const fetch = vi.fn(async () => { await promise; return { status: 200, json: async () => ({ ok: true, data: {} }) }; });
  vi.stubGlobal("fetch", fetch);
  let form!: { submit: (event: React.FormEvent) => Promise<void>; run: CommandAction["run"] };
  function Harness() { form = useCommandForm("update_bin", { build: () => ({ name: "New name" }), reset: vi.fn() }); return null; }
  renderToStaticMarkup(createElement(Harness));
  const saving = form.submit(submitEvent().event);
  expect(await form.run("delete_bin", { binId: "bin" })).toBe(false);
  resolve();
  await saving;
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("retains recovery when an error HTTP status carries a contradictory success envelope", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ status: 502, json: async () => ({ ok: true, data: { id: "unconfirmed" } }) })));
  const changed = vi.fn();
  window.addEventListener(COMMAND_DATA_CHANGED, changed);
  const success = vi.fn();
  let action!: CommandAction;
  function Harness() { action = useCommandAction(); return null; }
  renderToStaticMarkup(createElement(Harness));
  expect(await action.run("create_order", {}, success)).toBe(false);
  expect(success).not.toHaveBeenCalled();
  expect(readRecoveries(sessionStorage, renderedContext).map(row => row.name)).toEqual(["create_order"]);
  expect(changed).toHaveBeenCalledOnce();
});

it("retains and reports a rejected request when storage cleanup fails instead of rejecting the action promise", async () => {
  const removeItem = sessionStorage.removeItem;
  sessionStorage.removeItem = () => { throw new Error("Recovery storage is unavailable"); };
  vi.stubGlobal("fetch", vi.fn(async () => ({ status: 400, json: async () => ({ ok: false, error: { message: "Refused" } }) })));
  let action!: CommandAction;
  function Harness() { action = useCommandAction(); return null; }
  renderToStaticMarkup(createElement(Harness));
  try {
    await expect(action.run("create_order", {})).resolves.toBe(false);
    expect(readRecoveries(sessionStorage, renderedContext).map(row => row.name)).toEqual(["create_order"]);
  } finally { sessionStorage.removeItem = removeItem; }
});

it("does not let stale global controls retry or discard a screen-owned saved request", async () => {
  const saved = beginRecovery(sessionStorage, renderedContext, "/settings/import", "import_csv", { rows: [] }, { owner: { id: "import", data: [] } }).attempt;
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  renderToStaticMarkup(createElement(CommandRecovery));
  await retrySaved(saved.requestId);
  discardSaved(saved.requestId);
  expect(fetch).not.toHaveBeenCalled();
  expect(readRecoveries(sessionStorage, renderedContext)).toEqual([saved]);
});

it("keeps a sheet's submit from reaching an enclosing page form", async () => {
  // A sheet is a form in a dialog portal; React bubbles its submit through the tree.
  vi.stubGlobal("fetch", vi.fn(async () => ({ status: 200, json: async () => ({ ok: true, data: {} }) })));
  let form: ReturnType<typeof useCommandForm>;
  function Harness() { form = useCommandForm("record_movement", { build: () => ({}), reset: vi.fn() }); return null; }
  renderToStaticMarkup(createElement(Harness));
  const { event, seen } = submitEvent();
  await form!.submit(event);
  expect(seen).toEqual({ prevented: true, stopped: true });
});

it("ignores a close while its command is in flight, so the fields and a refusal survive", async () => {
  let respond!: (status: number) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise(resolve => {
    respond = status => resolve({ status, json: async () => (status === 200 ? { ok: true, data: {} } : { ok: false, error: { message: "in use" } }) });
  })));
  const reset = vi.fn();
  let form: ReturnType<typeof useCommandForm>;
  function Harness() { form = useCommandForm("update_bin", { build: () => ({}), reset }); return null; }
  renderToStaticMarkup(createElement(Harness));
  const refused = form!.submit(submitEvent().event);
  form!.setOpen(false);
  expect(reset).not.toHaveBeenCalled();
  respond(400);
  await refused;
  // A refusal leaves the sheet open; now the user may close it.
  expect(reset).not.toHaveBeenCalled();
  form!.setOpen(false);
  expect(reset).toHaveBeenCalledTimes(1);
  // A secondary verb's own success callback may still close the sheet.
  const removed = form!.run("delete_bin", {}, () => form!.setOpen(false));
  form!.setOpen(false);
  expect(reset).toHaveBeenCalledTimes(1);
  respond(200);
  await removed;
  expect(reset).toHaveBeenCalledTimes(2);
});

it("runs a sheet's secondary action (Remove, Delete, Clear) through the form's one error slot (#447)", async () => {
  const names: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    names.push(JSON.parse(init.body).name);
    return { status: 400, json: async () => ({ ok: false, error: { message: "in use" } }) };
  }));
  let form: ReturnType<typeof useCommandForm>;
  function Harness() { form = useCommandForm("update_bin", { build: () => ({}), reset: vi.fn() }); return null; }
  renderToStaticMarkup(createElement(Harness));
  expect(await form!.run("delete_bin", { binId: "b" })).toBe(false);
  expect(names).toEqual(["delete_bin"]);
});

it("clears every sheet error on close: secondary actions share the form's slot, bespoke state resets (#447)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = (p: string) => readFileSync(new URL(`../app/(app)/${p}`, import.meta.url), "utf8");
  // pricing/price-cell-form.tsx is an inline field, not a sheet: it has no close to clear on.
  for (const p of ["locations/bin-form.tsx", "pricing/group-form.tsx", "settings/team/member-form.tsx"]) {
    expect(src(p), p).not.toContain("useCommandAction(");
    expect(src(p), p).toContain("form.run(");
  }
  expect(src("settings/team/invite-form.tsx")).toMatch(/if \(next\) \{[^}]*\} else action\.setError\(null\)/);
});

it("persists a dropped response before fetch, survives reload and auth rejection, and replays the frozen input", async () => {
  const values = new Map<string, string>();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) });
  vi.stubGlobal("location", { pathname: "/inventory" });
  const requests: { requestId: string; input: unknown }[] = [];
  let response: "dropped" | "denied" | "ok" = "dropped";
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    expect(values.size).toBe(1);
    requests.push(JSON.parse(init.body));
    if (response === "dropped") throw new Error("committed, response lost");
    if (response === "denied") return { status: 403, json: async () => ({ ok: false, error: { message: "membership changed" } }) };
    return { status: 200, json: async () => ({ ok: true, data: { id: "original" } }) };
  }));
  let action: ReturnType<typeof useCommandAction>;
  function Harness() { action = useCommandAction(); return null; }
  renderToStaticMarkup(createElement(Harness));
  await action!.run("record_movement", { qty: 2, note: "original" });
  renderToStaticMarkup(createElement(Harness)); // Reload: no retained hook refs.
  expect(await action!.run("record_movement", { qty: 3, note: "edited" })).toBe(false);
  expect(requests).toHaveLength(1);
  response = "denied";
  location.pathname = "/another-entry"; // Same operation from a sibling entry point.
  renderToStaticMarkup(createElement(Harness));
  await action!.run("record_movement", { qty: 2, note: "original" });
  expect(values.size).toBe(1);
  response = "ok";
  await action!.run("record_movement", { qty: 2, note: "original" });
  expect(requests.map(row => row.requestId)).toEqual(Array(3).fill(requests[0].requestId));
  expect(requests.map(row => row.input)).toEqual(Array(3).fill({ qty: 2, note: "original" }));
  expect(values.size).toBe(0);
});

it("does not replay a request while the original response is still pending", async () => {
  const { promise: response, resolve: finish } = Promise.withResolvers<void>();
  const fetch = vi.fn(async () => {
    await response;
    return { status: 200, json: async () => ({ ok: true, data: {} }) };
  });
  vi.stubGlobal("fetch", fetch);
  let action!: CommandAction;
  function Harness() { action = useCommandAction(); return createElement(CommandRecovery); }
  renderToStaticMarkup(createElement(Harness));
  const send = action.run("submit_order", { orderId: "order" });
  const [saved] = readRecoveries(sessionStorage, renderedContext);
  const staleRetry = retrySaved(saved.requestId);
  finish();
  await Promise.all([send, staleRetry]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(readRecoveries(sessionStorage, renderedContext)).toEqual([]);
});
it.each(["confirm_delivery", "leave_delivery_for_later"])("drops only the recovered stop's draft after %s succeeds", async name => {
  const key = (id: string) => deliveryDraftKey(renderedContext, id);
  sessionStorage.setItem(key("dock"), "saved");
  sessionStorage.setItem(key("annex"), "unsent");
  const { attempt } = beginRecovery(sessionStorage, renderedContext, "/routes", name, { deliveryId: "dock" }, { target: "dock" });
  vi.stubGlobal("location", { pathname: "/routes", reload: vi.fn() });
  vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ status: 200, json: async () => ({ ok: true, data: {} }) }));
  renderToStaticMarkup(createElement(CommandRecovery));
  await retrySaved(attempt.requestId);
  expect(sessionStorage.getItem(key("dock"))).toBe("saved");
  await retrySaved(attempt.requestId);
  expect(sessionStorage.getItem(key("dock"))).toBeNull();
  expect(sessionStorage.getItem(key("annex"))).toBe("unsent");
});

it.each(["Moonrise", "Newer beer"])("clears only the matching new-brand draft after a successful retry, with %s in this tab", async name => {
  const key = brandDraftKey(renderedContext);
  const draft = JSON.stringify({ name, alias: "", style: "", abv: "5.00", description: "", category: "", priceGroupId: "", hops: "" });
  sessionStorage.setItem(key, draft);
  const saved = beginRecovery(sessionStorage, renderedContext, "/catalog/brands/new", "upsert_brand", { name: "Moonrise", abv: 5 }).attempt;
  const reload = vi.fn();
  vi.stubGlobal("location", { pathname: "/catalog", reload });
  vi.stubGlobal("fetch", vi.fn(async () => ({ status: 200, json: async () => ({ ok: true, data: { id: "saved-brand" } }) })));
  renderToStaticMarkup(createElement(CommandRecovery));
  await retrySaved(saved.requestId);
  expect(reload).toHaveBeenCalledOnce();
  expect(sessionStorage.getItem(key)).toBe(name === "Moonrise" ? null : draft);
});

it("reloads after global recovery so mounted forms cannot resubmit stale fields", async () => {
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => values.set(k, v), removeItem: (k: string) => values.delete(k) };
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("sessionStorage", storage);
  const reload = vi.fn(() => expect(values.size).toBe(0));
  vi.stubGlobal("location", { pathname: "/orders", reload });
  const saved = beginRecovery(storage, renderedContext, "/orders", "create_order", { note: "original" }).attempt;
  const fetch = vi.fn(async (_url, init) => {
    expect(JSON.parse(init.body)).toMatchObject({ requestId: saved.requestId, input: { note: "original" } });
    return { status: 200, json: async () => ({ ok: true, data: { id: "existing-order" } }) };
  });
  vi.stubGlobal("fetch", fetch);
  renderToStaticMarkup(createElement(CommandRecovery));
  await retrySaved(saved.requestId);
  expect(reload).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([200, 403])("isolates concurrent commands on one page when the second returns %s", async (status) => {
  const requests: { name: string; requestId: string }[] = [];
  let releaseCatalog!: () => void;
  const catalogPending = new Promise<void>(resolve => { releaseCatalog = resolve; });
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    const request = JSON.parse(init.body);
    requests.push(request);
    if (request.name === "sync_square_catalog") await catalogPending;
    if (request.name === "sync_square_sales" && status === 403) return { status, json: async () => ({ ok: false, error: { message: "Sales access denied" } }) };
    return { status: 200, json: async () => ({ ok: true, data: {} }) };
  }));
  let catalog!: ReturnType<typeof useCommandAction>, sales!: ReturnType<typeof useCommandAction>;
  function Harness() { catalog = useCommandAction(); sales = useCommandAction(); return null; }
  renderToStaticMarkup(createElement(Harness));
  const inFlight = catalog.run("sync_square_catalog", {});
  try {
    expect(await sales.run("sync_square_sales", {})).toBe(status === 200);
    expect(requests.map(request => request.name)).toEqual(["sync_square_catalog", "sync_square_sales"]);
    expect(new Set(requests.map(request => request.requestId)).size).toBe(2);
    // The independent result must not remove the catalog's still-pending recovery.
    expect(readRecoveries(sessionStorage, renderedContext).map(attempt => attempt.name)).toEqual(["sync_square_catalog"]);
    renderToStaticMarkup(createElement(Harness)); // Reload while catalog is still in flight.
    expect(await catalog.run("sync_square_catalog", { changed: true })).toBe(false);
    expect(requests).toHaveLength(2);
  } finally {
    releaseCatalog();
    await inFlight;
  }
  expect(readRecoveries(sessionStorage, renderedContext)).toEqual([]);
});

it("keeps an unknown outcome on one targeted row from blocking the same command on another row (#615)", async () => {
  const requests: { requestId: string; input: { invoiceId: string } }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    const request = JSON.parse(init.body);
    requests.push(request);
    if (request.input.invoiceId === "invoice-a") throw new Error("response lost");
    return { status: 422, json: async () => ({ ok: false, error: { message: "customer not mapped" } }) };
  }));
  let action!: ReturnType<typeof useCommandAction>;
  function Harness() { action = useCommandAction(); return null; }
  renderToStaticMarkup(createElement(Harness));
  expect(await action.run("push_invoice_to_qbo", { invoiceId: "invoice-a" }, undefined, { target: "invoice-a" })).toBe(false);
  expect(await action.run("push_invoice_to_qbo", { invoiceId: "invoice-b" }, undefined, { target: "invoice-b" })).toBe(false);
  expect(requests.map(request => request.input.invoiceId)).toEqual(["invoice-a", "invoice-b"]);
  expect(requests[1].requestId).not.toBe(requests[0].requestId);
  // B's definitive rejection clears B only; A's unknown outcome stays saved.
  expect(readRecoveries(sessionStorage, renderedContext).map(attempt => attempt.input)).toEqual([{ invoiceId: "invoice-a" }]);
  expect(await action.run("push_invoice_to_qbo", { invoiceId: "invoice-a", memo: "edited" }, undefined, { target: "invoice-a" })).toBe(false);
  expect(requests).toHaveLength(2);
});

// #2699: the shared key names the record, so these callers pass no target.
it("keeps a lost answer on one order from blocking the same action on another order (#2699)", async () => {
  const requests: { requestId: string; input: { orderId: string } }[] = [];
  let online = false;
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    requests.push(JSON.parse(init.body));
    if (!online) throw new Error("response lost");
    return { status: 200, json: async () => ({ ok: true, data: {} }) };
  }));
  let action!: ReturnType<typeof useCommandAction>;
  function Harness() { action = useCommandAction(); return null; }
  const load = () => renderToStaticMarkup(createElement(Harness));
  const pick = (orderId: string, qty: number) => ({ orderId, picks: [{ lineId: `${orderId}-line`, qty }] });
  load();
  expect(await action.run("record_pick", pick("a", 2))).toBe(false);
  online = true;
  load(); // A reload: only sessionStorage survives.
  expect(await action.run("record_pick", pick("b", 5))).toBe(true);
  expect(readRecoveries(sessionStorage, renderedContext).map(saved => saved.input)).toEqual([pick("a", 2)]);
  // The first order's request still guards that order.
  expect(await action.run("record_pick", pick("a", 3))).toBe(false);
  expect(requests).toHaveLength(2);
  expect(await action.run("record_pick", pick("a", 2))).toBe(true);
  expect(requests[2].requestId).toBe(requests[0].requestId);
  expect(readRecoveries(sessionStorage, renderedContext)).toEqual([]);
});

it("replays the original request from the panel while another order's request waits (#2699)", async () => {
  const sent: string[] = [];
  vi.stubGlobal("location", { pathname: "/orders", reload: vi.fn() });
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => { sent.push(JSON.parse(init.body).requestId); return { status: 200, json: async () => ({ ok: true, data: {} }) }; }));
  const [a, b] = ["a", "b"].map(orderId => beginRecovery(sessionStorage, renderedContext, `/orders/${orderId}/ship`, "ship_order", { orderId }).attempt);
  renderToStaticMarkup(createElement(CommandRecovery));
  await retrySaved(a.requestId);
  expect(sent).toEqual([a.requestId]);
  expect(readRecoveries(sessionStorage, renderedContext)).toEqual([b]);
});

it("does not let a lost Start run lock Close run, which shares one lock per run (#2699)", async () => {
  const sent: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => { sent.push(JSON.parse(init.body).name); throw new Error("response lost"); }));
  let start!: ReturnType<typeof useCommandAction>, close!: ReturnType<typeof useCommandAction>;
  function Harness() { start = useCommandAction(); close = useCommandAction("run"); return null; }
  renderToStaticMarkup(createElement(Harness));
  await start.run("update_packaging_run", { runId: "run", startedAt: "2026-12-29T12:00:00Z" });
  await close.run("close_packaging_run", { runId: "run" });
  expect(sent).toEqual(["update_packaging_run", "close_packaging_run"]);
});

it("names a real input field for every command locked to its record (#2699)", () => {
  for (const [name, field] of Object.entries(RECORD_FIELD)) {
    const { properties } = z.toJSONSchema(getCommandDefinition(name)!.input, { io: "input", unrepresentable: "any" });
    expect(properties, `${name}.${field}`).toHaveProperty(field);
  }
});

// #1970: the Cellar transfer sheet sends split_batch or record_cellar_transfer, so its lock is its target, not one command name.
it("refuses a targeted form's other command while the first one's outcome is unknown", async () => {
  const sent: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => { sent.push(JSON.parse(init.body).name); throw new Error("response lost"); }));
  let name = "split_batch";
  let form!: ReturnType<typeof useCommandForm>;
  function Harness() { form = useCommandForm(name, { build: () => ({ volumeBbl: 3 }), reset: vi.fn(), target: "cellar-transfer" }); return null; }
  renderToStaticMarkup(createElement(Harness));
  await form.submit(submitEvent().event);
  name = "record_cellar_transfer";
  renderToStaticMarkup(createElement(Harness));
  await form.submit(submitEvent().event);
  // A static render never re-renders, so the refusal shows as the second command never being sent.
  expect(sent).toEqual(["split_batch"]);
});

it("Discard ends a request kept after a rejected retry, so a corrected submit proceeds (#615)", async () => {
  const requests: { requestId: string; input: unknown }[] = [];
  let response: "dropped" | "denied" = "dropped";
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    requests.push(JSON.parse(init.body));
    if (response === "dropped") throw new Error("committed, response lost");
    return { status: 403, json: async () => ({ ok: false, error: { message: "membership changed" } }) };
  }));
  let action!: ReturnType<typeof useCommandAction>;
  function Harness() { action = useCommandAction(); return null; }
  renderToStaticMarkup(createElement(Harness));
  await action.run("record_movement", { binId: "bin", qty: 2 });
  response = "denied";
  await action.run("record_movement", { binId: "bin", qty: 2 });
  // Conservative: a rejected retry cannot prove the first send did nothing.
  const [kept] = readRecoveries(sessionStorage, renderedContext);
  expect(kept.requestId).toBe(requests[0].requestId);
  renderToStaticMarkup(createElement(CommandRecovery));
  discardSaved(kept.requestId);
  expect(readRecoveries(sessionStorage, renderedContext)).toEqual([]);
  await action.run("record_movement", { binId: "bin", qty: 3 });
  expect(requests).toHaveLength(3);
  expect(requests[2].requestId).not.toBe(kept.requestId);
});

it("reports the request id actually sent, and a deliberate new attempt replaces the saved one (#615)", async () => {
  const sent: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => { sent.push(JSON.parse(init.body).requestId); throw new Error("response lost"); }));
  let exact!: ReturnType<typeof useExactCommand>;
  function Harness() { exact = useExactCommand(); return null; }
  renderToStaticMarkup(createElement(Harness));
  const first = await exact.run("sync_square_catalog", {});
  renderToStaticMarkup(createElement(Harness)); // Reload: the hook no longer holds the attempt.
  const resumed = await exact.run("sync_square_catalog", {});
  expect(sent[1]).toBe(sent[0]);
  expect([first.requestId, resumed.requestId]).toEqual([sent[0], sent[0]]);
  const fresh = await exact.run("sync_square_catalog", {}, true);
  expect(sent[2]).not.toBe(sent[0]);
  expect(fresh.requestId).toBe(sent[2]);
  expect(readRecoveries(sessionStorage, renderedContext).map(attempt => attempt.requestId)).toEqual([sent[2]]);
  // Item publication is scoped to its item.
  await exact.run("publish_pos_item", { posLocationId: "l", brandId: "a" }, false, "l:a");
  await exact.run("publish_pos_item", { posLocationId: "l", brandId: "b" }, false, "l:b");
  expect(sent).toHaveLength(5);
  expect(sent[4]).not.toBe(sent[3]);
});

it("refreshes after a discard, so Back never shows a page from before the request ran (#2468)", () => {
  const saved = beginRecovery(sessionStorage, renderedContext, "/batches/b1", "record_brew_day", { batchId: "b1" }, { target: "b1" }).attempt;
  renderToStaticMarkup(createElement(CommandRecovery));
  refresh.mockClear();
  discardSaved("not-saved");
  expect(refresh).not.toHaveBeenCalled();
  discardSaved(saved.requestId);
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps a request in flight in this tab out of reach of Discard until its outcome arrives (#615)", async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal("fetch", vi.fn(async () => { await pending; throw new Error("response lost"); }));
  let action!: ReturnType<typeof useCommandAction>;
  function Harness() { action = useCommandAction(); return null; }
  renderToStaticMarkup(createElement(Harness));
  const inFlight = action.run("record_movement", { qty: 1 });
  const [saved] = readRecoveries(sessionStorage, renderedContext);
  expect(inFlightRequests.has(saved.requestId)).toBe(true);
  renderToStaticMarkup(createElement(CommandRecovery));
  discardSaved(saved.requestId);
  expect(readRecoveries(sessionStorage, renderedContext)).toEqual([saved]);
  release();
  await inFlight;
  expect(inFlightRequests.has(saved.requestId)).toBe(false);
  discardSaved(saved.requestId);
  expect(readRecoveries(sessionStorage, renderedContext)).toEqual([]);
});

it("does not save a non-durable call: a read or a one-time link proof (#615)", async () => {
  const saved: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async () => { saved.push(readRecoveries(sessionStorage, renderedContext)); throw new Error("response lost"); }));
  let action!: ReturnType<typeof useCommandAction>;
  function Harness() { action = useCommandAction(); return null; }
  renderToStaticMarkup(createElement(Harness));
  expect(await action.run("consume_chat_link_proof", { proof: "one-time" }, undefined, { durable: false })).toBe(false);
  expect(saved).toEqual([[]]);
  expect(readRecoveries(sessionStorage, renderedContext)).toEqual([]);
  const chat = readFileSync("app/(app)/settings/chat/chat-settings-client.tsx", "utf8");
  expect(chat).toMatch(/"list_chat_channels"[^\n]*durable: false/);
  expect(chat).toMatch(/"consume_chat_link_proof"[^\n]*durable: false/);
  expect(chat.match(/durable: false/g)).toHaveLength(2);
});

it("scopes existing-row edit sheets and row actions to their row; creates stay untargeted (#615)", () => {
  const src = (path: string) => readFileSync(`app/(app)/${path}`, "utf8");
  for (const [path, target] of [
    ["customers/ship-to-form.tsx", "target: shipTo?.id"],
    ["settings/team/member-form.tsx", "target: member.userId"],
    ["settings/channels/channel-form.tsx", "target: channel?.id"],
    ["compliance/licenses/license-form.tsx", "target: license?.id"],
    ["vendors/contract-form.tsx", "target: contract?.id"],
    ["replenishment/quantity-form.tsx", "target: allocationId"],
    ["catalog/pour-form.tsx", "target: pour?.id"],
    ["locations/bin-form.tsx", "target: bin?.id"],
    ["catalog/brands/[id]/brand-page.tsx", "{ target: previousName }"],
    ["catalog/brands/[id]/brand-page.tsx", "target: brand?.id"],
    ["catalog/brands/[id]/brand-page.tsx", "target: row.skuId"],
    // Add can match a saved record, and that is an edit of it.
    ["catalog/brands/[id]/compliance-forms.tsx", "target: input.id"],
    ["catalog/brands/[id]/compliance-forms.tsx", "target: (registration ?? registrations.find(row => row.state === input.state))?.id"],
    ["catalog/brands/[id]/brand-page.tsx", "<RegistrationForm brand={subject} registrations={compliance?.registrations} />"],
    ["catalog/format-form.tsx", "target: format?.id"],
    ["catalog/cola-review.tsx", "{ target: input.id }"],
    ["catalog/release-form.tsx", "target: release.batch_id ? `batch-releases:${release.batch_id}` : release.id"],
    ["catalog/sku-form.tsx", "target: sku.id"],
    ["catalog/water-profiles/water-profile-form.tsx", "target: profile?.id"],
    ["customers/customer-detail-form.tsx", "{ target: customerId }"],
    ["kegs/pool-form.tsx", "target: pool?.id"],
    // These two pages also save another action under the bare id (Taproom bin, Submit), and that one stays independent.
    ["locations/location-form.tsx", "target: location && `edit-location:${location.id}`"],
    ["materials/material-form.tsx", "target: material?.id"],
    ["orders/[id]/order-date-and-po-form.tsx", "target: `order-date-and-po:${orderId}`"],
    ["pricing/group-form.tsx", "target: groupId,"],
    ["vendors/vendor-form.tsx", "target: vendor?.id"],
  ]) expect(src(path), path).toContain(target);
  const chat = src("settings/chat/chat-settings-client.tsx");
  // One's own unlink and an Admin's unlink of another person.
  expect(chat.match(/"unlink_chat_user", \{ linkId \}, undefined, \{ target: linkId \}/g)).toHaveLength(2);
  expect(chat).toMatch(/"set_notification_preference"[^\n]*\{ target: reason \}/);
  expect(chat).toMatch(/"set_notification_destination", \{ reason[^\n]*\{ target: reason \}/);
  const pos = readFileSync("components/mgr/views/pos-controls.tsx", "utf8");
  expect(pos).toContain("`${posLocationId}:${brandId}`");
});

it.each([[400, "validation_error"], [422, "invite_email_invalid"], [429, "rate_limited"], [429, "invite_rate_limited"], [503, "admission_unavailable"]] as const)(
  "releases a first known pre-effect refusal %s/%s so corrected input can save",
  async (status, code) => {
    const requests: { requestId: string; input: unknown }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return requests.length === 1
        ? { status, json: async () => ({ ok: false, error: { code, message: "Refused before execution" } }) }
        : { status: 200, json: async () => ({ ok: true, data: { id: "saved" } }) };
    }));
    let action!: CommandAction;
    function Harness() { action = useCommandAction(); return null; }
    renderToStaticMarkup(createElement(Harness));
    expect(await action.run("upsert_vessel", { capacityBbl: 0.0001 })).toBe(false);
    expect(readRecoveries(sessionStorage, renderedContext)).toEqual([]);
    expect(await action.run("upsert_vessel", { capacityBbl: 0.001 })).toBe(true);
    expect(requests[1].requestId).not.toBe(requests[0].requestId);
  },
);

it.each([[500, "db_error"], [500, "internal_error"], [502, "invite_failed"], [503, "gateway_unavailable"], [503, "import_updating"]] as const)(
  "preserves an ambiguous %s/%s response body and the exact original request across reload",
  async (status, code) => {
    const requests: { requestId: string; input: unknown }[] = [];
    let recovered = false;
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return recovered
        ? { status: 200, json: async () => ({ ok: true, data: { id: "original" } }) }
        : { status, json: async () => ({ ok: false, error: { code, message: "Response after possible commit" } }) };
    }));
    let action!: CommandAction;
    function Harness() { action = useCommandAction(); return null; }
    renderToStaticMarkup(createElement(Harness));
    await action.run("upsert_vessel", { capacityBbl: 1 });
    const [original] = readRecoveries(sessionStorage, renderedContext);
    expect(original.requestId).toBe(requests[0].requestId);
    renderToStaticMarkup(createElement(Harness));
    expect(await action.run("upsert_vessel", { capacityBbl: 2 })).toBe(false);
    expect(requests).toHaveLength(1);
    recovered = true;
    expect(await action.run("upsert_vessel", { capacityBbl: 1 })).toBe(true);
    expect(requests[1]).toEqual(requests[0]);
    expect(readRecoveries(sessionStorage, renderedContext)).toEqual([]);
  },
);

it.each([[400, "validation_error"], [422, "invite_email_invalid"], [429, "rate_limited"], [429, "invite_rate_limited"], [503, "admission_unavailable"]] as const)(
  "does not let a later %s/%s refusal erase a prior possibly committed send",
  async (status, code) => {
    const ids: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      ids.push(JSON.parse(init.body).requestId);
      if (ids.length === 1) throw new Error("committed response lost");
      return { status, json: async () => ({ ok: false, error: { code, message: "Current attempt refused" } }) };
    }));
    let action!: CommandAction;
    function Harness() { action = useCommandAction(); return null; }
    renderToStaticMarkup(createElement(Harness));
    await action.run("upsert_vessel", { capacityBbl: 1 });
    renderToStaticMarkup(createElement(Harness));
    await action.run("upsert_vessel", { capacityBbl: 1 });
    expect(ids[1]).toBe(ids[0]);
    expect(readRecoveries(sessionStorage, renderedContext).map(row => row.requestId)).toEqual([ids[0]]);
    expect(await action.run("upsert_vessel", { capacityBbl: 2 })).toBe(false);
    expect(ids).toHaveLength(2);
  },
);
