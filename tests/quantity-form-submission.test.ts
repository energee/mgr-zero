import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FormEvent } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";

const harness = vi.hoisted(() => ({ values: [] as unknown[], sent: [] as unknown[], succeeded: null as string | null, submitting: false }));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof ReactModule>(),
  useId: () => "quantity-form",
  useEffect: vi.fn(),
  useState: (initial: unknown) => [harness.values.length ? harness.values.shift() : typeof initial === "function" ? initial() : initial, vi.fn()],
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => "brewery" }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => ({
  busy: false, succeeded: harness.succeeded, error: null, run: (_command: string, input: unknown) => { harness.sent.push(input); },
}), useCommandForm: (_name: string, opts: { build: () => unknown }) => ({
  open: true, setOpen: vi.fn(), submitting: false, error: null,
  submit: () => { harness.sent.push(opts.build()); },
  run: (_command: string, input: unknown) => { harness.sent.push(input); },
}) }));

import { QuantityForm } from "@/app/(app)/replenishment/quantity-form";
import { RepackForm } from "@/app/(app)/packaging/repack-form";
import { BinForm } from "@/app/(app)/locations/bin-form";
import { CreditMemoForm } from "@/app/(app)/invoices/[id]/credit-memo-form";

beforeEach(() => { harness.values = []; harness.sent = []; harness.succeeded = null; harness.submitting = false; });

function submitQuantity(kind: "par" | "standing", qty: string): void {
  harness.values = ["sku", qty, []];
  const surface = QuantityForm({ locationId: "taproom", locationName: "Lantern taproom", skus: [{ id: "sku", name: "Lantern Pils", active: true }], kind, values: {} });
  surface.props.children.props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as FormEvent);
}

function submitRepack(qty: string): void {
  harness.values = ["warehouse", "bin", "parent", "", qty, [], null];
  const surface = RepackForm({ locations: [{ id: "warehouse", name: "Warehouse" }], bins: [{ id: "bin", location_id: "warehouse", name: "Cold" }], parents: [{ id: "parent", label: "Lantern Pils · case", unit: "case", bblPerUnit: 0.096774, child: { skuId: "child", unit: "four-pack", quantity: 6 } }], formatsHref: "/catalog" });
  surface.props.children.props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as FormEvent);
}

/** Submit three Night Ferry kegs back, with these kegs shipped from each source; returns why the button is off. */
function submitReturn(shipped: Record<string, number>, typed: Record<string, string>, refusedDeliveryId?: string): string | null {
  harness.values = [typed, "bin", { line: "3" }, "warehouse", "unsold", false];
  const surface = CreditMemoForm({
    invoiceId: "invoice", invoiceNo: 35, shipmentId: "shipment", refusedDeliveryId,
    lines: [{ id: "line", kind: "sku", skuId: "stout", isKeg: true, label: "Night Ferry Stout", qty: 5, qtyReturnable: 3, unitPriceCents: 9000 }],
    locations: [{ id: "warehouse", name: "Warehouse" }], bins: [{ id: "bin", name: "Cold", location_id: "warehouse" }],
    sources: Object.entries(shipped).map(([id, qty]) => ({ id, sku_id: "stout", qty: -qty, qty_returnable: qty, package_type: "keg", lot_id: id, location_id: "warehouse", lots: { code: id }, bins: { name: "Cold" } })),
  });
  harness.submitting = surface.props.children.props.submitting;
  surface.props.onSubmit({ preventDefault: vi.fn() } as unknown as FormEvent);
  return surface.props.children.props.blockedReason;
}

it("offers the remaining quantity rather than the original shipped amount for a split return (#2811)", () => {
  harness.values = [{}, "bin", { line: "1" }, "warehouse", "unsold", false];
  const surface = CreditMemoForm({
    invoiceId: "invoice", invoiceNo: 35, shipmentId: "shipment",
    lines: [{ id: "line", kind: "sku", skuId: "pils", label: "Pils", qty: 4, qtyReturnable: 2.7, unitPriceCents: 6000 }],
    locations: [{ id: "warehouse", name: "Warehouse" }], bins: [{ id: "bin", name: "Cold", location_id: "warehouse" }],
    sources: [0.7, 2].map((returnable, i) => ({ id: `source-${i}`, sku_id: "pils", qty: -2, qty_returnable: returnable, package_type: "can", lot_id: null, location_id: "warehouse", lots: null, bins: { name: "Cold" } })),
  });
  const sourceFields = renderToStaticMarkup(surface.props.children.props.sources);
  expect(sourceFields).toContain("Cold (0.7 left to return)");
  expect(sourceFields).toContain('max="0.7"');
  expect(sourceFields).toContain("Cold (2 left to return)");
});

it("holds a successful credit memo while navigation is pending and permits a refused retry (#2673)", () => {
  harness.succeeded = "return_shipment";
  submitReturn({ a: 5 }, {});
  expect(harness.submitting).toBe(true);
  expect(harness.sent).toEqual([]);
  harness.succeeded = null;
  submitReturn({ a: 5 }, {});
  expect(harness.submitting).toBe(false);
  expect(harness.sent).toHaveLength(1);
});
it("previews and submits the same deposit with the full keg before any deposit edit", () => {
  harness.values = [{}, "bin", { beer: "1" }, "warehouse", "unsold", false];
  const form = CreditMemoForm({
    invoiceId: "invoice", invoiceNo: 35, shipmentId: "shipment",
    lines: [
      { id: "beer", kind: "sku", skuId: "stout", label: "Stout", qty: 1, qtyReturnable: 1, unitPriceCents: 9000, deposit: { id: "deposit", matches: true, qtyReturnable: 1 } },
      { id: "deposit", kind: "keg_deposit", skuId: null, label: "Deposit", qty: 1, qtyReturnable: 1, unitPriceCents: 3000 },
    ],
    locations: [{ id: "warehouse", name: "Warehouse" }], bins: [{ id: "bin", name: "Cold", location_id: "warehouse" }],
    sources: [{ id: "source", sku_id: "stout", qty: -1, qty_returnable: 1, package_type: "keg", lot_id: null, location_id: "warehouse", lots: null, bins: null }],
  });
  expect(form.props.children.props.model.tape.at(-1)[1]).toBe("−$120.00");
  form.props.onSubmit({ preventDefault: vi.fn() } as unknown as FormEvent);
  expect(harness.sent).toEqual([expect.objectContaining({ lines: [
    expect.objectContaining({ invoiceLineId: "beer", qty: 1 }), { invoiceLineId: "deposit", qty: 1 },
  ] })]);
});

it.each([[2, true], [1, false]])("with %s kegs out, a refund of 2 with the check-in switch on checks empties in: %s (#2750)", (out, checksIn) => {
  harness.values = [{}, "bin", { deposit: "2" }, "warehouse", "", true];
  const form = CreditMemoForm({
    invoiceId: "invoice", invoiceNo: 35, shipmentId: "shipment", sources: [],
    lines: [{ id: "deposit", kind: "keg_deposit", skuId: null, label: "Deposit", qty: 2, qtyReturnable: 2, unitPriceCents: 3000, kegs: { poolSize: "fleet half_bbl", out, onDeposit: 2 } }],
    locations: [{ id: "warehouse", name: "Warehouse" }], bins: [{ id: "bin", name: "Cold", location_id: "warehouse" }],
  });
  expect(form.props.children.props.blockedReason).toBeNull();
  form.props.onSubmit({ preventDefault: vi.fn() } as unknown as FormEvent);
  expect(harness.sent).toEqual([expect.objectContaining({ returnEmptyKegs: checksIn, binId: checksIn ? "bin" : undefined, lines: [{ invoiceLineId: "deposit", qty: 2 }] })]);
});

// The invoice's own Return, and Return and credit from a refused stop, are the same form.
describe.each([["an ordinary return", undefined], ["a refused delivery", "stop"]])("return sources on %s (#2463)", (_name, refusedDeliveryId) => {
  const sent = (sources: [string, number][]) => [expect.objectContaining({
    invoiceId: "invoice", refusedDeliveryId, lines: [{ invoiceLineId: "line", qty: 3, sources: sources.map(([movementId, qty]) => ({ movementId, binId: "bin", qty })) }],
  })];

  it("saves a line with one shipped source without a second entry", () => {
    expect(submitReturn({ a: 5 }, {}, refusedDeliveryId)).toBeNull();
    expect(harness.sent).toEqual(sent([["a", 3]]));
  });

  it("blocks a whole keg total split into fractions of whole sources", () => {
    expect(submitReturn({ a: 3, b: 3 }, { a: "0.5", b: "2.5" }, refusedDeliveryId))
      .toBe("Still needed: valid shipped source quantities for Night Ferry Stout.");
    expect(harness.sent).toEqual([]);
  });

  it("submits fractional legacy keg sources when their total is whole", () => {
    expect(submitReturn({ a: 1.5, b: 1.5 }, { a: "1.5", b: "1.5" }, refusedDeliveryId)).toBeNull();
    expect(harness.sent).toEqual(sent([["a", 1.5], ["b", 1.5]]));
  });

  it("sends nothing until several sources add up to the line", () => {
    for (const typed of [{}, { a: "3", b: "1" }, { a: "2" }, { a: "3", b: "-1" }] as Record<string, string>[])
      expect(submitReturn({ a: 3, b: 2 }, typed, refusedDeliveryId)).toBe(typed.b === "-1"
        ? "Still needed: valid shipped source quantities for Night Ferry Stout and shipped source quantities that add up to 3 for Night Ferry Stout."
        : "Still needed: shipped source quantities that add up to 3 for Night Ferry Stout.");
    expect(harness.sent).toEqual([]);
    expect(submitReturn({ a: 3, b: 2 }, { a: "2", b: "1" }, refusedDeliveryId)).toBeNull();
    expect(harness.sent).toEqual(sent([["a", 2], ["b", 1]]));
  });
});

describe("bin form identity submissions", () => {
  it("preserves an exact unchanged historical padded name", () => {
    harness.values = [" dry "];
    const surface = BinForm({ locationId: "warehouse", bins: [{ id: "own", name: " dry " }, { id: "other", name: "Dry" }], bin: { id: "own", name: " dry " } });
    surface.props.children.props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as FormEvent);
    expect(harness.sent).toEqual([{ binId: "own", name: " dry " }]);
  });

  it("keeps trimming edited names and rejects a conflicting case variant on direct submission", () => {
    const bins = [{ id: "own", name: " dry " }, { id: "other", name: "Cold" }];
    for (const name of [" New rack ", " COLD "]) {
      harness.values = [name];
      const surface = BinForm({ locationId: "warehouse", bins, bin: bins[0] });
      surface.props.children.props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as FormEvent);
    }
    expect(harness.sent).toEqual([{ binId: "own", name: "New rack" }]);
  });
});

describe("quantity form submit boundaries", () => {
  it.each(["par", "standing"] as const)("never sends invalid %s quantities", kind => {
    for (const qty of ["", "-1", "invalid", "Infinity", "10000000000"]) submitQuantity(kind, qty);
    expect(harness.sent).toEqual([]);
  });

  it.each(["par", "standing"] as const)("an untouched %s sheet picks no SKU for the user, so it sends nothing (inventory-L168)", kind => {
    const surface = QuantityForm({ locationId: "taproom", locationName: "Lantern taproom", skus: [{ id: "sku", name: "Lantern Pils", active: true }, { id: "other", name: "Meadow Pale", active: true }], kind, values: { sku: 4 } });
    surface.props.children.props.onSubmit({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as FormEvent);
    expect(harness.sent).toEqual([]);
    expect(surface.props.children.props.children[0].props.location).toBe("Lantern taproom");
  });

  it("does not offer a switched-off SKU for a par, so nobody overwrites the par it keeps (#2878)", () => {
    const skus = [{ id: "sku", name: "Lantern Pils", active: true }, { id: "retired", name: "Meadow Pale", active: false }];
    const offered = (kind: "par" | "standing") => QuantityForm({ locationId: "taproom", locationName: "Lantern taproom", skus, kind, values: {} })
      .props.children.props.children[0].props.skus.map((sku: { id: string }) => sku.id);
    expect(offered("par")).toEqual(["sku"]);
    expect(offered("standing")).toEqual(["sku", "retired"]);
  });

  it("sends valid fractional par and reserved quantities without rounding them", () => {
    submitQuantity("par", "2.555");
    submitQuantity("standing", "2.5");
    expect(harness.sent).toEqual([
      { locationId: "taproom", skuId: "sku", parQty: 2.555 },
      { locationId: "taproom", skuId: "sku", qty: 2.5 },
    ]);
  });

  it("never sends invalid repack quantities even when the form submits directly", () => {
    for (const qty of ["", "0", "-2", "invalid", "Infinity", "10000000000"]) submitRepack(qty);
    expect(harness.sent).toEqual([]);
  });

  it("preserves valid fractional repacks and derives the child quantity", () => {
    submitRepack("1.5");
    expect(harness.sent).toEqual([{ locationId: "warehouse", binId: "bin", parentSkuId: "parent", parentQty: 1.5, childSkuId: "child", childQty: 9, lotId: undefined }]);
  });
});
