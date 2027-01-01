// The existing order identity scopes recovery; a failed edit must not block another order.
vi.mock("@/components/mgr/kept-entries", () => ({ useKeptChecked: () => true }));
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
const { run, push, action, stock } = vi.hoisted(() => ({ run: vi.fn(), push: vi.fn(), action: { busy: false, error: null, succeeded: null as string | null }, stock: vi.fn() }));
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: stock }));
// Each effect runs in the first draw, and in a later one when what it depends on changed.
const page = vi.hoisted(() => ({ next: 0, deps: [] as unknown[][] }));
vi.mock("react", async original => ({ ...await original<typeof ReactModule>(), useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, () => {}], useEffect: (effect: () => void, deps: unknown[]) => {
  const slot = page.next++;
  const previous = page.deps[slot];
  if (previous && deps.every((dep, index) => dep === previous[index])) return;
  page.deps[slot] = deps;
  effect();
} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ run, ...action }) }));
import { EditDraftForm } from "@/app/(app)/orders/[id]/edit-draft-form";
import { EditDraftOrderView } from "@/components/mgr/views/edit-draft-order";
import { editDraftOrder } from "./fixtures/edit-draft-order";
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
import { environmentManager, focusManager, isServer, onlineManager, QueryObserver } from "@tanstack/react-query";
import { COMMAND_DATA_CHANGED } from "@/lib/commands/client";
import { commandQueryOptions, createQueryClient, subscribeToCommandChanges } from "@/lib/commands/query-cache";
beforeEach(() => { page.deps = []; stock.mockReset().mockReturnValue({ data: undefined, error: null, refetch: vi.fn() }); });
const form = () => { page.next = 0; return EditDraftForm({ orderId: "saved-order", expectedLines: { line: 3 }, timeZone: "UTC", model: editDraftOrder }); };
it("mounts the shared editor and scopes its command recovery to the saved order", () => {
  const node = form();
  expect(node.type).toBe(EditDraftOrderView);
  const changes = { requestedShipDate: null, poNumber: "PO", lines: [{ skuId: "pils", qty: 2 }] };
  node.props.onSave(changes);
  expect(run).toHaveBeenCalledWith("update_draft_order", { orderId: "saved-order", expectedLines: { line: 3 }, ...changes }, expect.any(Function), { target: "saved-order" });
});
// Every save gives the lines new ids, so a second one from this page would be refused as someone else's change.
it("stays busy after a save until the order page opens", () => {
  const busy = () => form().props.busy;
  expect(busy()).toBe(false);
  action.succeeded = "update_draft_order";
  expect(busy()).toBe(true);
});
// Stock only informs the seller (#2875), so a failed read says so and leaves the editor as it is.
it("hands the editor the stock it read, and says when the read failed without holding the save", () => {
  const atp = [{ sku_id: "pils", qty: 4 }];
  stock.mockReturnValue({ data: atp, dataUpdatedAt: 1000, error: new Error("Stock moved while it was read"), refetch: vi.fn() });
  const { props } = form();
  expect(props.atp).toBe(atp);
  expect(renderToStaticMarkup(props.feedback)).toMatch(/Showing last-known data\. Stock moved while it was read[\s\S]*Try again/);
  expect(props.error).toBeNull();
});

// What is typed here is only on this page (#2757), and a read refused because the session ended or the role
// changed leaves the page. So the page reads stock as it opens and never on its own again. The query client is real.
describe("stock is read once, as the page opens", () => {
  const scope = { actorId: "actor", breweryId: "brewery", roles: ["sales"] };
  let client: ReturnType<typeof createQueryClient>;
  let answers: Response[];
  let stops: (() => void)[];
  const reads = vi.fn();
  const answer = (qty: number) => new Response(JSON.stringify({ ok: true, data: [{ sku_id: "pils", qty }] }));
  const options = (enabled: boolean) => ({ ...commandQueryOptions(scope, "get_atp", {}), enabled });
  const observe = (enabled: boolean) => new QueryObserver(client, options(enabled));
  const refusal = (status: number) => new Response(JSON.stringify({ ok: false, error: { message: `refused ${status}` } }), { status });

  beforeEach(() => {
    vi.useFakeTimers();
    environmentManager.setIsServer(() => false);
    vi.stubGlobal("window", new EventTarget());
    reads.mockReset();
    vi.stubGlobal("fetch", async () => { reads(); return answers.shift() ?? refusal(403); });
    client = createQueryClient();
    client.mount();
    stops = [() => client.unmount(), subscribeToCommandChanges(client, scope)];
    let observer: ReturnType<typeof observe> | undefined;
    // useCommandQuery without its provider.
    stock.mockImplementation((_name, _input, enabled = true) => {
      if (observer) observer.setOptions(options(enabled));
      else {
        observer = observe(enabled);
        stops.push(observer.subscribe(() => undefined));
      }
      return observer.getCurrentResult();
    });
  });
  afterEach(() => {
    stops.forEach(stop => stop());
    client.clear();
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
    environmentManager.setIsServer(() => isServer);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  /** Everything that makes the other pages read again: time, a return to the tab, a reconnect and a write elsewhere. */
  async function carryOn() {
    await vi.advanceTimersByTimeAsync(95_000);
    focusManager.setFocused(false); focusManager.setFocused(true);
    onlineManager.setOnline(false); onlineManager.setOnline(true);
    window.dispatchEvent(new CustomEvent(COMMAND_DATA_CHANGED, { detail: { breweryId: "brewery" } }));
    await vi.advanceTimersByTimeAsync(95_000);
  }

  it("keeps the first count and reads no more", async () => {
    answers = [answer(4)];
    form();
    await vi.advanceTimersByTimeAsync(0);
    expect(form().props.atp).toEqual([{ sku_id: "pils", qty: 4 }]);
    await carryOn();
    form();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveBeenCalledOnce();
    expect(form().props.atp).toEqual([{ sku_id: "pils", qty: 4 }]);
    expect(stock).toHaveBeenCalledWith("get_atp", {}, false);
  });
  it("reads as it opens even when another page left a count", async () => {
    answers = [answer(4)];
    client.setQueryData(options(false).queryKey, [{ sku_id: "pils", qty: 9 }]);
    form();
    await vi.advanceTimersByTimeAsync(0);
    expect(form().props.atp).toEqual([{ sku_id: "pils", qty: 4 }]);
  });
  it("reads again when a save finishing in this tab cancelled the opening read", async () => {
    answers = [answer(9), answer(4)];
    form();
    form(); // The page draws again while the read is under way.
    window.dispatchEvent(new CustomEvent(COMMAND_DATA_CHANGED, { detail: { breweryId: "brewery" } }));
    await vi.advanceTimersByTimeAsync(0);
    form();
    await vi.advanceTimersByTimeAsync(0);
    expect(form().props.atp).toEqual([{ sku_id: "pils", qty: 4 }]);
    await carryOn();
    form();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveBeenCalledTimes(2);
  });
  it("after a failed read, waits for Try again", async () => {
    answers = [refusal(409), answer(4)];
    form();
    await vi.advanceTimersByTimeAsync(0);
    expect(renderToStaticMarkup(form().props.feedback)).toContain("refused 409");
    await carryOn();
    form();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveBeenCalledOnce();
    form().props.feedback.props.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(form().props.atp).toEqual([{ sku_id: "pils", qty: 4 }]);
    expect(renderToStaticMarkup(form().props.feedback)).toBe("");
  });
});
