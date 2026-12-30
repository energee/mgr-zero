import { beforeEach, expect, it, vi } from "vitest";
import type * as React from "react";
import { Children, isValidElement, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { PriceCellForm } from "@/app/(app)/pricing/price-cell-form";
import { PriceCellInput } from "@/components/mgr/views/price-groups";

// Exercise the actual form callbacks and rerenders without a DOM or database.
const state = vi.hoisted(() => ({ active: false, cursor: 0, values: [] as unknown[] }));
const action = vi.hoisted(() => ({ busy: false, blocked: false, error: null as string | null, setError: vi.fn(), run: vi.fn() }));
vi.mock("react", async original => {
  const react = await original<typeof React>();
  function slot(initial: unknown) {
    const index = state.cursor++;
    if (!(index in state.values)) state.values[index] = initial;
    return [state.values[index], (next: unknown) => { state.values[index] = typeof next === "function" ? next(state.values[index]) : next; }];
  }
  return { ...react,
    useState: (initial: unknown) => state.active ? slot(initial) : react.useState(initial),
    useRef: (initial: unknown) => state.active ? slot({ current: initial })[0] : react.useRef(initial),
    useId: () => state.active ? "id" : react.useId(),
  };
});
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => action }));

const ids = { saleChannelId: "channel", priceGroupId: "group", formatId: "format" };
function cell(value: string | null = "7.00") {
  state.active = true;
  state.cursor = 0;
  try { return PriceCellForm({ ...ids, value, groupName: "Core", formatName: "Pint", channelName: "Taproom" }); }
  finally { state.active = false; }
}
beforeEach(() => {
  state.values = [];
  action.busy = false;
  action.blocked = false;
  action.error = null;
  action.setError.mockReset().mockImplementation((error: string | null) => { action.error = error; });
  action.run.mockReset().mockImplementation(async (_name: string, _input: unknown, onSuccess?: () => void) => { onSuccess?.(); return true; });
});

it("clears a priced cell when its field is emptied and left, with no separate Clear control (#1516)", async () => {
  expect(cell().type).toBe(PriceCellInput);
  expect(cell().props.children).toBeUndefined();
  cell().props.onChange!("");
  await cell().props.onCommit!();
  expect(action.run).toHaveBeenCalledWith("clear_channel_price", ids, expect.any(Function));
  expect(cell().props).toMatchObject({ value: "", status: "Saved" });
  // An unpriced cell left empty sends nothing.
  await cell().props.onCommit!();
  expect(action.run).toHaveBeenCalledTimes(1);
});

it.each(["-5", "abc", "1e3", "1.001"])("retains invalid %s and reports it inline without dispatch", async text => {
  cell().props.onChange!(text);
  await cell().props.onCommit!();
  expect(cell().props.value).toBe(text);
  expect(cell().props.error).toContain("non-negative price with at most two decimal places");
  expect(action.run).not.toHaveBeenCalled();
});

it("shows Saving then Saved for zero, locks duplicate commits, and retains confirmation through refresh", async () => {
  const response = Promise.withResolvers<boolean>();
  let complete!: () => void;
  action.run.mockImplementation((_name: string, _input: unknown, onSuccess: () => void) => {
    complete = () => { onSuccess(); response.resolve(true); };
    return response.promise;
  });
  cell().props.onChange!("0");
  const save = cell().props.onCommit!();
  expect(cell().props.status).toBe("Saving…");
  await cell().props.onCommit!();
  expect(action.run).toHaveBeenCalledTimes(1);
  expect(action.run).toHaveBeenCalledWith("set_channel_price", { ...ids, unitPriceCents: 0 }, expect.any(Function));
  complete();
  await save;
  expect(cell().props).toMatchObject({ value: "0.00", status: "Saved" });
  cell("0.00"); // Accept the refreshed server snapshot, then render its new state.
  expect(cell("0.00").props).toMatchObject({ value: "0.00", status: "Saved" });
  await cell("0.00").props.onCommit!();
  expect(action.run).toHaveBeenCalledTimes(1);
});

it("keeps a rejected draft and its error, never calls it saved", async () => {
  action.run.mockImplementation(async () => { action.error = "Price could not be saved."; return false; });
  cell().props.onChange!("8.25");
  await cell().props.onCommit!();
  expect(cell().props).toMatchObject({ value: "8.25", status: null, error: "Price could not be saved." });
});

it("does not dispatch or replace a pending request when its cell is recovery-blocked", async () => {
  cell().props.onChange!("9.00");
  action.blocked = true;
  expect(cell().props.disabled).toBe(true);
  await cell().props.onCommit!();
  cell().props.onChange!("");
  await cell().props.onCommit!();
  expect(action.run).not.toHaveBeenCalled();
});

it("accepts an externally refreshed price without dropping a newer draft", () => {
  cell().props.onChange!("9.00");
  cell("8.00");
  expect(cell("8.00").props.value).toBe("9.00");
});

/** Press a key in the cell's own input. */
function press(key: string, value: string | null = "7.00") {
  const { props } = cell(value);
  state.active = true;
  let drawn: ReactNode;
  try { drawn = PriceCellInput(props); } finally { state.active = false; }
  type Field = ReactElement<{ "aria-label"?: string; children?: ReactNode; onKeyDown?: (event: KeyboardEvent) => void }>;
  const find = (node: ReactNode): Field | undefined => Children.toArray(node).map(child =>
    !isValidElement<Field["props"]>(child) ? undefined : child.props["aria-label"] === props.label ? child : find(child.props.children)).find(Boolean);
  const input = find(drawn);
  if (!input) throw new Error("The price cell drew no input");
  input.props.onKeyDown?.({ key } as KeyboardEvent);
}

it("puts the saved price back on Escape, so leaving the cell sends nothing (#2460)", async () => {
  cell().props.onChange!("12");
  press("Escape");
  expect(cell().props.value).toBe("7.00");
  await cell().props.onCommit!();
  expect(action.run).not.toHaveBeenCalled();
});

it("clears a refused amount and its error on Escape (#2460)", async () => {
  cell().props.onChange!("1e3");
  await cell().props.onCommit!();
  expect(cell().props.error).toBeTruthy();
  press("Escape");
  expect(cell().props).toMatchObject({ value: "7.00", error: null });
});

it("empties an unpriced cell on Escape, and other keys leave the typed amount (#2460)", () => {
  cell(null).props.onChange!("12");
  press("ArrowRight", null);
  press("Tab", null);
  expect(cell(null).props.value).toBe("12");
  press("Escape", null);
  expect(cell(null).props.value).toBe("");
});

it("keeps the keyboard in the cell while its own save runs: read-only, not disabled (#2744)", () => {
  cell().props.onChange!("9.00");
  action.busy = true;
  expect(cell().props).toMatchObject({ readOnly: true, disabled: false });
  action.busy = false;
  expect(cell().props).toMatchObject({ readOnly: false, disabled: false });
});

it("ignores Escape while the save runs, so the amount being saved stays in the cell (#2744)", async () => {
  const response = Promise.withResolvers<boolean>();
  action.run.mockImplementation(() => response.promise);
  cell().props.onChange!("9.00");
  const save = cell().props.onCommit!();
  press("Escape");
  expect(cell().props).toMatchObject({ value: "9.00", status: "Saving…" });
  response.resolve(true);
  await save;
});
