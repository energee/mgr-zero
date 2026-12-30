import { draftControls } from "./fixtures/purchase-controls";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, isValidElement } from "react";
import type * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { E } from "@/components/mgr/e";
import { NewPoView } from "@/components/mgr/views/new-po";
import { ReceiptView } from "@/components/mgr/views/receipt";
import { CommandForm, CommandFormFooter } from "@/components/mgr/command-form";
import type { NewPoControls } from "@/components/mgr/views/new-po";
import type { ReceivePoControls } from "@/components/mgr/views/receive-po";
import { beginRecovery, discardRecovery, finishRecovery, readRecoveries, type RecoveryAttempt } from "@/lib/commands/recovery";

const harness = vi.hoisted(() => ({
  states: [] as unknown[], effects: [] as (() => (() => void) | undefined)[], cursor: 0, push: vi.fn(), refresh: vi.fn(), run: vi.fn(), setError: vi.fn(), busy: false, error: null as string | null, succeeded: null as string | null,
  context: { actorId: "actor", breweryId: "brewery" },
  pending: null as Pick<RecoveryAttempt, "input" | "requestId"> | null | undefined,
  /** The address's query, which Planning's Order link fills in. */
  search: "",
}));
vi.mock("react", async original => ({
  ...await original<typeof React>(),
  useId: () => "purchase",
  useMemo: (compute: () => unknown) => compute(),
  useEffect: (effect: () => (() => void) | undefined) => { harness.effects.push(effect); },
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
  useState: (initial: unknown) => {
    const index = harness.cursor++;
    if (!(index in harness.states)) harness.states[index] = typeof initial === "function" ? initial() : initial;
    return [harness.states[index], (next: unknown) => {
      harness.states[index] = typeof next === "function" ? next(harness.states[index]) : next;
    }];
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: harness.push, refresh: harness.refresh }), useSearchParams: () => new URLSearchParams(harness.search) }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => harness.context }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ busy: harness.busy, succeeded: harness.succeeded, error: harness.error, setError: harness.setError, run: harness.run, pending: harness.pending }) }));
import { NewPoForm } from "@/app/(app)/purchase-orders/new-po-form";
import { ReceiveForm, ReceiptBillAdapter } from "@/app/(app)/purchase-orders/[id]/po-actions";

const props = {
  vendors: [{ id: "vendor", name: "Saved inactive vendor", active: false, lead_time_days: 3 }], today: "2026-12-30",
  materials: [
    { id: "untracked", name: "Cans", purchase_uom: "each", purchase_uom_factor: 1, lot_tracked: false, default_vendor_id: null, purchase_unit_cost_cents: null, label: false },
    { id: "tracked", name: "Malt", purchase_uom: "sack", purchase_uom_factor: 50, lot_tracked: true, default_vendor_id: "vendor", purchase_unit_cost_cents: null, label: false },
  ],
  contracts: [{ id: "contract", vendor_id: "vendor", material_id: "tracked", unit_cost_cents: 2850, starts_on: null, ends_on: null, contract_no: "MALT-1", qty_available: 2 }],
  draft: { id: "draft", title: "Edit PO-0001", vendorId: "vendor", expectedOn: "2027-01-02", lines: [{ materialId: "tracked", qty: "1.5", cost: "28.50", lot: "MALT-1" }] },
};
function draftForm(input: Parameters<typeof NewPoForm>[0] = props) {
  harness.cursor = 0;
  const form = NewPoForm(input);
  const view = form.props.children;
  const controls: NewPoControls = view.props.controls;
  return { form, view, controls };
}
beforeEach(() => {
  harness.states = []; harness.cursor = 0; harness.busy = false; harness.error = null; harness.pending = null; harness.succeeded = null; harness.search = "";
  harness.context = { actorId: "actor", breweryId: "brewery" };
  const storage = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  harness.push.mockReset(); harness.refresh.mockReset(); harness.run.mockReset(); harness.setError.mockReset();
  return () => vi.unstubAllGlobals();
});

describe("New PO opened from a late shortage on Planning (#2519)", () => {
  const blank = { ...props, draft: undefined };
  const shortage = "vendor=vendor&material=tracked&qty=12";
  const filledIn = { vendor: "vendor", expected: "2027-01-04", lines: [{ materialId: "tracked", qty: "12", cost: "28.50" }] };
  const empty = { vendor: "", expected: "", lines: [{ materialId: "", qty: "", cost: "" }] };
  const kept = "mgr:new-po:actor:brewery";
  const remount = () => { harness.states = []; };
  beforeEach(() => { harness.search = shortage; });

  it("fills in the vendor, its lead time and contract price, the material and the quantity", () => {
    expect(draftForm(blank).view.props.model).toMatchObject(filledIn);
  });

  it("leaves blank a vendor or material the brewery no longer offers, and starts empty without a link", () => {
    harness.search = "vendor=gone&material=gone&qty=12";
    expect(draftForm(blank).view.props.model).toMatchObject({ vendor: "", expected: "", lines: [{ materialId: "", qty: "12", cost: "" }] });
    remount();
    harness.search = "";
    expect(draftForm(blank).view.props.model).toMatchObject(empty);
  });

  it("shows a PO typed earlier first, says how to get the shortage, and fills it in on Start over", () => {
    harness.search = "";
    draftForm(blank).controls.material(0, "untracked");
    draftForm(blank).controls.quantity(0, "3");
    remount();
    expect(renderToStaticMarkup(draftForm(blank).view)).not.toContain("shortage");
    // A material no longer offered cannot be filled in, so Start over does not promise it.
    harness.search = "vendor=vendor&material=gone&qty=12";
    expect(renderToStaticMarkup(draftForm(blank).view)).not.toContain("shortage");
    harness.search = shortage;
    const restored = draftForm(blank);
    expect(restored.view.props.model).toMatchObject({ vendor: "", lines: [{ materialId: "untracked", qty: "3" }] });
    expect(renderToStaticMarkup(restored.view)).toContain("Restored the purchase order you had not saved. Start over to fill in the Malt shortage instead.");
    restored.view.props.messages.props.children[0].props.onStartOver();
    expect(draftForm(blank).view.props.model).toMatchObject(filledIn);
    expect(renderToStaticMarkup(draftForm(blank).view)).not.toContain("Restored");
    expect(sessionStorage.getItem(kept)).toBeNull();
  });

  it("is kept in the tab only once it is edited", () => {
    expect(draftForm(blank).view.props.model).toMatchObject(filledIn);
    expect(sessionStorage.getItem(kept)).toBeNull();
    draftForm(blank).controls.quantity(0, "13");
    remount();
    harness.search = "";
    expect(draftForm(blank).view.props.model.lines[0].qty).toBe("13");
  });

  it.each([false, true])("follows the next vendor's price, or keeps one that was typed (%s)", typed => {
    const input = { ...blank, vendors: [...props.vendors, { ...props.vendors[0], id: "next" }],
      contracts: [...props.contracts, { ...props.contracts[0], id: "next-contract", vendor_id: "next", unit_cost_cents: 3000 }] };
    if (typed) draftForm(input).controls.cost(0, "19.41");
    draftForm(input).controls.vendor("next");
    expect(draftForm(input).view.props.model.lines[0].cost).toBe(typed ? "19.41" : "30.00");
    // Kept and reopened after the contract price changed, the price is still known to be filled in or typed.
    remount();
    const changed = { ...input, contracts: input.contracts.map(contract => ({ ...contract, unit_cost_cents: 3100 })) };
    expect(draftForm(changed).view.props.model.lines[0].cost).toBe(typed ? "19.41" : "31.00");
  });

  describe("once a purchase order from it exists or may exist", () => {
    let cleanups: ((() => void) | undefined)[] = [];
    const leave = () => cleanups.forEach(cleanup => cleanup?.());
    const show = () => {
      harness.effects = [];
      const { view } = draftForm(blank);
      leave();
      cleanups = harness.effects.map(effect => effect());
      return view;
    };
    /** A reload or Back: the form starts again at the address it left behind. */
    const reopen = () => { remount(); return show(); };
    type Answer = "answered" | "refused" | "unanswered";
    /** Each command's answer. An unanswered one stays in Unresolved requests, as useCommandAction leaves it. */
    const answer = (answers: Record<string, Answer>) => harness.run.mockImplementation(async (name: string, payload: unknown, success?: (data: unknown) => void) => {
      if (answers[name] === "unanswered") beginRecovery(sessionStorage, harness.context, "/purchase-orders/new", name, payload);
      if (answers[name] !== "answered") return false;
      success?.({ id: "saved-id" });
      return true;
    });
    const resolveRequests = () => readRecoveries(sessionStorage, harness.context).forEach(request => finishRecovery(sessionStorage, request));
    beforeEach(() => {
      cleanups = [];
      vi.stubGlobal("window", { dispatchEvent() {}, history: { replaceState: (_state: unknown, _title: string, url: string) => {
        expect(url).toBe("/purchase-orders/new");
        harness.search = "";
      } } });
    });

    it("stays in the address while it is untouched and after a refused save, because nothing was ordered", async () => {
      show();
      expect(reopen().props.model).toMatchObject(filledIn);
      answer({ create_purchase_order: "refused" });
      await show().props.controls.saveAndSend();
      show();
      expect(harness.search).toBe(shortage);
      expect(reopen().props.model).toMatchObject(filledIn);
    });

    it("is not offered again after an unanswered save is resolved", async () => {
      answer({ create_purchase_order: "unanswered" });
      await show().props.controls.saveAndSend();
      expect(renderToStaticMarkup(show())).toContain("may be saved already");
      harness.search = shortage; // Opened from Planning again before the request is resolved.
      expect(renderToStaticMarkup(reopen())).toContain("may be saved already");
      resolveRequests();
      expect(reopen().props.model).toMatchObject(empty);
    });

    it("leaves an empty form and no error when an unanswered save is resolved without leaving the page", async () => {
      answer({ create_purchase_order: "unanswered" });
      await show().props.controls.saveAndSend();
      expect(show().props.locked).toBe(true);
      expect(harness.setError).not.toHaveBeenCalled();
      resolveRequests();
      expect(show().props).toMatchObject({ locked: false, model: empty });
      expect(harness.setError).toHaveBeenCalledWith(null);
    });

    it.each([false, true])("keeps an unanswered save's entries frozen when the tab cannot store them (typed first: %s)", async typed => {
      if (typed) show().props.controls.quantity(0, "13");
      const { setItem } = sessionStorage;
      sessionStorage.setItem = (key, value) => {
        if (key === kept) throw new Error("The quota has been exceeded.");
        setItem(key, value);
      };
      answer({ create_purchase_order: "unanswered" });
      await show().props.controls.saveAndSend();
      const view = show();
      expect(view.props).toMatchObject({ locked: true, model: typed ? { lines: [{ qty: "13" }] } : filledIn });
      expect(renderToStaticMarkup(view)).toContain("may be saved already");
      expect(harness.search).toBe("");
    });

    it.each(["unanswered", "refused"] as const)("is not offered again after Mark sent is %s, and the saved draft stays on screen until then", async sent => {
      answer({ create_purchase_order: "answered", send_purchase_order: sent });
      await show().props.controls.saveAndSend();
      expect(show().props).toMatchObject({ locked: true, model: filledIn, reason: "The draft is saved. Open it to mark it sent." });
      resolveRequests();
      expect(show().props).toMatchObject({ locked: true, model: filledIn });
      expect(reopen().props.model).toMatchObject(empty);
    });

    // Refreshed any sooner, the router loads the order's page twice before it shows.
    it.each([
      ["a sent order", { create_purchase_order: "answered", send_purchase_order: "answered" }, 1],
      ["a draft whose Mark sent is unanswered", { create_purchase_order: "answered", send_purchase_order: "unanswered" }, 1],
      ["a refused save", { create_purchase_order: "refused" }, 0],
    ] satisfies [string, Record<string, Answer>, number][])("refreshes only when it is left, after %s, so Planning does not offer an ordered shortage again", async (_name, answers, refreshes) => {
      answer(answers);
      await show().props.controls.saveAndSend();
      show();
      harness.run.mock.calls.forEach(([, , , options]) => expect(options).toEqual({ refresh: false }));
      expect(harness.refresh).not.toHaveBeenCalled();
      leave();
      expect(harness.refresh).toHaveBeenCalledTimes(refreshes);
    });

    it("is out of the address before a save leaves the page, so Back does not offer it again", async () => {
      answer({ create_purchase_order: "answered" });
      let left: string | undefined;
      harness.push.mockImplementation(() => { left = harness.search; });
      show();
      await draftForm(blank).form.props.onSubmit({ preventDefault() {} });
      expect(harness.push).toHaveBeenCalledWith("/purchase-orders");
      expect(left).toBe("");
      expect(reopen().props.model).toMatchObject(empty);
    });
  });
});

describe("live purchase draft recovery", () => {
  const remount = () => { harness.states = []; };
  it.each(["retry", "discard"])("retires a kept PO after an unanswered create is resolved by %s", async resolution => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    draftForm(input).controls.quantity(0, "3");
    let attempt: RecoveryAttempt;
    harness.run.mockImplementation(async (name, payload) => {
      attempt = beginRecovery(sessionStorage, harness.context, "/purchase-orders/new", name, payload).attempt;
      return false;
    });
    remount();
    await draftForm(input).controls.saveAndSend();
    expect(renderToStaticMarkup(draftForm(input).view)).toContain("may be saved already");
    remount();
    const pending = draftForm(input);
    expect(pending.view.props.locked).toBe(true);
    expect(renderToStaticMarkup(pending.view)).toContain("may be saved already");
    pending.controls.quantity(0, "9");
    expect(draftForm(input).view.props.model.lines[0].qty).toBe("3");
    if (resolution === "retry") finishRecovery(sessionStorage, attempt!);
    else discardRecovery(sessionStorage, harness.context, attempt!.requestId);
    remount();
    const resolved = draftForm(input);
    expect(resolved.view.props.model.vendor).toBe("");
    expect(sessionStorage.getItem("mgr:new-po:actor:brewery")).toBeNull();
    expect(renderToStaticMarkup(resolved.view)).not.toContain("Restored the purchase order");
  });
  it("keeps Start over available after editing restored entries and does not restore an empty form", () => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.quantity(0, "3");
    remount();
    draftForm(input).controls.quantity(0, "4");
    expect(renderToStaticMarkup(draftForm(input).view)).toContain("Start over");
    draftForm(input).controls.quantity(0, "");
    remount();
    expect(renderToStaticMarkup(draftForm(input).view)).not.toContain("Restored the purchase order");
    draftForm(input).controls.add();
    draftForm(input).controls.remove(1);
    remount();
    expect(renderToStaticMarkup(draftForm(input).view)).not.toContain("Restored the purchase order");
  });
  it("freezes a known saved PO after Mark sent fails and cannot keep edits as another new PO", async () => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    draftForm(input).controls.quantity(0, "3");
    remount();
    harness.run.mockImplementation(async (name, _payload, success) => {
      if (name === "send_purchase_order") return false;
      success?.({ id: "saved-id" });
      return true;
    });
    await draftForm(input).controls.saveAndSend();
    const saved = draftForm(input);
    expect(saved.view.props.locked).toBe(true);
    expect(saved.view.props.model.lines[0].qty).toBe("3");
    saved.controls.quantity(0, "8");
    expect(draftForm(input).view.props.model.lines[0].qty).toBe("3");
    remount();
    expect(draftForm(input).view.props.model.vendor).toBe("");
  });
  it.each(["create_purchase_order", "update_purchase_order"])("keeps the form off after %s succeeds before navigation (#2673)", succeeded => {
    harness.succeeded = succeeded;
    const { form, view } = draftForm();
    expect(view.props.submitting).toBe(true);
    form.props.onSubmit({ preventDefault() {} });
    expect(harness.run).not.toHaveBeenCalled();
  });
  it("allows a refused New PO to be edited and saved again (#2673)", async () => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    draftForm(input).controls.quantity(0, "3");
    harness.run.mockResolvedValue(false);
    await draftForm(input).controls.saveAndSend();
    draftForm(input).controls.quantity(0, "4");
    await draftForm(input).controls.saveAndSend();
    expect(harness.run.mock.calls.map(call => call[1].lines[0].qtyOrdered)).toEqual([3, 4]);
  });
  it("refuses another New PO save after success while navigation has not replaced the form (#2673)", () => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    draftForm(input).controls.quantity(0, "137");
    harness.run.mockImplementation(async (_name, _payload, success) => { success?.({ id: "saved-id" }); return true; });
    draftForm(input).form.props.onSubmit({ preventDefault() {} });
    const waitingForNavigation = draftForm(input);
    expect(waitingForNavigation.view.props.locked).toBe(true);
    expect(waitingForNavigation.view.props.reason).toContain("The draft is saved");
    waitingForNavigation.form.props.onSubmit({ preventDefault() {} });
    expect(harness.run).toHaveBeenCalledTimes(1);
  });
  it("preserves a saved spot line without adding the vendor's single active contract", () => {
    const input = { ...props, draft: { ...props.draft, lines: [{ ...props.draft.lines[0], contractId: null, cost: "" }] } };
    draftForm(input).form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0][1].lines[0]).toMatchObject({
      materialId: "tracked", qtyOrdered: 1.5, unitCostCents: undefined, contractId: undefined,
    });
  });
  it("preserves a saved contract when several are active or its original contract has ended", () => {
    const input = { ...props, contracts: [
      { ...props.contracts[0], ends_on: "2026-12-01" },
      { ...props.contracts[0], id: "current-a" },
      { ...props.contracts[0], id: "current-b" },
    ], draft: { ...props.draft, lines: [{ ...props.draft.lines[0], contractId: "contract" }] } };
    draftForm(input).form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0][1].lines[0]).toMatchObject({ qtyOrdered: 1.5, unitCostCents: 2850, contractId: "contract" });
  });
  it("does not reset saved spot identity or date when its vendor or material is picked again", () => {
    const input = { ...props, draft: { ...props.draft, lines: [{ ...props.draft.lines[0], contractId: null, cost: "" }] } };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    draftForm(input).form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0][1]).toMatchObject({
      expectedOn: props.draft.expectedOn, lines: [{ unitCostCents: undefined, contractId: undefined }],
    });
  });
  it("matches another vendor even when its contract price is the same as the saved price", () => {
    const input = { ...props, vendors: [...props.vendors, { ...props.vendors[0], id: "next" }],
      contracts: [...props.contracts, { ...props.contracts[0], id: "next-contract", vendor_id: "next" }],
      draft: { ...props.draft, lines: [{ ...props.draft.lines[0], contractId: "contract" }] } };
    draftForm(input).controls.vendor("next");
    draftForm(input).form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0][1].lines[0]).toMatchObject({ unitCostCents: 2850, contractId: "next-contract" });
  });
  it("matches a different material to its own active contract", () => {
    const input = { ...props, contracts: [...props.contracts, { ...props.contracts[0], id: "cans-contract", material_id: "untracked", unit_cost_cents: 1900 }],
      draft: { ...props.draft, lines: [{ ...props.draft.lines[0], contractId: "contract" }] } };
    draftForm(input).controls.material(0, "untracked");
    draftForm(input).form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0][1].lines[0]).toMatchObject({ materialId: "untracked", unitCostCents: 1900, contractId: "cans-contract" });
  });
  it("keeps restored fields on screen while the saved PO is being marked sent", async () => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    draftForm(input).controls.quantity(0, "3");
    remount();
    const sending = Promise.withResolvers<boolean>();
    const started = Promise.withResolvers<void>();
    harness.run.mockImplementation(async (name, _payload, success) => {
      if (name === "send_purchase_order") {
        started.resolve();
        return sending.promise;
      }
      success?.({ id: "saved-id" });
      return true;
    });
    const save = draftForm(input).controls.saveAndSend();
    await started.promise;
    const inProgress = draftForm(input).view;
    expect(inProgress.props.model.vendor).toBe("vendor");
    expect(inProgress.props.model.lines[0].qty).toBe("3");
    expect(inProgress.props.locked).toBe(true);
    sending.resolve(false);
    await save;
  });
  it.each([false, true])("revalidates automatic prices when the kept vendor disappears, preserving a typed override (%s)", typed => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    draftForm(input).controls.quantity(0, "3");
    if (typed) draftForm(input).controls.cost(0, "19.41");
    remount();
    const next = { ...input, vendors: [{ ...props.vendors[0], id: "next" }], contracts: [{ ...props.contracts[0], vendor_id: "next", unit_cost_cents: 3000 }] };
    expect(draftForm(next).view.props.model.lines[0].cost).toBe(typed ? "19.41" : "");
    draftForm(next).controls.vendor("next");
    expect(draftForm(next).view.props.model.lines[0].cost).toBe(typed ? "19.41" : "30.00");
  });
  it.each([null, 3100])("refreshes a restored auto price after a contract ends or changes (%s)", price => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    remount();
    const next = { ...input, contracts: price === null ? [] : [{ ...props.contracts[0], unit_cost_cents: price }] };
    expect(draftForm(next).view.props.model.lines[0].cost).toBe(price === null ? "" : "31.00");
  });
  it("shows zero available on an overdrawn contract and warns only for this PO's typed quantity", () => {
    const input = { ...props, draft: undefined, contracts: [{ ...props.contracts[0], qty_available: -5 }] };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    let line = draftForm(input).view.props.model.lines[0];
    expect(line.contractNote).toBe("0 sack left on contract MALT-1.");
    expect(line.contractWarning).toBeUndefined();
    draftForm(input).controls.quantity(0, "2");
    line = draftForm(input).view.props.model.lines[0];
    expect(line.contractWarning).toContain("2 sack more than contract MALT-1 covers");
  });
  it("restores all New PO fields in this tab and offers Start over", () => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.expected("2027-02-03");
    draftForm(input).controls.material(0, "tracked");
    draftForm(input).controls.quantity(0, "12.25");
    draftForm(input).controls.cost(0, "15.25");
    draftForm(input).controls.lot(0, "BOX-7");
    draftForm(input).controls.add();
    remount();
    const restored = draftForm(input);
    expect(restored.view.props.model).toMatchObject({
      vendor: "vendor", expected: "2027-02-03",
      lines: [{ materialId: "tracked", qty: "12.25", cost: "15.25", lot: "BOX-7" }, { materialId: "", qty: "", cost: "" }],
    });
    expect(renderToStaticMarkup(restored.view)).toContain("Restored the purchase order you had not saved.");
    const notice = restored.view.props.messages.props.children[0];
    notice.props.onStartOver();
    remount();
    expect(draftForm(input).view.props.model).toMatchObject({ vendor: "", expected: "", lines: [{ materialId: "", qty: "", cost: "" }] });
  });
  it.each(["actorId", "breweryId"] as const)("never restores another %s's New PO", field => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    harness.context = { ...harness.context, [field]: "other" };
    remount();
    expect(draftForm(input).view.props.model.vendor).toBe("");
  });
  it("asks again for choices no longer offered and leaves Edit PO on its saved data", () => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    draftForm(input).controls.quantity(0, "3");
    remount();
    expect(draftForm({ ...input, vendors: [], materials: [] }).view.props.model).toMatchObject({
      vendor: "", lines: [{ materialId: "", qty: "3", cost: "" }],
    });
    remount();
    expect(draftForm().view.props.model.lines[0].qty).toBe("1.5");
  });
  it.each([false, true])("clears the kept PO as soon as saving succeeds, even if sending fails (%s)", async send => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    draftForm(input).controls.quantity(0, "3");
    harness.run.mockImplementation(async (name, _input, success) => {
      if (name === "send_purchase_order") return false;
      success?.({ id: "saved" });
      return true;
    });
    if (send) await draftForm(input).controls.saveAndSend();
    else draftForm(input).form.props.onSubmit({ preventDefault() {} });
    remount();
    expect(draftForm(input).view.props.model.vendor).toBe("");
  });
  it("adds together every line using the same contract without blocking a save", () => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    draftForm(input).controls.quantity(0, "1.5");
    draftForm(input).controls.add();
    draftForm(input).controls.material(1, "tracked");
    draftForm(input).controls.quantity(1, "1.5");
    const { view, form } = draftForm(input);
    expect(view.props.reason).toBeNull();
    for (const line of view.props.model.lines) {
      expect(line.contractNote).toBe("2 sack left on contract MALT-1.");
      expect(line.contractWarning).toBe("1 sack more than contract MALT-1 covers. The vendor may charge a different price for it.");
    }
    form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0][1].lines).toHaveLength(2);
  });
  it("keeps a failed save and warns honestly when tab storage cannot be read or written", async () => {
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor("vendor");
    draftForm(input).controls.material(0, "tracked");
    draftForm(input).controls.quantity(0, "3");
    harness.run.mockResolvedValue(false);
    await draftForm(input).controls.saveAndSend();
    remount();
    expect(draftForm(input).view.props.model.lines[0].qty).toBe("3");
    vi.spyOn(sessionStorage, "getItem").mockImplementation(() => { throw new Error("Storage denied"); });
    remount();
    expect(renderToStaticMarkup(draftForm(input).view)).toContain("could not be restored");
    vi.spyOn(sessionStorage, "setItem").mockImplementation(() => { throw new Error("Storage denied"); });
    draftForm(input).controls.quantity(0, "7");
    const view = draftForm(input).view;
    expect(view.props.model.lines[0].qty).toBe("7");
    expect(renderToStaticMarkup(view)).toContain("could not be kept in this tab");
  });
  it.each([0, 2])("leaves contract notes out when %i contracts apply", count => {
    const input = { ...props, contracts: Array.from({ length: count }, (_, index) => ({ ...props.contracts[0], id: `contract-${index}` })) };
    const line = draftForm(input).view.props.model.lines[0];
    expect(line.contractNote).toBeUndefined();
    expect(line.contractWarning).toBeUndefined();
  });
  it("shows available contract quantities without warning until the total goes over", () => {
    const input = { ...props, contracts: [{ ...props.contracts[0], qty_available: 1.5 }] };
    const line = draftForm(input).view.props.model.lines[0];
    expect(line.contractNote).toBe("1.5 sack left on contract MALT-1.");
    expect(line.contractWarning).toBeUndefined();
  });
  it("shows quantity and cost corrections in their labelled fields only after blur", () => {
    const model = { vendors: [], materials: [], vendor: "", expected: "", lines: [{ key: "a", materialId: "", qty: "-4", cost: "-3" }] };
    const edit = vi.spyOn(E, "edit");
    try {
      NewPoView({ model, controls: draftControls() });
      const quantity = edit.mock.calls.find(([label]) => label === "Quantity")?.[4];
      expect(quantity?.error).toBeUndefined();
      quantity?.onBlur?.({} as React.FocusEvent<HTMLInputElement>);
      harness.cursor = 0;
      const markup = renderToStaticMarkup(createElement(NewPoView, { controls: draftControls(), model }));
      expect(markup).toMatch(/<label[^>]*>Quantity<\/label>/);
      expect(markup).toMatch(/<label[^>]*>Unit cost \(\$\)<\/label>/);
      expect(markup).toContain('aria-describedby="purchase-qty-0-error"');
      expect(markup).toContain('aria-describedby="purchase-cost-0-error"');
      expect(markup).toMatch(/id="purchase-qty-0-error"[^>]*>Enter a quantity above zero\./);
      expect(markup).toMatch(/id="purchase-cost-0-error"[^>]*>Enter a cost of zero or more\./);
    } finally { edit.mockRestore(); }
  });
  it("creates a draft from entered lines without pretending it was sent", () => {
    harness.run.mockImplementation(async (_name, _input, success) => { success?.({ id: "created" }); return true; });
    const input = { ...props, draft: undefined };
    draftForm(input).controls.vendor?.("vendor");
    draftForm(input).controls.material?.(0, "tracked");
    draftForm(input).controls.quantity?.(0, "2.25");
    draftForm(input).form.props.onSubmit({ preventDefault() {} });
    // Wednesday 2026-12-30 plus the vendor's 3 business days is Monday 2027-01-04.
    expect(harness.run.mock.calls[0].slice(0, 2)).toEqual(["create_purchase_order", {
      vendorId: "vendor", expectedOn: "2027-01-04",
      lines: [{ materialId: "tracked", qtyOrdered: 2.25, unitCostCents: 2850, contractId: "contract", expectedLotCode: undefined }],
    }]);
    expect(harness.run).toHaveBeenCalledTimes(1);
    expect(harness.push).toHaveBeenCalledWith("/purchase-orders");
  });
  it("starts a label line on Edit PO at the label's own price, and notes lines priced against the break", () => {
    const label = { id: "label", name: "Label · Bird #3", purchase_uom: "each", purchase_uom_factor: 1, lot_tracked: false, default_vendor_id: "vendor", purchase_unit_cost_cents: 8.25, label: true };
    const input = { ...props, materials: [...props.materials, label],
      labelPrices: { label_price_per_1000_cents: 8250, label_break_qty: 10000, label_break_price_per_1000_cents: 7500 },
      draft: { ...props.draft, lines: [{ materialId: "untracked", qty: "9800", cost: "", lot: "" }] } };
    draftForm(input).controls.material(0, "label");
    expect(draftForm(input).view.props.model.lines[0]).toMatchObject({ materialId: "label", cost: "0.0825" });
    expect(draftForm(input).view.props.model.breakNote).toBeUndefined();
    draftForm(input).controls.cost(0, "0.075");
    expect(draftForm(input).view.props.model.breakNote)
      .toBe("9,800 labels is under the 10,000 break. 1 line is priced at the break price; the regular price is $82.50 per 1,000.");
  });
  it("checks the label break in individual labels but saves the entered pack quantity and price", () => {
    const input = { ...props, materials: [{ ...props.materials[0], label: true, purchase_uom_factor: 1000 }],
      labelPrices: { label_price_per_1000_cents: 8250, label_break_qty: 10000, label_break_price_per_1000_cents: 7500 },
      draft: { ...props.draft, lines: [{ materialId: "untracked", qty: "12", cost: "82.50", lot: "" }] } };
    expect(draftForm(input).view.props.model.breakNote)
      .toBe("12,000 labels is at or over the 10,000 break. 1 line is priced above the break price of $75.00 per 1,000.");
    draftForm(input).controls.cost(0, "75");
    expect(draftForm(input).view.props.model.breakNote).toBeUndefined();
    draftForm(input).controls.quantity(0, "9.8");
    const { form, view } = draftForm(input);
    expect(view.props.model.breakNote).toContain("9,800 labels is under the 10,000 break");
    expect(renderToStaticMarkup(view)).toContain("= $75.00 per 1,000");
    form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0][1].lines).toMatchObject([{ qtyOrdered: 9.8, unitCostCents: 7500 }]);
  });
  it("updates decimal quantities and cents, then sends the saved ID rather than the input draft ID", async () => {
    harness.run.mockImplementation(async (_name, _input, success) => { success?.({ id: "saved-id" }); return true; });
    const { controls } = draftForm();
    await controls.saveAndSend?.();
    expect(harness.run.mock.calls[0].slice(0, 2)).toEqual(["update_purchase_order", {
      poId: "draft", vendorId: "vendor", expectedOn: "2027-01-02",
      lines: [{ materialId: "tracked", qtyOrdered: 1.5, unitCostCents: 2850, contractId: "contract", expectedLotCode: "MALT-1" }],
    }]);
    expect(harness.run.mock.calls[1].slice(0, 2)).toEqual(["send_purchase_order", { poId: "saved-id", sentVia: "mailto" }]);
    expect(harness.push).toHaveBeenCalledWith("/purchase-orders/saved-id");
  });
  it("never sends or navigates when saving fails", async () => {
    harness.run.mockResolvedValue(false);
    await draftForm().controls.saveAndSend?.();
    expect(harness.run).toHaveBeenCalledTimes(1);
    expect(harness.push).not.toHaveBeenCalled();
  });
  it("exposes the saved draft after send failure and prevents another save from either verb", async () => {
    harness.run.mockImplementation(async (name, _input, success) => {
      if (name === "send_purchase_order") { harness.error = "Send refused"; return false; }
      success?.({ id: "saved-id" }); return true;
    });
    await draftForm().controls.saveAndSend?.();
    const { form, view, controls } = draftForm();
    expect(view.props.reason).toBe("The draft is saved. Open it to mark it sent.");
    expect(view.props.messages.props.children[1].props.error).toContain("The draft is saved, but it was not marked sent: Send refused");
    expect(renderToStaticMarkup(view.props.messages.props.children[2])).toContain('href="/purchase-orders/saved-id"');
    await controls.saveAndSend?.();
    form.props.onSubmit({ preventDefault() {} });
    expect(harness.run).toHaveBeenCalledTimes(2);
    expect(harness.push).not.toHaveBeenCalled();
  });
  it("keeps a saved inactive vendor and its expected date when reselected", () => {
    const first = draftForm();
    expect(first.view.props.model.vendor).toBe("vendor");
    expect(first.view.props.model.materials.map((material: { id: string }) => material.id)).toEqual(["tracked", "untracked"]);
    first.controls.vendor?.("vendor");
    expect(draftForm().view.props.model.expected).toBe("2027-01-02");
  });
  it.each([0, 2])("does not guess a contract when %i contracts are active", count => {
    const input = { ...props, contracts: Array.from({ length: count }, (_, index) => ({ ...props.contracts[0], id: `contract-${index}` })) };
    harness.run.mockResolvedValue(true);
    draftForm(input).form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0][1].lines).toEqual([{
      materialId: "tracked", qtyOrdered: 1.5, unitCostCents: 2850, contractId: undefined, expectedLotCode: "MALT-1",
    }]);
  });
  it("defaults a newly picked material's contract cost but preserves an operator override", () => {
    draftForm().controls.cost?.(0, "19.41");
    draftForm().controls.material?.(0, "untracked");
    expect(draftForm().view.props.model.lines[0]).toMatchObject({ materialId: "untracked", cost: "19.41", lot: undefined });
    draftForm().controls.cost?.(0, "");
    draftForm().controls.material?.(0, "tracked");
    expect(draftForm().view.props.model.lines[0]).toMatchObject({ materialId: "tracked", cost: "28.50", lot: "" });
  });
  it("sends a price under a cent per unit exactly, without rounding it to a whole cent", () => {
    draftForm().controls.material?.(0, "untracked");
    draftForm().controls.cost?.(0, "0.0825");
    draftForm().form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0][1].lines[0]).toMatchObject({ materialId: "untracked", unitCostCents: 8.25 });
  });
  it("does not save a price with a seventh decimal place", () => {
    draftForm().controls.cost?.(0, "0.0825001");
    draftForm().form.props.onSubmit({ preventDefault() {} });
    expect(harness.run).not.toHaveBeenCalled();
  });
});

it("requires explicit Bill confirmation, keeps a failed attempt open, and closes only after success", async () => {
  const post = vi.fn().mockResolvedValue(false);
  const model = {
    title: "Receipt", status: "received", stillOwed: "Nothing owed", tape: [], info: "Committed receipt",
    bill: { receiptId: "receipt", status: "not_posted" as const, action: "post" as const },
  };
  const dialog = () => {
    harness.cursor = 0;
    const view = ReceiptView({ model, onPostBill: post });
    return view.props.children
      .flatMap((child: React.ReactNode) => isValidElement<{ children?: React.ReactNode }>(child) ? child.props.children : [])
      .find((child: React.ReactNode) => isValidElement(child) && child.type === CommandForm);
  };
  expect(post).not.toHaveBeenCalled();
  dialog().props.onOpenChange(true);
  const confirmation = dialog();
  expect(confirmation.props.open).toBe(true);
  const footer = confirmation.props.children.props.children.find((child: React.ReactElement) => isValidElement(child) && child.type === CommandFormFooter);
  await footer.props.children.props.onClick();
  expect(post).toHaveBeenCalledTimes(1);
  expect(dialog().props.open).toBe(true);
  post.mockResolvedValue(true);
  await footer.props.children.props.onClick();
  expect(dialog().props.open).toBe(false);
});

describe("live Bill recovery", () => {
  const model = {
    title: "Receipt", status: "received", stillOwed: "Nothing owed", tape: [], info: "Committed receipt",
    bill: { receiptId: "frozen", status: "pending" as const, action: "retry" as const },
  };
  it("retries the exact recovered command and request ID without rebuilding a Bill attempt", async () => {
    harness.pending = { input: { receiptId: "frozen", newAttemptReason: "corrected" }, requestId: "original-command" };
    harness.run.mockResolvedValue(true);
    const view = ReceiptBillAdapter({ model });
    expect(await view.props.onPostBill()).toBe(true);
    expect(harness.run).toHaveBeenCalledWith("post_receipt_bill", harness.pending.input, undefined, {
      target: "receipt-bill:frozen", requestId: "original-command", refresh: false,
    });
  });
  it("does not post before recovery is loaded or when the role has no Bill action", async () => {
    harness.pending = undefined;
    const loading = ReceiptBillAdapter({ model });
    expect(loading.props.busy).toBe(true);
    expect(await loading.props.onPostBill()).toBe(false);
    expect(harness.run).not.toHaveBeenCalled();
    const denied = ReceiptBillAdapter({ model: { ...model, bill: { receiptId: "frozen", status: "pending" } } });
    expect(denied.props.onPostBill).toBeUndefined();
  });
});

const receiptProps = {
  poId: "po", today: "2026-12-30", locations: [{ id: "loc", name: "Warehouse" }, { id: "other", name: "Cold room" }],
  bins: [{ id: "bin", location_id: "loc", name: "Shelf" }, { id: "cold", location_id: "other", name: "Cold shelf" }],
  onHand: [{ material_id: "malt", location_id: "loc", bin_id: "bin", qty: 20 }],
  lines: [{ id: "line", material_id: "malt", qty_ordered: 4, qty_received: 0, qty_open: 4, expected_lot_code: "NL26-M123", unit_cost_cents: 2850,
    material: { name: "Malt", purchase_uom: "sack", purchase_uom_factor: 55, base_uom: "lb", lot_tracked: true } }],
  model: { title: "PO-0001", state: "sent", closure: "cancel" as const },
};
function receiptForm(input: Parameters<typeof ReceiveForm>[0] = receiptProps) {
  harness.cursor = 0;
  const tree = ReceiveForm(input);
  const [form, closure] = tree.props.children;
  const view = form.props.children;
  const controls: ReceivePoControls = view.props.controls;
  return { form, closure, view, controls };
}
describe("live receiving commands", () => {
  it.each(["receive_purchase_order", "correct_purchase_receipt"])("holds a successful %s while the receipt page opens (#2673)", succeeded => {
    harness.succeeded = succeeded;
    const { form, view } = receiptForm();
    expect(view.props.submitting).toBe(true);
    form.props.onSubmit({ preventDefault() {} });
    expect(harness.run).not.toHaveBeenCalled();
  });
  it("still allows receiving after marking the PO sent (#2673)", () => {
    harness.succeeded = "send_purchase_order";
    const { form, view } = receiptForm();
    expect(view.props.submitting).toBe(false);
    form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0][0]).toBe("receive_purchase_order");
  });
  it("keeps a refused receipt editable for another save (#2673)", () => {
    harness.run.mockReturnValue(false);
    receiptForm().form.props.onSubmit({ preventDefault() {} });
    harness.error = "Check the lot";
    receiptForm().controls.lot("line", "CORRECT-LOT");
    const retry = receiptForm();
    expect(retry.view.props.submitting).toBe(false);
    retry.form.props.onSubmit({ preventDefault() {} });
    expect(harness.run).toHaveBeenCalledTimes(2);
    expect(harness.run.mock.calls[1][1].lines[0].lotCode).toBe("CORRECT-LOT");
  });
  it("previews the actual purchase-unit price, falling back to the ordered price when blank", () => {
    receiptForm().controls.cost("line", "15.25");
    expect(receiptForm().view.props.model.tape[0][1]).toContain("$15.25/sack");
    receiptForm().controls.cost("line", "");
    expect(receiptForm().view.props.model.tape[0][1]).toContain("$28.50/sack");
  });
  it("uses the fullest bin of the first open material with stock, not the largest quantity across units", () => {
    const line = receiptProps.lines[0];
    const input = { ...receiptProps,
      lines: [line, { ...line, id: "second", material_id: "hops" }, { ...line, id: "third", material_id: "cans" }],
      onHand: [
        { ...receiptProps.onHand[0], qty: 0 },
        { material_id: "cans", location_id: "loc", bin_id: "bin", qty: 5000 },
        { material_id: "hops", location_id: "loc", bin_id: "bin", qty: 1 },
        { material_id: "hops", location_id: "other", bin_id: "cold", qty: 2 },
      ] };
    expect(receiptForm(input).view.props.model).toMatchObject({ locationId: "other", binId: "cold" });
  });
  it("requires a choice without positive stock at multiple locations", () => {
    const input = { ...receiptProps, onHand: [{ ...receiptProps.onHand[0], qty: -1 }] };
    const { view, form } = receiptForm(input);
    expect(view.props.model).toMatchObject({ locationId: "", binId: "" });
    form.props.onSubmit({ preventDefault() {} });
    expect(harness.run).not.toHaveBeenCalled();
  });
  it("prefills the only location even without stock", () => {
    const input = { ...receiptProps, locations: receiptProps.locations.slice(1), onHand: [] };
    expect(receiptForm(input).view.props.model).toMatchObject({ locationId: "other", binId: "cold" });
  });
  it("says an untouched line posts the amount due, on a receipt and not on a correction", () => {
    const rule = "Every line starts at the amount due. Change it to what you counted, or clear it to leave the line out.";
    expect(receiptForm().view.props.model.info).toContain(rule);
    expect(receiptForm({ ...receiptProps, model: { title: "Correct receipt", state: "correction" } }).view.props.model.info).not.toContain(rule);
  });
  it.each(["received", "cancelled"])("refuses a receipt submission in %s state", state => {
    receiptForm({ ...receiptProps, model: { title: "Closed PO", state } }).form.props.onSubmit({ preventDefault() {} });
    expect(harness.run).not.toHaveBeenCalled();
  });
  it.each([
    ["draft", "ordered 4 sack · $1,450.00/sack"],
    ["received", "ordered 4 sack · received 4 sack · still due 0 sack · $1,450.00/sack"],
  ])("prices each line of a %s order (#2466)", (state, detail) => {
    const line = { ...receiptProps.lines[0], qty_ordered: 4, qty_received: state === "draft" ? 0 : 4, qty_open: state === "draft" ? 4 : 0, unit_cost_cents: 145000, expected_lot_code: null };
    const { view } = receiptForm({ ...receiptProps, model: { title: "PO-0001", state }, lines: [line] });
    expect(view.props.model.lines[0]).toMatchObject({ detail, total: "$5,800.00" });
  });
  it("does not post just the valid lines when another count has a fifth decimal", () => {
    const input = { ...receiptProps, lines: [...receiptProps.lines, { ...receiptProps.lines[0], id: "second" }] };
    receiptForm(input).controls.quantity("second", "2.00001");
    const { form, view } = receiptForm(input);
    expect(view.props.model.tape).toHaveLength(1);
    form.props.onSubmit({ preventDefault() {} });
    expect(harness.run).not.toHaveBeenCalled();
  });
  it("sends every correction count with its reason and leaves frozen lot years alone", () => {
    const input = { ...receiptProps, correctionReceiptId: "original", model: {
      title: "Correct receipt", state: "correction", locationId: "loc", binId: "bin",
    } };
    receiptForm(input).form.props.onSubmit({ preventDefault() {} });
    expect(harness.run).not.toHaveBeenCalled();
    receiptForm(input).controls.reason?.("Two sacks counted twice");
    receiptForm(input).controls.quantity?.("line", "2");
    receiptForm(input).form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0].slice(0, 2)).toEqual(["correct_purchase_receipt", {
      receiptId: "original", reason: "Two sacks counted twice", locationId: "loc", binId: "bin",
      lines: [{ poLineId: "line", qtyCounted: 2, unitCostCents: 2850, lotCode: "NL26-M123", bestBy: undefined, cropYear: undefined }],
    }]);
  });
  it("closes only the outstanding remainder through its reason-bearing sibling form", () => {
    const input = { ...receiptProps, model: { title: "Partial PO", state: "partially_received", closure: "short" as const } };
    receiptForm(input).controls.closureReason?.("Remainder unavailable");
    receiptForm(input).closure.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0].slice(0, 2)).toEqual(["close_purchase_order_short", { poId: "po", reason: "Remainder unavailable" }]);
  });
  it("posts partial counts and actual costs to the selected bin, then opens the committed receipt", () => {
    harness.run.mockImplementation((_name, _input, success) => { success?.({ receipt_id: "receipt" }); return Promise.resolve(true); });
    receiptForm().controls.quantity?.("line", "1.5");
    receiptForm().controls.cost?.("line", "19.41");
    receiptForm().controls.location?.("other");
    const { form, view } = receiptForm();
    expect(view.props.model.binId).toBe("cold");
    expect(view.props.model.tape[0][0]).toContain("+82.5 lb Malt");
    form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0].slice(0, 2)).toEqual(["receive_purchase_order", {
      poId: "po", locationId: "other", binId: "cold", receivedOn: "2026-12-30",
      lines: [{ poLineId: "line", qtyCounted: 1.5, unitCostCents: 1941, lotCode: "NL26-M123", bestBy: undefined, cropYear: 2026 }],
    }]);
    expect(harness.push).toHaveBeenCalledWith("/purchase-orders/po?receipt=receipt");
  });
  it("keeps closure in a sibling form, requires a reason, and never receives when it is submitted", () => {
    receiptForm().closure.props.onSubmit({ preventDefault() {} });
    expect(harness.run).not.toHaveBeenCalled();
    receiptForm().controls.closureReason?.("Vendor cancelled");
    receiptForm().closure.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0].slice(0, 2)).toEqual(["cancel_purchase_order", { poId: "po", reason: "Vendor cancelled" }]);
  });
  it("does not navigate on receipt failure and keeps the operator's counts available", () => {
    harness.run.mockResolvedValue(false);
    receiptForm().controls.quantity?.("line", "2.25");
    receiptForm().form.props.onSubmit({ preventDefault() {} });
    expect(harness.push).not.toHaveBeenCalled();
    expect(receiptForm().view.props.model.lines[0].qty).toBe("2.25");
  });
  it("prefills a price under a cent as typed and receives it unrounded", () => {
    const input = { ...receiptProps, lines: [{ ...receiptProps.lines[0], unit_cost_cents: 8.25 }] };
    expect(receiptForm(input).view.props.model.lines[0].cost).toBe("0.0825");
    receiptForm(input).controls.quantity?.("line", "3120");
    receiptForm(input).form.props.onSubmit({ preventDefault() {} });
    expect(harness.run.mock.calls[0][1].lines[0]).toMatchObject({ poLineId: "line", qtyCounted: 3120, unitCostCents: 8.25 });
  });
});
