// tests/command-sheet-lifecycle.test.ts — a sheet that sends a command stays open until the answer arrives, so a
// refusal is always seen. Count sheet also starts on the fullest bin of the list the page shows now.
import type * as ReactModule from "react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CycleCountViewModel } from "@/lib/mgr/cycle-count-view";
import { toast } from "sonner";

// Run the real form callbacks with hook state kept between draws; no DOM, server or database is needed.
const h = vi.hoisted(() => ({ cells: [] as unknown[], at: 0 }));
vi.mock("react", async importOriginal => {
  const cell = (initial: unknown) => {
    const i = h.at++;
    if (!(i in h.cells)) h.cells[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
    return i;
  };
  return {
    ...await importOriginal<typeof ReactModule>(),
    useState: (initial: unknown) => {
      const i = cell(initial);
      return [h.cells[i], (next: unknown) => { h.cells[i] = typeof next === "function" ? (next as (old: unknown) => unknown)(h.cells[i]) : next; }];
    },
    useRef: (initial: unknown) => h.cells[cell({ current: initial })],
    useEffect: () => {},
    useId: () => "id",
  };
});
const action = vi.hoisted(() => ({
  busy: false, blocked: false, error: null as string | null, failure: null, pending: null as { input: unknown } | null,
  setError(next: string | null) { action.error = next; },
  /** Answers the command in flight: a refusal with its reason, or a success without one. */
  answer: (() => {}) as (refusal?: string) => void,
  lastInput: undefined as unknown,
  run(_name: string, input: unknown, onSuccess?: (data: unknown) => void) {
    action.lastInput = input;
    action.busy = true;
    return new Promise<boolean>(resolve => {
      action.answer = refusal => {
        if (refusal) action.error = refusal; else onSuccess?.({ id: "new" });
        action.busy = false; // As in useCommandAction: onSuccess runs while the command still counts as busy.
        resolve(!refusal);
      };
    });
  },
}));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => action }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn() } }));
vi.mock("@/lib/commands/client", () => ({
  command: vi.fn(async (_brewery, _name, input) => ({ revision: "revision", lines: input.lines.map((line: { materialId: string; qty: number }) => ({
    material_id: line.materialId, qty_expected: line.qty, qty_counted: line.qty, adjustments: [],
  })) })),
}));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => "brewery", useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
import { ChannelForm } from "@/app/(app)/settings/channels/channel-form";
import { NewBrandSheet, RecipeNameSheet } from "@/app/(app)/recipes/[id]/schedule-sheets";
import { CancelOrderControl } from "@/components/mgr/views/cancel-order";
import { ShortPickForm } from "@/app/(app)/orders/[id]/short-pick-form";
import { QuestionForm } from "@/app/(portal)/portal/invoices/[id]/question-form";
import { CountForm } from "@/app/(app)/materials/count-form";
import { DiscardChanges } from "@/components/mgr/discard-changes";
import { orderShortPick } from "./fixtures/order-sheets";

type Element = ReactElement<Record<string, never> & { children: Element }>;
const event = { preventDefault() {}, stopPropagation() {} };
let parentOpen: boolean; // Short pick and New brand are opened by the page around them.
function draw<T = Element>(make: () => unknown): T { h.at = 0; return make() as T; }

beforeEach(() => {
  h.cells.length = 0;
  parentOpen = false;
  Object.assign(action, { busy: false, blocked: false, error: null, pending: null });
  vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
});

type Case = {
  sheet: () => unknown;
  /** The body view's props, which hold the field and its change handler. */
  body: (sheet: Element) => Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  type: (body: ReturnType<Case["body"]>) => void;
  send?: (body: ReturnType<Case["body"]>) => void;
};
const TYPED = "Zephyr";
const inForm = (sheet: Element) => sheet.props.children.props.children.props;
const cases: Record<string, Case> = {
  "Add channel": {
    sheet: () => ChannelForm({}), body: inForm,
    type: body => body.controls.name(TYPED),
  },
  "Ask about this invoice": {
    sheet: () => QuestionForm({ invoiceId: "invoice", label: "INV-1", breweryName: "Brewery" }), body: inForm,
    type: body => body.onBody(TYPED),
  },
  "New brand": {
    sheet: () => NewBrandSheet({ open: parentOpen, onOpenChange: open => { parentOpen = open; }, onCreated() {} }), body: sheet => sheet.props.children.props,
    type: body => body.onChange({ name: TYPED, alias: "" }), send: body => body.onSave(),
  },
  "Short pick": {
    sheet: () => parentOpen ? ShortPickForm({ snapshot: orderShortPick, onClose: () => { parentOpen = false; }, onSaved: () => { parentOpen = false; }, onChanged() {} }) : null, body: inForm,
    type: body => body.onReason(TYPED),
  },
  "Recipe name": {
    sheet: () => RecipeNameSheet({ name: "Old", branded: false, note: "", busy: action.busy, error: action.error, trigger: null, onSave: values => action.run("update_recipe", values) }), body: sheet => sheet.props.children.props,
    type: body => body.onChange({ name: TYPED, note: "" }), send: body => body.onSave(),
  },
  "Cancel order": {
    sheet: () => CancelOrderControl({ trigger: null, busy: action.busy, error: action.error, onCancel: reason => action.run("cancel_order", { reason }) }),
    body: sheet => (sheet.props.children.props.children as unknown as Element[])[0].props,
    type: reason => reason.children[1].props.onChange({ target: { value: TYPED } }),
  },
};

describe.each(Object.entries(cases))("%s", (name, { sheet, body, type, send }) => {
  type Drawn = ReactElement<{ open: boolean; onOpenChange: (open: boolean) => void }> | null;
  const isOpen = () => draw<Drawn>(sheet)?.props.open ?? false;
  const close = () => draw<Drawn>(sheet)!.props.onOpenChange(false);
  const view = () => body(draw(sheet));
  const markup = () => renderToStaticMarkup(draw(sheet).props.children);
  /** Answers the command, then lets the sheet's own promise callbacks run. */
  const answer = async (refusal?: string) => { action.answer(refusal); await new Promise(resolve => setTimeout(resolve)); };
  function openAndSend() {
    parentOpen = true;
    draw<Drawn>(sheet)!.props.onOpenChange(true);
    type(view());
    if (send) send(view());
    else (draw(sheet).props.children.props as unknown as { onSubmit: (e: typeof event) => void }).onSubmit(event);
    expect(action.busy).toBe(true);
  }

  it("closes when nothing is being sent", () => {
    parentOpen = true;
    draw<Drawn>(sheet)!.props.onOpenChange(true);
    expect(isOpen()).toBe(true);
    close();
    expect(isOpen()).toBe(false);
  });

  it("stays open with its fields while the command runs, then shows a refusal and can close", async () => {
    openAndSend();
    close();
    expect(isOpen()).toBe(true);
    await answer("Refused");
    expect(isOpen()).toBe(true);
    expect(markup()).toContain(TYPED);
    expect(markup()).toContain("Refused");
    close();
    expect(isOpen()).toBe(false);
  });

  it("closes once the command succeeds", async () => {
    openAndSend();
    await answer();
    if (name === "Ask about this invoice") { // It says the question was sent, with its own Close.
      expect(view().sent).toBe(true);
      view().onClose();
    }
    expect(isOpen()).toBe(false);
  });
});

describe("Count sheet starting bin", () => {
  const malt = { id: "malt", name: "Pale malt", uom: "lb" }, hops = { id: "hops", name: "Nelson", uom: "lb" };
  const maltStock = { material_id: "malt", location_id: "warehouse", bin_id: "dry", qty: 900 };
  const hopStock = { material_id: "hops", location_id: "warehouse", bin_id: "freezer", qty: 44 };
  const places = {
    locations: [{ id: "warehouse", name: "Warehouse" }],
    bins: [{ id: "dry", location_id: "warehouse", name: "Dry" }, { id: "freezer", location_id: "warehouse", name: "Freezer" }],
  };
  const everything = { materials: [malt, hops], onHand: [maltStock, hopStock] };
  const hopsOnly = { materials: [hops], onHand: [hopStock] };
  type CountView = {
    model: CycleCountViewModel; previewReason: string | null; frozen: boolean;
    onBin: (id: string) => void; onLocation: (id: string) => void; onQuantity: (id: string, value: string) => void;
    onUnit: (id: string, unit: number) => void; onPreview: () => void;
  };
  type Drawn = { props: { open: boolean; onOpenChange: (open: boolean) => void; footer: ReactElement; children: { props: { onSubmit: (e: typeof event) => Promise<void>; children: { props: CountView } } } } };
  const sheet = (list: typeof everything) => draw<Drawn>(() => CountForm({ sheet: true, ...places, ...list })).props;
  const view = (list: typeof everything) => sheet(list).children.props.children.props;
  const shown = (list: typeof everything) => ({ binId: view(list).model.binId, lines: view(list).model.lines.map(line => line.material) });

  it("is the fullest bin of the list as it is filtered when the sheet opens", () => {
    sheet(everything).onOpenChange(true);
    expect(shown(everything)).toEqual({ binId: "dry", lines: ["Pale malt"] });
    sheet(everything).onOpenChange(false);
    sheet(hopsOnly).onOpenChange(true);
    expect(shown(hopsOnly)).toEqual({ binId: "freezer", lines: ["Nelson"] });
  });

  it("says what is missing beside Preview count, and not again beside Record count", () => {
    sheet(everything).onOpenChange(true);
    expect(view(everything).previewReason).toBe("Still needed: a counted quantity of zero or more.");
    const footer = renderToStaticMarkup(sheet(everything).footer);
    expect(footer).toMatch(/<button[^>]* disabled=""[^>]*>Record count</);
    expect(footer).not.toContain("Still needed");
  });

  it("does not move while the sheet is open, though stock changes behind it", () => {
    sheet(everything).onOpenChange(true);
    const moreHops = { ...everything, onHand: [maltStock, { ...hopStock, qty: 5000 }] };
    expect(shown(moreHops).binId).toBe("dry");
  });

  type Question = { open: boolean; onKeep: () => void; onDiscard: () => void };
  const typed = (list: typeof everything) => view(list).model.lines.map(line => line.qty);
  /** Discard changes?, drawn in the sheet's footer. */
  const question = (list: typeof everything) => {
    const parts = (sheet(list).footer.props as { children: ReactElement<Question>[] }).children;
    return parts.find(part => part.type === DiscardChanges)!.props;
  };

  it("asks before it closes over a typed count: Keep editing changes nothing, Discard clears it (#2770)", () => {
    sheet(everything).onOpenChange(true);
    view(everything).onBin("freezer");
    view(everything).onQuantity("hops", "40");
    sheet(everything).onOpenChange(false);
    expect(sheet(everything).open).toBe(true);
    expect(question(everything).open).toBe(true);
    question(everything).onKeep();
    expect(question(everything).open).toBe(false);
    expect(shown(everything)).toEqual({ binId: "freezer", lines: ["Nelson"] });
    expect(typed(everything)).toEqual(["40"]);

    sheet(everything).onOpenChange(false);
    question(everything).onDiscard();
    expect(sheet(everything).open).toBe(false);
    expect(question(everything).open).toBe(false);
    sheet(everything).onOpenChange(true);
    view(everything).onBin("freezer");
    expect(typed(everything)).toEqual([""]);
  });

  it("closes at once with nothing typed, with one material, or on a saved request that keeps its own counts", () => {
    sheet(everything).onOpenChange(true);
    view(everything).onQuantity("malt", "900");
    view(everything).onQuantity("malt", "");
    sheet(everything).onOpenChange(false);
    expect(sheet(everything).open).toBe(false);

    h.cells.length = 0;
    const row = () => draw<Drawn>(() => CountForm({ ...places, ...hopsOnly })).props;
    row().onOpenChange(true);
    row().children.props.children.props.onQuantity("hops", "40");
    row().onOpenChange(false);
    expect(row().open).toBe(false);

    h.cells.length = 0;
    sheet(everything).onOpenChange(true);
    view(everything).onQuantity("malt", "900");
    action.pending = { input: { locationId: "warehouse", binId: "dry", revision: "r", lines: [{ materialId: "malt", qty: 900 }] } };
    sheet(everything).onOpenChange(false);
    expect(sheet(everything).open).toBe(false);
});

  const shared = { materials: [{ ...malt, packSize: 50, packName: "bag" as const }, hops], onHand: [maltStock, hopStock, { ...hopStock, bin_id: "dry", qty: 40 }, { ...maltStock, bin_id: "freezer", qty: 50 }] };
  const line = (id = "malt") => view(shared).model.lines.find(line => line.key === id)!;
  async function record() {
    view(shared).onPreview();
    await Promise.resolve();
    const sent = sheet(shared).children.props.onSubmit(event);
    expect(action.busy).toBe(true);
    action.answer();
    await sent;
  }

  it("keeps quantities and pack choices separate for a material held in two bins", () => {
    sheet(shared).onOpenChange(true);
    view(shared).onQuantity("malt", "3");
    view(shared).onUnit("malt", 1);
    view(shared).onBin("freezer");
    expect(line().qty).toBe("");
    expect(line().unitIndex).toBe(0);
    expect(view(shared).previewReason).toBe("Still needed: a counted quantity of zero or more.");
    view(shared).onQuantity("malt", "48");
    view(shared).onBin("dry");
    expect(line().qty).toBe("3");
    expect(line().unitIndex).toBe(1);
    view(shared).onBin("freezer");
    expect(line().qty).toBe("48");
    expect(line().unitIndex).toBe(0);
  });

  it("records one bin at a time, keeping other counts until the last bin is recorded", async () => {
    sheet(shared).onOpenChange(true);
    view(shared).onQuantity("malt", "296");
    view(shared).onQuantity("hops", "36");
    view(shared).onBin("freezer");
    view(shared).onQuantity("malt", "48");
    await record();
    expect(action.lastInput).toMatchObject({ binId: "freezer", lines: [{ materialId: "malt", qty: 48 }] });
    expect(sheet(shared).open).toBe(true);
    expect(view(shared).model.binId).toBe("dry");
    expect(line().qty).toBe("296");
    expect(line("hops").qty).toBe("36");
    await record();
    expect(action.lastInput).toMatchObject({ binId: "dry", lines: [{ materialId: "malt", qty: 296 }, { materialId: "hops", qty: 36 }] });
    expect(sheet(shared).open).toBe(false);
    sheet(shared).onOpenChange(true);
    expect(line().qty).toBe("");
  });

  it("keeps both bins after a refusal and clears the old preview on a bin change", async () => {
    sheet(shared).onOpenChange(true);
    view(shared).onQuantity("malt", "296");
    view(shared).onPreview();
    await Promise.resolve();
    expect(renderToStaticMarkup(sheet(shared).footer)).not.toMatch(/<button[^>]* disabled=""[^>]*>Record count</);
    view(shared).onBin("freezer");
    expect(renderToStaticMarkup(sheet(shared).footer)).toMatch(/<button[^>]* disabled=""[^>]*>Record count</);
    view(shared).onQuantity("malt", "48");
    view(shared).onPreview();
    await Promise.resolve();
    const sent = sheet(shared).children.props.onSubmit(event);
    action.answer("Stock changed. Preview again.");
    await sent;
    expect(sheet(shared).open).toBe(true);
    expect(line().qty).toBe("48");
    view(shared).onBin("dry");
    expect(line().qty).toBe("296");
  });

  it("still shows and records a typed material whose stock becomes zero after refreshing", async () => {
    sheet(shared).onOpenChange(true);
    view(shared).onQuantity("malt", "296");
    view(shared).onBin("freezer");
    view(shared).onQuantity("malt", "48");
    await record();
    const depleted = { ...shared, onHand: shared.onHand.filter(row => row.material_id !== "malt" || row.bin_id !== "dry") };
    expect(view(depleted).model.lines.find(line => line.key === "malt")).toMatchObject({ qty: "296" });
    view(depleted).onPreview();
    await Promise.resolve();
    const sent = sheet(depleted).children.props.onSubmit(event);
    action.answer();
    await sent;
    expect(action.lastInput).toMatchObject({ binId: "dry", lines: [{ materialId: "malt", qty: 296 }] });
    expect(sheet(depleted).open).toBe(false);
  });

  it("names the saved location when the sheet moves to a same-named bin elsewhere", async () => {
    const twoPlaces = {
      locations: [...places.locations, { id: "overflow", name: "Overflow" }],
      bins: [...places.bins, { id: "overflow-dry", location_id: "overflow", name: "Dry" }],
    };
    const list = { ...shared, onHand: [...shared.onHand, { ...maltStock, location_id: "overflow", bin_id: "overflow-dry", qty: 50 }] };
    const form = () => draw<Drawn>(() => CountForm({ sheet: true, ...twoPlaces, ...list })).props;
    form().onOpenChange(true);
    form().children.props.children.props.onQuantity("malt", "296");
    form().children.props.children.props.onLocation("overflow");
    form().children.props.children.props.onQuantity("malt", "48");
    form().children.props.children.props.onPreview();
    await Promise.resolve();
    const sent = form().children.props.onSubmit(event);
    action.answer();
    await sent;
    expect(toast.success).toHaveBeenLastCalledWith("Count recorded in Dry at Overflow");
    expect(form().children.props.children.props.model).toMatchObject({ locationId: "warehouse", binId: "dry", lines: [expect.objectContaining({ key: "malt", qty: "296" }), expect.anything()] });
  });

  it("ignores blank drafts when deciding whether to close after recording", async () => {
    sheet(shared).onOpenChange(true);
    view(shared).onQuantity("malt", "");
    view(shared).onUnit("malt", 1);
    view(shared).onBin("freezer");
    view(shared).onQuantity("malt", "0");
    await record();
    expect(sheet(shared).open).toBe(false);
  });

  it("asks before losing a count in another bin even when the current bin is empty", () => {
    sheet(shared).onOpenChange(true);
    view(shared).onQuantity("malt", "0");
    view(shared).onBin("freezer");
    sheet(shared).onOpenChange(false);
    expect(question(shared).open).toBe(true);
    question(shared).onKeep();
    view(shared).onBin("dry");
    expect(line().qty).toBe("0");
  });

  it("clears every bin and pack choice on cancel", () => {
    sheet(shared).onOpenChange(true);
    view(shared).onQuantity("malt", "3");
    view(shared).onUnit("malt", 1);
    view(shared).onBin("freezer");
    view(shared).onQuantity("malt", "48");
    sheet(shared).onOpenChange(false);
    question(shared).onDiscard();
    sheet(shared).onOpenChange(true);
    expect(line().qty).toBe("");
    expect(line().unitIndex).toBe(0);
    view(shared).onBin("freezer");
    expect(line().qty).toBe("");
  });

  it("keeps a row Count's quantity and unit when its bin is corrected", () => {
    const row = () => draw<Drawn>(() => CountForm({ ...places, ...shared, materials: [shared.materials[0]] })).props;
    row().onOpenChange(true);
    row().children.props.children.props.onQuantity("malt", "3");
    row().children.props.children.props.onUnit("malt", 1);
    row().children.props.children.props.onBin("freezer");
    expect(row().children.props.children.props.model.lines[0]).toMatchObject({ qty: "3", unitIndex: 1 });
  });

  it("recovery clears the saved request's bin, not the current picker, and preserves other bins", async () => {
    sheet(shared).onOpenChange(true);
    view(shared).onQuantity("malt", "296");
    view(shared).onBin("freezer");
    view(shared).onQuantity("malt", "48");
    view(shared).onBin("dry");
    action.pending = { input: { locationId: "warehouse", binId: "freezer", revision: "r", lines: [{ materialId: "malt", qty: 48 }] } };
    action.blocked = true;
    expect(view(shared).frozen).toBe(true);
    expect(line()).toMatchObject({ qty: "48", preview: "Saved request · quantity in base units" });
    const sent = sheet(shared).children.props.onSubmit(event);
    action.answer();
    await sent;
    action.pending = null;
    action.blocked = false;
    expect(sheet(shared).open).toBe(true);
    expect(view(shared).model.binId).toBe("dry");
    expect(line().qty).toBe("296");
    view(shared).onBin("freezer");
    expect(line().qty).toBe("");
  });

  it("keeps the chosen bin when the sheet is reopened on an unresolved request", () => {
    sheet(everything).onOpenChange(true);
    view(everything).onBin("freezer");
    action.pending = { input: { locationId: "warehouse", binId: "freezer", revision: "r", lines: [{ materialId: "hops", qty: 40 }] } };
    sheet(everything).onOpenChange(false);
    sheet(everything).onOpenChange(true);
    expect(shown(everything).binId).toBe("freezer");
    action.pending = null; // Retired after a definite refusal, with the sheet still open.
    expect(shown(everything)).toEqual({ binId: "freezer", lines: ["Nelson"] });
  });
});
