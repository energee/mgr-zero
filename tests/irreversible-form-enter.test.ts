// Forms whose verb cannot be undone: Enter in a typed box posts nothing, and the button posts once (#2631).
// Ship order and Complete transfer are covered in tests/ship-form-date.test.ts (#2459).
import { beforeEach, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import type * as ReactModule from "react";

const harness = vi.hoisted(() => ({ slots: [] as unknown[], next: 0, sent: [] as string[], inputs: [] as unknown[] }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  // State kept between the renders of one form.
  useState: (initial: unknown) => {
    const slot = harness.next++;
    if (!(slot in harness.slots)) harness.slots[slot] = typeof initial === "function" ? initial() : initial;
    return [harness.slots[slot], (value: unknown) => { harness.slots[slot] = typeof value === "function" ? value(harness.slots[slot]) : value; }];
  },
  useRef: (initial: unknown) => ({ current: initial }),
  useId: () => "id",
  useEffect: () => {},
}));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => "brewery", useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("@/components/mgr/kept-entries", () => ({ useKeptChecked: () => true }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/inventory", useSearchParams: () => new URLSearchParams("recordMovement=1") }));
vi.mock("@/lib/commands/client", async original => ({ ...await original<object>(), command: async () => ({ revision: "previewed", lines: [] }) }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandAction: () => ({ busy: false, blocked: false, pending: null, succeeded: null, error: null, setError: vi.fn(), run: async (name: string, input: unknown) => { harness.sent.push(name); harness.inputs.push(input); } }),
  useCommandForm: (name: string, options: { build: () => unknown }) => ({ open: true, setOpen: vi.fn(), submitting: false, error: null, submit: () => { options.build(); harness.sent.push(name); } }),
}));

import { MovementForm } from "@/app/(app)/inventory/movement-form";
import { ReceiveForm } from "@/app/(app)/purchase-orders/[id]/po-actions";
import { CreditMemoForm } from "@/app/(app)/invoices/[id]/credit-memo-form";
import { RepackForm } from "@/app/(app)/packaging/repack-form";
import { CellarAdditionForm } from "@/app/(app)/cellar/cellar-addition-form";
import { CellarTransferForm } from "@/app/(app)/cellar/cellar-transfer-form";
import { CountForm } from "@/app/(app)/materials/count-form";
import { CorrectRefusalForm } from "@/app/(app)/work/deliveries/[id]/correct-refusal-form";
import { BrewTimelineView } from "@/components/mgr/views/brew-timeline";
import { BrewDayView } from "@/components/mgr/views/brew-day";
import { ReattributeLossView } from "@/components/mgr/views/reattribute-loss";
import { TapBoardView } from "@/components/mgr/views/tap-board";
import { RefusedReturnFormView, type RefusedReturnModel } from "@/components/mgr/views/refused-return";
import type { ReturnSource } from "@/lib/commands/orders";
import { brewTimelineQuarry, cellarAdditionCitra, cellarTransferPils } from "./fixtures/production";
import { monthlyComplianceAugust } from "./fixtures/monthly-compliance";
import { swapKeg, tapBoard, tapBoardSkus } from "./fixtures/taproom";

/** The view inside the form, whose callbacks fill it in. */
type View = Record<string, (...args: unknown[]) => unknown> & { controls: Record<string, (...args: unknown[]) => unknown> };
type Form = ReactElement<{ onKeyDown?: (event: unknown) => void; onSubmit: (event: unknown) => unknown; children: ReactElement<View> }>;

function findForm(node: ReactNode): Form | undefined {
  if (Array.isArray(node)) return node.map(findForm).find(Boolean);
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  return node.type === "form" ? node as Form : findForm(node.props.children);
}
const submitEvent = { preventDefault() {}, stopPropagation() {} };
/** Enter as a browser handles it: in a box it submits the form, unless the form prevented that. */
function pressEnterIn(tagName: string, form: Form) {
  const preventDefault = vi.fn();
  form.props.onKeyDown?.({ key: "Enter", target: { tagName }, preventDefault });
  const prevented = preventDefault.mock.calls.length > 0;
  if (!prevented && tagName === "INPUT") void form.props.onSubmit(submitEvent);
  return prevented;
}

const locations = [{ id: "warehouse", name: "Warehouse", uses: [] }];
const bins = [{ id: "cold", location_id: "warehouse", name: "Cold" }];
const movement = () => MovementForm({
  initial: { type: "adjustment", skuId: "case", locationId: "warehouse", binId: "cold", qty: 3, note: "Found behind the rack" },
  skus: [{ id: "case", label: "Night Ferry case", bblPerUnit: 0.1 }], locations, bins, channels: [], onHand: [], skusHref: null, timeZone: "UTC",
});
const receive = (state: string) => ReceiveForm({
  poId: "po", today: "2026-12-29", locations, bins, onHand: [], correctionReceiptId: "receipt",
  lines: [{ id: "line", material_id: "malt", qty_ordered: 4, qty_received: 0, qty_open: 4, qty_counted: 4, expected_lot_code: "M-1", material: { name: "Malt", purchase_uom: "sack", purchase_uom_factor: 55, base_uom: "lb", lot_tracked: true } }],
  model: { title: "PO-0001", state, locationId: "warehouse", binId: "cold" },
});
const returned = () => CreditMemoForm({
  invoiceId: "invoice", invoiceNo: 35, shipmentId: "shipment", locations, bins,
  lines: [{ id: "line", kind: "sku", skuId: "case", label: "Night Ferry case", qty: 5, qtyReturnable: 3, unitPriceCents: 4000 }],
  sources: [{ id: "shipped", sku_id: "case", qty: -5, qty_returnable: 3, package_type: "can", lot_id: null, location_id: "warehouse", lots: null, bins: null }],
});
const repack = () => RepackForm({ locations, bins, parents: [{ id: "case", label: "Night Ferry case", unit: "case", bblPerUnit: 0.1, child: { skuId: "can", unit: "can", quantity: 24 } }], formatsHref: null });
const addition = () => CellarAdditionForm({ occupancies: cellarAdditionCitra.occupancies, materials: cellarAdditionCitra.materials, lotsByMaterial: cellarAdditionCitra.lotsByMaterial, today: "2026-09-08" });
const transfer = () => CellarTransferForm({ ...cellarTransferPils, today: "2026-09-08", addVesselHref: null });
const count = () => CountForm({ materials: [{ id: "malt", name: "Malt", uom: "lb" }], locations, bins, onHand: [{ material_id: "malt", location_id: "warehouse", bin_id: "cold", qty: 20 }] });
const correctRefusal = () => CorrectRefusalForm({ deliveryId: "stop", billingNote: "", lines: [{ key: "line", title: "Pils keg", qty: "2" }] });
const brewDay = () => BrewTimelineView({
  model: { ...brewTimelineQuarry, ingredients: [], waterAdditions: [], confirmEmpty: true }, onChange: vi.fn(), onRecord: () => { harness.sent.push("record_brew_day"); },
});
const brewTurn = () => BrewDayView({
  model: { title: "Batch", vesselId: "v", vessels: [{ id: "v", name: "FV", kind: "fermenter", capacity_bbl: 20 }], initialBbl: "10", brewedOn: "2026-10-01", addingTurn: true, actuals: [], confirmEmpty: true },
  onRecord: () => { harness.sent.push("record_brew_day"); },
});
const swap = () => TapBoardView({
  state: { ...tapBoard, sheet: swapKeg }, skus: tapBoardSkus, timeZone: "UTC", navigation: { locations: [], location: "" }, onOpen: vi.fn(), onSubmit: () => { harness.sent.push("swap_keg"); },
});
const reattribute = () => ReattributeLossView({ loss: monthlyComplianceAugust.losses[0], amount: "0.01", target: "destruction", onSubmit: () => { harness.sent.push("reattribute_loss"); } });

/** Draws the form with its button enabled: each `fill` is what someone enters, followed by a fresh render. */
async function ready(draw: () => ReactNode, fills: ((view: View) => unknown)[]) {
  function render() {
    harness.next = 0;
    return findForm(draw())!;
  }
  for (const fill of fills) await fill(render().props.children.props);
  return render();
}

beforeEach(() => { harness.slots = []; harness.sent = []; harness.inputs = []; });

it.each(["1", "", "0", "3"])("ignores a hidden split quantity %j when a refresh leaves only one return source", async hidden => {
  const source = (id: string, qty: number): ReturnSource => ({ id, sku_id: "case", qty: -qty, qty_returnable: qty, package_type: "can", lot_id: null, location_id: "warehouse", lots: null, bins: null });
  let sources = [source("a", 1), source("b", 3)];
  function draw() {
    harness.next = 0;
    return CreditMemoForm({
      invoiceId: "invoice", invoiceNo: 35, shipmentId: "shipment", locations, bins,
      lines: [{ id: "line", kind: "sku", skuId: "case", label: "Night Ferry case", qty: 4, qtyReturnable: 2, unitPriceCents: 4000 }],
      sources,
    });
  }
  await ready(draw, [
    view => view.onQuantity("line", "2"), view => view.onReason(2),
    view => view.onReturnTo("warehouse"), view => view.onBin("cold"),
  ]);
  let form = draw();
  form.props.children.props.sources.props.onQuantity("a", "1");
  form = draw();
  form.props.children.props.sources.props.onQuantity("b", hidden);
  sources = [{ ...sources[1], qty_returnable: 2 }];
  form = draw();
  expect(form.props.children.props.blockedReason).toBeNull();
  form.props.onSubmit(submitEvent);
  expect(harness.inputs).toEqual([expect.objectContaining({
    lines: [{ invoiceLineId: "line", qty: 2, sources: [{ movementId: "b", binId: "cold", qty: 2 }] }],
  })]);
});

it("keeps visible multi-source edits when refreshed return allowances change", async () => {
  const source = (id: string): ReturnSource => ({ id, sku_id: "case", qty: -3, qty_returnable: 3, package_type: "can", lot_id: null, location_id: "warehouse", lots: null, bins: null });
  let sources = [source("a"), source("b")];
  function draw() {
    harness.next = 0;
    return CreditMemoForm({
      invoiceId: "invoice", invoiceNo: 35, shipmentId: "shipment", locations, bins,
      lines: [{ id: "line", kind: "sku", skuId: "case", label: "Night Ferry case", qty: 6, qtyReturnable: 4, unitPriceCents: 4000 }],
      sources,
    });
  }
  await ready(draw, [
    view => view.onQuantity("line", "3"), view => view.onReason(2),
    view => view.onReturnTo("warehouse"), view => view.onBin("cold"),
  ]);
  let form = draw();
  form.props.children.props.sources.props.onQuantity("a", "1");
  form = draw();
  form.props.children.props.sources.props.onQuantity("b", "2");
  sources = sources.map(s => ({ ...s, qty_returnable: 2 }));
  form = draw();
  expect(form.props.children.props.blockedReason).toBeNull();
  form.props.onSubmit(submitEvent);
  expect(harness.inputs).toEqual([expect.objectContaining({
    lines: [{ invoiceLineId: "line", qty: 3, sources: [{ movementId: "a", binId: "cold", qty: 1 }, { movementId: "b", binId: "cold", qty: 2 }] }],
  })]);
});

it("withholds a refreshed refused check-in when only a removed source has a received quantity", async () => {
  const model: RefusedReturnModel = {
    title: "Check in", locationId: "warehouse", locations: [{ value: "warehouse", label: "Warehouse" }],
    bins: [{ value: "cold", label: "Cold", locationId: "warehouse" }],
    lines: [{ id: "line", name: "Case", outstanding: 3, sources: [{ id: "a", label: "Lot A", returnable: 1 }, { id: "b", label: "Lot B", returnable: 2 }] }],
  };
  // Keep the entries from before refresh, just as the mounted form does.
  harness.slots = ["warehouse", { a: { qty: 1, binId: "cold", damaged: false } }];
  const sent = vi.fn();
  function draw(current: RefusedReturnModel) {
    harness.next = 0;
    return RefusedReturnFormView({ model: current, onSubmit: sent });
  }
  const before = draw(model);
  const refreshed = draw({ ...model, lines: [{ ...model.lines[0], outstanding: 2, sources: [model.lines[0].sources[1]] }] });
  function submitControl(node: ReactNode): ReactElement<{ reason: string | null; disabled?: boolean; onClick: () => Promise<void> }> | undefined {
    if (Array.isArray(node)) return node.map(submitControl).find(Boolean);
    if (!isValidElement<{ children?: ReactNode; label?: string }>(node)) return undefined;
    if (node.props.label === "Check in refused beer") return node as ReactElement<{ reason: string | null; onClick: () => Promise<void> }>;
    return submitControl(node.props.children);
  }
  expect(submitControl(before)!.props.reason).toBeNull();
  expect(submitControl(refreshed)!.props.reason).toBe("Still needed: a received quantity above zero.");
  await submitControl(refreshed)!.props.onClick();
  expect(sent).not.toHaveBeenCalled();

  // An obsolete quantity and missing bin must not affect a remaining valid source.
  harness.slots[1] = { a: { qty: 100, binId: "", damaged: true }, b: { qty: 1, binId: "cold", damaged: false } };
  const currentModel = { ...model, lines: [{ ...model.lines[0], outstanding: 2, sources: [model.lines[0].sources[1]] }] };
  const valid = submitControl(draw(currentModel))!;
  expect(valid.props.reason).toBeNull();
  await valid.props.onClick();
  expect(sent).toHaveBeenCalledExactlyOnceWith({ locationId: "warehouse", lines: [
    { orderLineId: "line", sources: [{ movementId: "b", qty: 1, binId: "cold", damaged: false }] },
  ] });

  harness.slots[1] = { b: { qty: 2.01, binId: "cold", damaged: false } };
  const overCap = submitControl(draw(currentModel))!;
  expect(overCap.props.disabled).toBe(true);
  await overCap.props.onClick();
  expect(sent).toHaveBeenCalledTimes(1);
});

it.each<[string, () => ReactNode, ((view: View) => unknown)[], string]>([
  ["Record movement", movement, [], "record_movement"],
  ["Receive purchase order", () => receive("sent"), [], "receive_purchase_order"],
  ["Correct receipt", () => receive("correction"), [view => view.controls.reason("Miscounted")], "correct_purchase_receipt"],
  ["Return shipment", returned, [view => view.onQuantity("line", "3"), view => view.onReturnTo("warehouse"), view => view.onBin("cold"), view => view.onReason(0)], "return_shipment"],
  ["Confirm repack", repack, [view => view.onParent("case"), view => view.onLocation("warehouse"), view => view.onBin("cold"), view => view.onQuantity("2")], "record_repack"],
  ["Cellar addition", addition, [view => view.onChange({ occupancyId: "fv2-occupancy", materialId: "citra", lotId: "l-0790", qty: "18" })], "record_batch_addition"],
  ["Cellar transfer", transfer, [view => view.onChange({ fromId: "fv1-occupancy", toId: "bt2", volume: "3", keepBbl: 9.8 })], "record_cellar_transfer"],
  ["Material count", count, [view => view.onQuantity("malt", "18"), view => view.onPreview()], "record_material_count"],
  ["Correct a refusal", correctRefusal, [], "correct_refused_delivery"],
  ["Record brew day", brewDay, [], "record_brew_day"],
  ["Record brew turn", brewTurn, [], "record_brew_day"],
  ["Swap keg", swap, [], "swap_keg"],
  ["Save reattribution", reattribute, [], "reattribute_loss"],
])("%s: Enter in a box posts nothing, and the button posts once", async (_name, draw, fills, command) => {
  const form = await ready(draw, fills);
  pressEnterIn("INPUT", form);
  expect(harness.sent).toEqual([]);
  // Enter still presses the button and still starts a new line in a note.
  expect(pressEnterIn("BUTTON", form)).toBe(false);
  expect(pressEnterIn("TEXTAREA", form)).toBe(false);
  await form.props.onSubmit(submitEvent);
  expect(harness.sent).toEqual([command]);
});
