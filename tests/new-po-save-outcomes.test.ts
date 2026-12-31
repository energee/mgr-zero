// tests/new-po-save-outcomes.test.ts — every way a New PO or Edit PO save can end: the notice, error, entries,
// address, next page and refresh it leaves (#2519). It runs the real useCommandAction and saved requests on a small
// stand-in for React, which renders again as soon as it can, so a state that lasts one render is noticed.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as React from "react";
import { CommandResponseError } from "@/lib/commands/client";
import { beginRecovery, discardRecovery, finishRecovery, readRecoveries } from "@/lib/commands/recovery";
import type { NewPoControls } from "@/components/mgr/views/new-po";

type Slot = { value?: unknown; deps?: unknown[]; cleanup?: () => void };
const react = vi.hoisted(() => ({ slots: [] as Slot[], cursor: 0, effects: [] as (() => void)[], changed: () => {} }));
vi.mock("react", async original => {
  const slot = (first: () => Slot) => react.slots[react.cursor++] ??= first();
  const moved = (slot: Slot, deps: unknown[]) => !slot.deps || deps.some((dep, i) => !Object.is(dep, slot.deps![i]));
  const remember = (compute: () => unknown, deps: unknown[]) => {
    const memo = slot(() => ({}));
    if (moved(memo, deps)) Object.assign(memo, { value: compute(), deps });
    return memo.value;
  };
  return {
    ...await original<typeof React>(),
    useMemo: remember, useCallback: (callback: unknown, deps: unknown[]) => remember(() => callback, deps),
    useRef: (current: unknown) => slot(() => ({ value: { current } })).value,
    useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
    useState: (initial: unknown) => {
      const state = slot(() => ({ value: typeof initial === "function" ? initial() : initial })), { changed } = react;
      return [state.value, (next: unknown) => { state.value = typeof next === "function" ? next(state.value) : next; changed(); }];
    },
    useEffect: (effect: () => (() => void) | undefined, deps: unknown[]) => {
      const state = slot(() => ({}));
      if (moved(state, deps)) react.effects.push(() => { state.cleanup?.(); Object.assign(state, { cleanup: effect(), deps }); });
    },
  };
});
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), address: new URLSearchParams() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => router.address }));
const context = vi.hoisted(() => ({ actorId: "actor", breweryId: "brewery" }));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => context.breweryId, useCommandContext: () => context }));
const command = vi.hoisted(() => vi.fn());
vi.mock("@/lib/commands/client", async original => ({ ...await original<object>(), command }));
import { NewPoForm } from "@/app/(app)/purchase-orders/new-po-form";

const vendor = { id: "vendor", name: "Demo Malt", lead_time_days: null };
const material = { id: "malt", name: "Malt", purchase_uom: "sack", purchase_uom_factor: 50, lot_tracked: false, default_vendor_id: "vendor", purchase_unit_cost_cents: null, label: false };
const draft = { id: "draft", title: "Edit PO-0001", vendorId: "vendor", expectedOn: "", lines: [{ materialId: "malt", qty: "5", cost: "", lot: "" }] };
const NEW = "/purchase-orders/new", EDIT = "/purchase-orders/draft/edit";
const SHORTAGE = `${NEW}?vendor=vendor&material=malt&qty=12`;

function goTo(href: string) {
  const { pathname, search } = new URL(href, "http://mgr.test");
  vi.stubGlobal("location", { pathname, search });
}
const address = () => location.pathname + location.search;
const settle = () => new Promise(resolve => setTimeout(resolve));

/** Opens the form at an address, as a visit, a reload or Back does. */
function open(href: string) {
  goTo(href);
  router.address = new URLSearchParams(location.search);
  const slots: Slot[] = [];
  let form: ReturnType<typeof NewPoForm>, queued = false, gone = false;
  function render() {
    Object.assign(react, { slots, cursor: 0, effects: [], changed });
    // New props on every render, as the server's answer to a refresh gives.
    form = NewPoForm({ vendors: [vendor], materials: [material], contracts: [], today: "2026-12-30", draft: href === EDIT ? draft : undefined });
    form.props.ref.current = {}; // on screen
    react.effects.forEach(run => run());
  }
  function changed() {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; if (!gone) render(); });
  }
  vi.stubGlobal("window", Object.assign(new EventTarget(), { history: { replaceState(_state: unknown, _title: string, url: string) {
    goTo(url);
    router.address = new URLSearchParams(location.search);
    changed();
  } } }));
  router.refresh.mockImplementation(changed);
  render();
  const view = () => form.props.children.props;
  return {
    controls: () => view().controls as NewPoControls,
    save: (button: Button) => { if (button === "Save draft") form.props.onSubmit({ preventDefault() {} }); else void view().controls.saveAndSend(); },
    leave() {
      gone = true;
      form.props.ref.current = null;
      slots.forEach(slot => slot.cleanup?.());
    },
    shows() {
      const { model, locked, submitting, reason, messages } = view();
      const [notice, message] = messages.props.children;
      return {
        notice: notice ? [notice.props.children].flat().filter(Boolean).join("") : null, startOver: Boolean(notice?.props.onStartOver),
        error: message.props.error ?? null, qty: model.lines[0].qty, frozen: locked, busy: submitting, reason,
      };
    },
  };
}

type Button = "Save draft" | "Save and mark sent";
type Answer = "succeeds" | "is refused" | "is unanswered";
/** Answers each command once `answered` resolves. */
function answer(answers: Record<string, Answer>, answered: Promise<void> = Promise.resolve()) {
  command.mockImplementation(async (_brewery: string, name: string) => {
    await answered;
    if (answers[name] === "is refused") throw new CommandResponseError("Refused.", 409, "conflict");
    if (answers[name] === "is unanswered") throw new TypeError("Failed to fetch");
    return { id: name === "update_purchase_order" ? "draft" : "saved" };
  });
}
const discard = () => readRecoveries(sessionStorage, context).forEach(request => discardRecovery(sessionStorage, context, request.requestId));

function failDraftStorage() {
  const { setItem } = sessionStorage;
  sessionStorage.setItem = (key, value) => {
    if (key.startsWith("mgr:new-po")) throw new Error("Storage full");
    setItem(key, value);
  };
}

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value); },
    removeItem: (key: string) => { storage.delete(key); },
  });
  vi.resetAllMocks();
  return () => vi.unstubAllGlobals();
});

const NO_ANSWER = expect.stringContaining("may be saved already");
const BLOCKED = "An earlier request may have completed. Use Retry saved request before submitting changes.";
const NOT_SENT = (why: string) => `The draft is saved, but it was not marked sent: ${why}`;
/** What a save leaves when nothing below says otherwise: the entries, still open to edit, at the same address. */
const unchanged = { notice: null, error: null, qty: "13", frozen: false, address: "same", opens: null, refreshes: 0 };

describe.each([
  { form: "New PO", href: SHORTAGE, create: "create_purchase_order", saved: "/purchase-orders", id: "saved", cleared: NEW },
  { form: "Edit PO", href: EDIT, create: "update_purchase_order", saved: "/purchase-orders/draft", id: "draft", cleared: "same" },
])("$form", ({ form, href, create, saved, id, cleared }) => {
  const send = "send_purchase_order", order = `/purchase-orders/${id}`;
  const kept = { frozen: true, address: cleared, refreshes: 1 };
  it.each<[Button, string, Record<string, Answer>, Record<string, unknown>]>([
    ["Save draft", "succeeds", {}, { ...kept, opens: saved }],
    ["Save and mark sent", "succeeds", {}, { ...kept, opens: order }],
    ["Save and mark sent", "saves but Mark sent is refused", { [send]: "is refused" }, { ...kept, error: NOT_SENT("Refused.") }],
    ["Save and mark sent", "saves but Mark sent is unanswered", { [send]: "is unanswered" }, { ...kept, error: NOT_SENT("Failed to fetch") }],
    ["Save draft", "is refused", { [create]: "is refused" }, { error: "Refused." }],
    ["Save and mark sent", "is refused", { [create]: "is refused" }, { error: "Refused." }],
    ["Save draft", "is blocked", {}, { error: BLOCKED }],
    ["Save and mark sent", "is blocked", {}, { error: BLOCKED }],
    ["Save draft", "is unanswered", { [create]: "is unanswered" }, { notice: NO_ANSWER, error: "Failed to fetch", frozen: true, address: cleared }],
    ["Save and mark sent", "is unanswered", { [create]: "is unanswered" }, { notice: NO_ANSWER, error: "Failed to fetch", frozen: true, address: cleared }],
  ])("%s %s", async (button, ending, answers, expected) => {
    const page = open(href);
    page.controls().quantity(0, "13");
    await settle();
    if (ending === "is blocked") {
      // Creates share one lock; an edit blocks only another save of this draft.
      const pending = href === EDIT ? { poId: draft.id, vendorId: vendor.id } : { vendorId: vendor.id };
      beginRecovery(sessionStorage, context, "/elsewhere", create, pending);
    }
    answer(answers);
    page.save(button);
    await settle();
    const { notice, error, qty, frozen } = page.shows();
    const left = address();
    // Refreshed any sooner, the router loads the next page twice before it shows.
    expect(router.refresh).not.toHaveBeenCalled();
    page.leave();
    expect({ notice, error, qty, frozen, address: left === href ? "same" : left, opens: router.push.mock.lastCall?.[0] ?? null, refreshes: router.refresh.mock.calls.length })
      .toEqual({ ...unchanged, ...expected });
    if (ending === "is blocked") expect(command).not.toHaveBeenCalled();
  });

  it.each<[Button, string, Record<string, Answer>, number]>([
    ["Save draft", "succeeds", {}, 1],
    ["Save and mark sent", "succeeds", {}, 1],
    ["Save and mark sent", "saves but Mark sent is refused", { [send]: "is refused" }, 1],
    ["Save draft", "is refused", { [create]: "is refused" }, 0],
    ["Save and mark sent", "is unanswered", { [create]: "is unanswered" }, 0],
  ])("%s %s after the person left: the page they went to keeps its address, and is read again if an order was saved", async (button, _ending, answers, refreshes) => {
    const page = open(href);
    const { promise, resolve } = Promise.withResolvers<void>();
    answer(answers, promise);
    page.save(button);
    await settle();
    page.leave();
    goTo("/planning");
    resolve();
    await settle();
    expect(address()).toBe("/planning");
    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).toHaveBeenCalledTimes(refreshes);
    expect(command.mock.calls.map(([, name]) => name)).toEqual(button === "Save draft" || answers[create] ? [create] : [create, send]);
  });

  it("keeps retyped entries and shows the refusal when a matching first save finishes after reopening", async () => {
    failDraftStorage();
    const { promise, resolve } = Promise.withResolvers<void>();
    answer({ [create]: "is refused" }, promise);
    const first = open(href);
    first.controls().quantity(0, "13");
    await settle();
    first.save("Save draft");
    await settle();
    first.leave();

    const reopened = open(href);
    reopened.controls().quantity(0, "13");
    await settle();
    reopened.save("Save draft");
    await settle();
    expect(command).toHaveBeenCalledTimes(1);
    expect(reopened.shows()).toMatchObject({ frozen: true, qty: "13", error: expect.stringContaining("still being sent") });

    resolve();
    await settle();
    expect(reopened.shows()).toMatchObject({ frozen: false, qty: "13", error: "Refused.", reason: null });
    expect(readRecoveries(sessionStorage, context)).toEqual([]);
  });

  it.each(["discard", "retry"])("resolves an in-memory save in place after %s", async resolution => {
    const page = open(href);
    page.controls().quantity(0, "13");
    await settle();
    failDraftStorage();
    answer({ [create]: "is unanswered" });
    page.save("Save draft");
    await settle();
    const [attempt] = readRecoveries(sessionStorage, context);
    expect(page.shows()).toMatchObject({ frozen: true, notice: NO_ANSWER, qty: "13" });

    const other = { ...context, breweryId: "other" };
    beginRecovery(sessionStorage, other, href, create, attempt.input, { requestId: attempt.requestId });
    discardRecovery(sessionStorage, other, attempt.requestId);
    const retry = beginRecovery(sessionStorage, context, href, create, attempt.input);
    expect(retry.attempt.requestId).toBe(command.mock.calls[0][3]);
    await settle();
    expect(page.shows()).toMatchObject({ frozen: true, notice: NO_ANSWER });

    if (resolution === "retry") {
      finishRecovery(sessionStorage, retry.attempt);
      await settle();
      expect(page.shows()).toMatchObject({ frozen: false, error: null, notice: null, qty: href === EDIT ? "5" : "" });
      return;
    }
    discardRecovery(sessionStorage, context, attempt.requestId);
    await settle();
    expect(page.shows()).toMatchObject({ frozen: false, error: null, qty: "13", reason: null });
    page.controls().quantity(0, "14");
    await settle();
    answer({});
    page.save("Save draft");
    await settle();
    expect(command.mock.calls[1][2]).toMatchObject({ lines: [{ qtyOrdered: 14 }] });
    expect(command.mock.calls[1][3]).not.toBe(attempt.requestId);
    expect(router.push).toHaveBeenCalledWith(saved);
  });

  it("leaves the next page's address alone while that page is still loading", async () => {
    const page = open(href);
    const { promise, resolve } = Promise.withResolvers<void>();
    answer({}, promise);
    page.save("Save draft");
    await settle();
    goTo("/planning"); // Back changes the address before the form is gone.
    resolve();
    await settle();
    expect(address()).toBe("/planning");
    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).toHaveBeenCalled();
  });

  it("says nothing about a missing answer while the save is still running", async () => {
    const page = open(href);
    answer({}, new Promise(() => {}));
    page.save("Save draft");
    await settle();
    expect(page.shows()).toMatchObject({ notice: null, reason: null, busy: true });
    // Reloaded before the answer, New PO's stored copy still says the order may exist. Edit PO shows the saved order.
    page.leave();
    expect(open(address()).shows()).toMatchObject(form === "New PO" ? { notice: NO_ANSWER, frozen: true } : { notice: null, frozen: false });
  });
});

describe("New PO", () => {
  const unanswered = { create_purchase_order: "is unanswered" } as const;

  it.each<Record<string, Answer>>([{}, { send_purchase_order: "is refused" }, { send_purchase_order: "is unanswered" }])("starts empty after a reload or Back once the order is saved (%o)", async answers => {
    const page = open(SHORTAGE);
    answer(answers);
    page.save("Save and mark sent");
    await settle();
    discard();
    page.leave();
    expect(open(address()).shows()).toMatchObject({ qty: "", notice: null });
  });

  it("starts with the shortage again after a refused save, because nothing was ordered", async () => {
    const page = open(SHORTAGE);
    answer({ create_purchase_order: "is refused" });
    page.save("Save draft");
    await settle();
    page.leave();
    expect(open(address()).shows()).toMatchObject({ qty: "12", frozen: false });
  });

  it("takes another shortage out of the address when it opens on an unanswered save, and starts empty once that is resolved", async () => {
    const page = open(SHORTAGE);
    answer(unanswered);
    page.save("Save draft");
    await settle();
    page.leave();
    expect(open(`${NEW}?vendor=vendor&material=malt&qty=40`).shows()).toMatchObject({ qty: "12", notice: NO_ANSWER, frozen: true });
    expect(address()).toBe(NEW);
    discard();
    expect(open(address()).shows()).toMatchObject({ qty: "", notice: null, frozen: false });
  });

  it.each([false, true])("is empty, without the old notice or error, once an unanswered save is discarded in place (restored first: %s)", async restored => {
    let page = open(SHORTAGE);
    if (restored) {
      page.controls().quantity(0, "13");
      page.leave();
      page = open(SHORTAGE);
      expect(page.shows()).toMatchObject({ notice: expect.stringContaining("Restored"), startOver: true });
    }
    answer(unanswered);
    page.save("Save draft");
    await settle();
    expect(page.shows()).toMatchObject({ notice: NO_ANSWER, error: "Failed to fetch", startOver: false });
    discard();
    router.refresh();
    await settle();
    expect(page.shows()).toMatchObject({ notice: null, error: null, qty: "", frozen: false });
  });

  it("offers Start over for a restored order again after a refusal, but not while it is being saved", async () => {
    const first = open(SHORTAGE);
    first.controls().quantity(0, "13");
    first.leave();
    const page = open(SHORTAGE);
    const { promise, resolve } = Promise.withResolvers<void>();
    answer({ create_purchase_order: "is refused" }, promise);
    page.save("Save draft");
    await settle();
    expect(page.shows()).toMatchObject({ busy: true, startOver: false });
    resolve();
    await settle();
    expect(page.shows()).toMatchObject({ error: "Refused.", qty: "13", notice: expect.stringContaining("Restored"), startOver: true });
  });

  it.each([false, true])("keeps an unanswered save frozen when the tab cannot store it (typed first: %s)", async typed => {
    const page = open(SHORTAGE);
    if (typed) page.controls().quantity(0, "13");
    await settle();
    failDraftStorage();
    answer(unanswered);
    page.save("Save draft");
    await settle();
    expect(page.shows()).toMatchObject({ notice: NO_ANSWER, qty: typed ? "13" : "12", frozen: true });
    expect(address()).toBe(NEW);
  });

  it("does not lock an unsent save when session storage is unavailable", async () => {
    const page = open(SHORTAGE);
    vi.stubGlobal("sessionStorage", undefined);
    page.save("Save draft");
    await settle();
    expect(command).not.toHaveBeenCalled();
    expect(page.shows()).toMatchObject({ frozen: false, qty: "12", notice: expect.stringContaining("could not be kept") });
  });

  it("opened again while the save is running, stays open and turns empty once the order is saved", async () => {
    const first = open(SHORTAGE);
    const { promise, resolve } = Promise.withResolvers<void>();
    answer({}, promise);
    first.save("Save draft");
    await settle();
    first.leave();
    const page = open(SHORTAGE);
    expect(page.shows()).toMatchObject({ notice: NO_ANSWER, frozen: true });
    resolve();
    await settle();
    expect(router.push).not.toHaveBeenCalled();
    expect(page.shows()).toMatchObject({ notice: null, qty: "", frozen: false });
  });
});
