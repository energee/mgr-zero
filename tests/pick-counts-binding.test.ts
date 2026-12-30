// Live Pick/Short callbacks retain unsaved counts without committing them first;
// Short opens its sheet over Pick, so the working counts never leave the page.
import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { PickView } from "@/components/mgr/views/pick";
import type { ShortPickView } from "@/components/mgr/views/short-pick";
const action = vi.hoisted(() => ({ run: vi.fn(), setError: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: action.push, refresh: action.refresh }) }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({ ...action, busy: false, error: null }) }));
let submit: (event: { preventDefault: () => void }) => void;
let sheet: { type: unknown; props: { snapshot: { line: { id: string; qty_picked: number } }; onClose: () => void; onSaved: () => void; onChanged: (message: string) => void } } | undefined;
/** PickForm's hooks run as this harness's own, so an onShort during render re-renders it with the sheet open. */
function PickHarness({ shortLine }: { shortLine?: string }) {
  const element = PickForm({ snapshot });
  const [form, open] = element.props.children;
  if (shortLine && !open) form.props.children.props.onShort(shortLine);
  sheet = open || undefined;
  submit = form.props.onSubmit;
  return element;
}
let pick: ComponentProps<typeof PickView>;
let short: ComponentProps<typeof ShortPickView>;
vi.mock("@/components/mgr/views/pick", () => ({ PickView: (props: typeof pick) => { pick = props; return null; } }));
vi.mock("@/components/mgr/views/short-pick", () => ({ ShortPickView: (props: typeof short) => { short = props; return null; } }));
import { PickForm } from "@/app/(app)/orders/[id]/pick-form";
import { ShortPickForm } from "@/app/(app)/orders/[id]/short-pick-form";
const close = vi.fn(), saved = vi.fn(), changed = vi.fn();
function ShortHarness() {
  const element = ShortPickForm({ snapshot: { order: snapshot.order, line: snapshot.lines[0], locations: [] }, onClose: close, onSaved: saved, onChanged: changed });
  const form = element.props.children;
  const props = form.props.children.props as typeof short;
  if (!props.reasonValue) props.onReason!("Fictional shortage");
  submit = form.props.onSubmit;
  return element;
}
const snapshot = { backHref: "/orders/order", order: { id: "order", order_no: 1, from_location_id: "source", customers: null }, lines: [
  { id: "short", sku_id: "a", qty_ordered: 5, qty_picked: 2, skus: null },
  { id: "other", sku_id: "b", qty_ordered: 8, qty_picked: 6, skus: null },
], locations: [] };
const key = "mgr:pick-counts:actor:brewery:order";
beforeEach(() => {
  vi.clearAllMocks();
  const values = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } });
});
afterEach(() => vi.unstubAllGlobals());

it("opens Short pick as a sheet over Pick with the line's working count, without leaving or a record_pick (#1503)", () => {
  renderToStaticMarkup(createElement(PickHarness));
  expect(sheet).toBeUndefined();
  pick.onQuantity!("other", "4");
  renderToStaticMarkup(createElement(PickHarness, { shortLine: "short" }));
  expect(sheet?.type).toBe(ShortPickForm);
  expect(sheet?.props.snapshot.line).toMatchObject({ id: "short", qty_picked: 2 });
  expect(JSON.parse(sessionStorage.getItem(key)!)).toMatchObject({ other: { value: "4" } });
  expect(action.push).not.toHaveBeenCalled();
  expect(action.run).not.toHaveBeenCalled();
});

it("retires working counts only after a successful Done picking", () => {
  renderToStaticMarkup(createElement(PickHarness));
  pick.onQuantity!("other", "6");
  submit({ preventDefault() {} });
  expect(sessionStorage.getItem(key)).not.toBeNull();
  expect(action.push).not.toHaveBeenCalled();
  const committed = action.run.mock.calls[0][2] as () => void;
  committed();
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(action.push).toHaveBeenCalledWith("/orders/order");
});

it("blocks another Done picking after commit while navigation is pending", () => {
  renderToStaticMarkup(createElement(PickHarness));
  submit({ preventDefault() {} });
  (action.run.mock.calls[0][2] as () => void)();
  submit({ preventDefault() {} });
  expect(action.run).toHaveBeenCalledOnce();
});

it("reads the order again when Done picking is refused, not when its outcome is unknown (#2783)", () => {
  renderToStaticMarkup(createElement(PickHarness));
  submit({ preventDefault() {} });
  const { onFailure } = action.run.mock.calls[0][3] as { onFailure: (failure: { kind: string }) => void };
  onFailure({ kind: "unknown" });
  expect(action.refresh).not.toHaveBeenCalled();
  onFailure({ kind: "definitive" });
  expect(action.refresh).toHaveBeenCalledOnce();
});

it("sends the ordered quantity each count was made against (#2707)", () => {
  renderToStaticMarkup(createElement(PickHarness));
  submit({ preventDefault() {} });
  expect(action.run.mock.calls[0][1]).toEqual({ orderId: "order", picks: [{ lineId: "short", qty: 2, ordered: 5 }, { lineId: "other", qty: 6, ordered: 8 }] });
  action.run.mockClear();
  renderToStaticMarkup(createElement(ShortHarness));
  submit({ preventDefault() {} });
  expect(action.run.mock.calls[0][1]).toMatchObject({ lineId: "short", qtyPicked: 2, ordered: 5 });
});

it("reads the order again when Short is refused, and hands a conflict to Pick (#2707)", () => {
  renderToStaticMarkup(createElement(ShortHarness));
  submit({ preventDefault() {} });
  const { onFailure } = action.run.mock.calls[0][3] as { onFailure: (failure: { kind: string; code?: string; message: string }) => void };
  onFailure({ kind: "unknown", message: "No answer" });
  expect(action.refresh).not.toHaveBeenCalled();
  onFailure({ kind: "definitive", message: "order is cancelled" });
  expect(action.refresh).toHaveBeenCalledOnce();
  expect(changed).not.toHaveBeenCalled();
  onFailure({ kind: "definitive", code: "conflict", message: "This order was changed" });
  expect(changed).toHaveBeenCalledWith("This order was changed");
  expect(close).not.toHaveBeenCalled();
});

it("closes Short on a conflict and says why on Pick, so the old count cannot be sent again (#2707)", () => {
  /** Opens Short, has it refused, and draws Pick once more. */
  let step = 0;
  function RefusedHarness() {
    const element = PickForm({ snapshot });
    const [form, open] = element.props.children;
    sheet = open || undefined;
    if (step === 0) { step = 1; form.props.children.props.onShort("short"); }
    else if (step === 1) { step = 2; sheet!.props.onChanged("This order was changed"); }
    return element;
  }
  renderToStaticMarkup(createElement(RefusedHarness));
  expect(sheet).toBeUndefined();
  expect(action.setError).toHaveBeenLastCalledWith("This order was changed");
});

it("holds Done picking after a saved Short until the order is read again, so the old ordered quantity is not sent (#2707)", () => {
  let step = 0;
  const held: (boolean | undefined)[] = [];
  /** Opens Short, saves it, submits before the refresh, then draws the refreshed lines. */
  function SavedHarness() {
    const [lines, setLines] = useState(snapshot.lines);
    const element = PickForm({ snapshot: { ...snapshot, lines } });
    const [form, open] = element.props.children;
    held.push(form.props.children.props.disabled);
    step++;
    if (step === 1) form.props.children.props.onShort("short");
    else if (step === 2) (open as NonNullable<typeof sheet>).props.onSaved();
    else if (step === 3) {
      form.props.onSubmit({ preventDefault() {} });
      expect(action.run).not.toHaveBeenCalled();
      setLines([{ ...lines[0], qty_ordered: 2 }, lines[1]]);
    } else form.props.onSubmit({ preventDefault() {} });
    return element;
  }
  renderToStaticMarkup(createElement(SavedHarness));
  expect(held.slice(0, 4)).toEqual([false, false, true, false]);
  expect(action.run.mock.calls[0][1]).toMatchObject({ picks: [{ lineId: "short", qty: 2, ordered: 2 }, { lineId: "other", qty: 6, ordered: 8 }] });
});

it("keeps sending the ordered quantity Short opened with, however often it is tapped after a refresh (#2707)", () => {
  /** Draws Short at 5 ordered, then again after a coworker's raise to 6. */
  let ordered = 5;
  function RaisedHarness() {
    const element = ShortPickForm({ snapshot: { order: snapshot.order, line: { ...snapshot.lines[0], qty_ordered: ordered }, locations: [] }, onClose: close, onSaved: saved, onChanged: changed });
    const form = element.props.children;
    if (!form.props.children.props.reasonValue) form.props.children.props.onReason("Fictional shortage");
    ordered = 6;
    submit = form.props.onSubmit;
    return element;
  }
  renderToStaticMarkup(createElement(RaisedHarness));
  submit({ preventDefault() {} });
  expect(action.run.mock.calls[0][1]).toMatchObject({ qtyPicked: 2, ordered: 5 });
});

it("draws a line added first while Pick was open at its ordered quantity, before its count is read (#2783)", () => {
  let lines = snapshot.lines;
  function AddedHarness() {
    const element = PickForm({ snapshot: { ...snapshot, lines } });
    const view = element.props.children[0].props.children.props as typeof pick;
    pick = view;
    if (lines === snapshot.lines) {
      lines = [{ id: "added", sku_id: "c", qty_ordered: 7, qty_picked: null as unknown as number, skus: null }, ...snapshot.lines];
      view.onQuantity!("other", "4");
    }
    return element;
  }
  renderToStaticMarkup(createElement(AddedHarness));
  expect(pick.model.lines.map(line => [line.key, String(line.qty)])).toEqual([["added", "7"], ["short", "2"], ["other", "4"]]);
});

it("keeps a committed pick open without repeating the command when draft cleanup fails", () => {
  renderToStaticMarkup(createElement(PickHarness));
  pick.onQuantity!("other", "4");
  submit({ preventDefault() {} });
  const remove = vi.spyOn(sessionStorage, "removeItem").mockImplementation(() => { throw Error("blocked"); });
  const committed = action.run.mock.calls[0][2] as () => void;
  expect(committed).not.toThrow();
  expect(action.push).not.toHaveBeenCalled();
  submit({ preventDefault() {} });
  expect(action.run).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();
  expect(action.setError).toHaveBeenCalledOnce();
});

it("keeps a committed Short open without repeating the command when draft cleanup fails", () => {
  renderToStaticMarkup(createElement(ShortHarness));
  submit({ preventDefault() {} });
  vi.spyOn(sessionStorage, "getItem").mockImplementation(() => { throw Error("blocked"); });
  const committed = action.run.mock.calls[0][2] as () => void;
  expect(committed).not.toThrow();
  expect(saved).not.toHaveBeenCalled();
  expect(action.push).not.toHaveBeenCalled();
  submit({ preventDefault() {} });
  expect(action.run).toHaveBeenCalledOnce();
  expect(action.setError).toHaveBeenCalledOnce();
});

it("applies consecutive quantity edits without losing the first observation", () => {
  renderToStaticMarkup(createElement(PickHarness));
  pick.onQuantity!("short", "1");
  pick.onQuantity!("other", "4");
  expect(JSON.parse(sessionStorage.getItem(key)!)).toMatchObject({ short: { value: "1" }, other: { value: "4" } });
});

it("keeps the existing explicit shortage reason guard", () => {
  // The sheet portals its body, which a static render leaves out; read the view's props from the tree.
  function Harness() {
    const element = ShortPickForm({ snapshot: { order: snapshot.order, line: snapshot.lines[0], locations: [] }, onClose: close, onSaved: saved, onChanged: changed });
    short = element.props.children.props.children.props;
    return element;
  }
  renderToStaticMarkup(createElement(Harness));
  expect(short.needs).toBe("Still needed: a reason.");
  expect(short.reasonValue).toBe("");
});
