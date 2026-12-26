// tests/label-orders-view.test.ts — the Labels section of the Packaging page
// (lib/mgr/label-orders-view.ts): one row per canning date with labels to order
// or a label order not yet received, worded as docs/plans/label-orders.md says.
// No database: rows are list_label_needs results built by hand. The button
// (app/(app)/packaging/label-order-button.tsx) renders with its command hook
// and E.act observed, so its recovery target and click are checked.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
const { action, acts } = vi.hoisted(() => ({
  action: { busy: false, error: null, succeeded: null as string | null, run: vi.fn() },
  acts: [] as unknown[][],
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandAction: () => action }));
vi.mock("@/components/mgr/e", async (original) => {
  const { E } = await original<typeof import("@/components/mgr/e")>();
  return { E: { ...E, act: (...args: Parameters<typeof E.act>) => { acts.push(args); return E.act(...args); } } };
});
import { LabelOrderButton } from "../app/(app)/packaging/label-order-button";
import { DraftButton } from "../app/(app)/planning/draft-button";
import { PackagingRunsView } from "../components/mgr/views/packaging-runs";
import { toLabelRows } from "../lib/mgr/label-orders-view";
import { toPackagingRunsViewProps } from "../lib/mgr/packaging-runs-view";
import type { LabelNeedRow } from "../lib/commands/purchasing";

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));

const DATE = "2026-12-23";
const ORDER_BY = "2026-12-16";

/** One beer on the date: 3,264 labels to order, nothing in stock, no orders. */
function need(brandName: string, o: Partial<LabelNeedRow> = {}): LabelNeedRow {
  return {
    brewery_id: "brewery", planned_on: DATE, material_id: `label-${brandName}`, brand_id: `brand-${brandName}`,
    qty_needed: 3264, qty_through: 3264, on_hand: 0, on_order: 0, available: 0, qty_to_order: 3264,
    qty_drafted: 0, draft_po_id: null, open_po_id: null, warning_po_id: null, warning_expected_on: null,
    order_by: ORDER_BY, due: false, late: false,
    brandName, brandAlias: null, draftPoNumber: null, openPoNumber: null, warningPoNumber: null, ...o,
  };
}

/** Four beers, 13,272 labels in all. */
const four = (o: Partial<LabelNeedRow> = {}) => [
  need("Bird #3", o), need("Lantern", o), need("Harbor IV", { ...o, qty_needed: 3360, qty_through: 3360, qty_to_order: 3360 }),
  need("Tidewater", { ...o, qty_needed: 3384, qty_through: 3384, qty_to_order: 3384 }),
];

const drafted = { draft_po_id: "po-3", draftPoNumber: "PO-0003", qty_drafted: 3264 };
const sent = { open_po_id: "po-3", openPoNumber: "PO-0003" };
const one = (rows: LabelNeedRow[], canOrder = true) => {
  const out = toLabelRows(rows, canOrder);
  expect(out).toHaveLength(1);
  return out[0];
};

describe("toLabelRows", () => {
  it("names a draft that holds the date's labels and links it", () => {
    expect(one([need("Bird #3", drafted)])).toEqual({
      key: DATE, title: "Wed, Dec 23", detail: "PO-0003 draft, not sent", late: false,
      po: { text: "PO-0003", href: "/purchase-orders/po-3" },
    });
  });

  it("says when a draft was due once the order-by date has passed", () => {
    expect(one([need("Bird #3", { ...drafted, due: true, late: true })])).toMatchObject({
      detail: "PO-0003 draft, not sent · was due Wed, Dec 16", late: true, po: { text: "PO-0003" },
    });
  });

  it("names the first beer a draft is short for", () => {
    const rows = [need("Lantern", drafted), need("Bird #3", { ...drafted, qty_drafted: 3168 })];
    expect(one(rows)).toMatchObject({ detail: "PO-0003 draft has 3,168 for Bird #3 · needs 3,264", po: { text: "PO-0003" } });
  });

  it("says when a short draft was due once the order-by date has passed", () => {
    const rows = [need("Bird #3", { ...drafted, qty_drafted: 3168, due: true, late: true })];
    expect(one(rows)).toMatchObject({ detail: "PO-0003 draft has 3,168 for Bird #3 · needs 3,264 · was due Wed, Dec 16", late: true });
  });

  it("tells a brewer who orders labels on a short draft, since labels are still to order", () => {
    const rows = [need("Bird #3", { ...drafted, qty_drafted: 3168 })];
    expect(one(rows, false)).toEqual({
      key: DATE, title: "Wed, Dec 23", late: false,
      detail: "PO-0003 draft has 3,168 for Bird #3 · needs 3,264 · an admin or warehouse member orders labels",
    });
  });

  it("names a beer a draft has no line for, and a beer whose count is unknown, on a mixed date", () => {
    const rows = [need("Bird #3", drafted), need("Lantern", { draft_po_id: "po-3", draftPoNumber: "PO-0003" }),
      need("Harbor IV", { qty_needed: null, qty_through: null, qty_to_order: null })];
    expect(one(rows)).toEqual({
      key: DATE, title: "Wed, Dec 23", late: false,
      detail: "PO-0003 draft has 0 for Lantern · needs 3,264 · Harbor IV: cans per case not set",
      po: { text: "PO-0003", href: "/purchase-orders/po-3" },
    });
  });

  it("is on time on the order-by date itself", () => {
    expect(one(four({ due: true }))).toMatchObject({ detail: "4 beers · 13,272 labels · order by Wed, Dec 16", late: false });
  });

  it("offers a label order for the date's beers, labels and order-by date", () => {
    expect(one(four())).toEqual({
      key: DATE, title: "Wed, Dec 23", detail: "4 beers · 13,272 labels · order by Wed, Dec 16", late: false, draftDate: DATE,
    });
  });

  it("says the order was due, and marks the row late, past the order-by date", () => {
    expect(one(four({ due: true, late: true }))).toMatchObject({ detail: "4 beers · 13,272 labels · order was due Wed, Dec 16", late: true, draftDate: DATE });
  });

  it("counts only the beers still to order when stock covers some", () => {
    const covered = { on_hand: 4000, qty_to_order: 0 };
    const rows = [need("Bird #3"), need("Lantern"), need("Harbor IV", covered), need("Tidewater", covered)];
    expect(one(rows).detail).toBe("2 of 4 beers · 6,528 labels · order by Wed, Dec 16");
  });

  it("names the sent order and what is still to order since", () => {
    expect(one([need("Bird #3", { ...sent, on_order: 3168, qty_to_order: 96 })])).toMatchObject({
      detail: "PO-0003 sent · 96 more for Bird #3 · order by Wed, Dec 16", draftDate: DATE,
    });
  });

  it("counts a later date in full when the sent order holds none of its labels", () => {
    // Eligible incoming was used by the first date, so this date has no contributing order.
    const later = need("Lantern", { qty_needed: 336, qty_through: 816, on_order: 480, qty_to_order: 336 });
    expect(one([later]).detail).toBe("1 beer · 336 labels · order by Wed, Dec 16");
  });

  it.each([
    ["2026-12-30", "PO-0004 due Wed, Dec 30"],
    [null, "PO-0004 delivery unknown"],
  ])("warns about incoming expected %s without suppressing the order action", (expectedOn, warning) => {
    const rows = [need("Bird #3", {
      warning_po_id: "po-4", warningPoNumber: "PO-0004", warning_expected_on: expectedOn,
    })];
    expect(one(rows)).toEqual({
      key: DATE, title: "Wed, Dec 23", late: false, draftDate: DATE,
      detail: `1 beer · 3,264 labels · order by Wed, Dec 16 · ${warning}`,
    });
    expect(one(rows, false)).toEqual({
      key: DATE, title: "Wed, Dec 23", late: false,
      detail: `1 beer · 3,264 labels · order by Wed, Dec 16 · ${warning} · an admin or warehouse member orders labels`,
    });
  });

  it("shows a shared shipment warning once alongside the beers' shortages", () => {
    const rows = four({ warning_po_id: "po-4", warningPoNumber: "PO-0004", warning_expected_on: "2026-12-30" });
    expect(one(rows)).toMatchObject({
      detail: "4 beers · 13,272 labels · order by Wed, Dec 16 · PO-0004 due Wed, Dec 30",
      draftDate: DATE,
    });
  });

  it("distinguishes contributing incoming from a later delivery while still offering the missing labels", () => {
    const rows = [need("Bird #3", {
      ...sent, on_order: 3168, available: 3168, qty_to_order: 96,
      warning_po_id: "po-4", warningPoNumber: "PO-0004", warning_expected_on: null,
    })];
    expect(one(rows)).toMatchObject({
      detail: "PO-0003 sent · 96 more for Bird #3 · order by Wed, Dec 16 · PO-0004 delivery unknown",
      draftDate: DATE,
    });
  });

  it("keeps a short draft's link and unknown count beside its delivery warning", () => {
    const rows = [
      need("Bird #3", {
        ...drafted, qty_drafted: 3168, warning_po_id: "po-4", warningPoNumber: "PO-0004", warning_expected_on: null,
      }),
      need("Harbor IV", { qty_needed: null, qty_through: null, available: null, qty_to_order: null }),
    ];
    expect(one(rows)).toEqual({
      key: DATE, title: "Wed, Dec 23", late: false,
      detail: "PO-0003 draft has 3,168 for Bird #3 · needs 3,264 · PO-0004 delivery unknown · Harbor IV: cans per case not set",
      po: { text: "PO-0003", href: "/purchase-orders/po-3" },
    });
  });

  it("asks for a lead time when the label vendor has none, and is never late", () => {
    expect(one(four({ order_by: null }))).toMatchObject({
      detail: "4 beers · 13,272 labels · set a lead time on the label vendor", late: false, draftDate: DATE,
    });
  });

  it("names a sent order that covers the date and links it", () => {
    expect(one([need("Bird #3", { ...sent, on_order: 3264, available: 3264, qty_to_order: 0 })])).toEqual({
      key: DATE, title: "Wed, Dec 23", detail: "PO-0003 sent, not received", late: false,
      po: { text: "PO-0003", href: "/purchase-orders/po-3" },
    });
  });

  it("draws no row for a date whose labels are all on hand, whatever is on order", () => {
    expect(toLabelRows([need("Bird #3", { on_hand: 3264, on_order: 500, available: 3764, qty_to_order: 0 })], true)).toEqual([]);
  });

  it("names a beer with no cans per case and still draws its date", () => {
    const unknown = { qty_needed: null, qty_through: null, qty_to_order: null };
    expect(one([need("Bird #3", unknown)])).toEqual({
      key: DATE, title: "Wed, Dec 23", detail: "Bird #3: cans per case not set", late: false,
    });
    // An unknown count is not covered: it is left out of "N of M beers".
    expect(one([need("Lantern"), need("Bird #3", unknown)]).detail)
      .toBe("1 beer · 3,264 labels · order by Wed, Dec 16 · Bird #3: cans per case not set");
    const covered = need("Harbor IV", { on_hand: 4000, qty_to_order: 0 });
    expect(one([need("Lantern"), covered, need("Bird #3", unknown)]).detail)
      .toBe("1 of 2 beers · 3,264 labels · order by Wed, Dec 16 · Bird #3: cans per case not set");
  });

  it("names a later date whose count is unknown because an earlier date's is", () => {
    expect(one([need("Lantern", { qty_needed: 336, qty_through: null, qty_to_order: null })]).detail).toBe("Lantern: cans per case not set");
  });

  it("tells a brewer who orders labels, with no button and no order link", () => {
    expect(one(four(), false)).toEqual({
      key: DATE, title: "Wed, Dec 23", late: false,
      detail: "4 beers · 13,272 labels · order by Wed, Dec 16 · an admin or warehouse member orders labels",
    });
    expect(one([need("Bird #3", drafted)], false)).toEqual({ key: DATE, title: "Wed, Dec 23", detail: "PO-0003 draft, not sent", late: false });
  });

  it("draws one row per date, in date order", () => {
    const rows = toLabelRows([need("Bird #3"), need("Bird #3", { planned_on: "2026-12-30", order_by: "2026-12-23" })], true);
    expect(rows.map(row => [row.key, row.title])).toEqual([[DATE, "Wed, Dec 23"], ["2026-12-30", "Wed, Dec 30"]]);
  });
});

describe("the Labels section", () => {
  it("uses SQL's late flag regardless of the rendering timezone or clock", () => {
    const at = new Date("2026-12-16T12:00:00Z");
    for (const timeZone of ["Pacific/Auckland", "UTC"]) {
      const late = { needs: four({ due: true, late: true }), canOrder: true };
      const onTime = { needs: four(), canOrder: true };
      expect(toPackagingRunsViewProps([], timeZone, undefined, at, late).labels[0]).toMatchObject({ late: true });
      expect(toPackagingRunsViewProps([], timeZone, undefined, at, onTime).labels[0]).toMatchObject({ late: false });
    }
  });

  it("sits above Upcoming with the order button or the order's link", () => {
    const run = { id: "run", run_no: 1, planned_on: DATE, started_at: null, closed_at: null, cancelled_at: null, brand_name: "Bird #3", vessel_name: null, qty_planned: 136 };
    const model = toPackagingRunsViewProps([run], "UTC", undefined, new Date("2026-12-15T12:00:00Z"), {
      needs: [...four(), need("Bird #3", { ...drafted, planned_on: "2026-12-30" })], canOrder: true,
    });
    const html = htmlOf(createElement(PackagingRunsView, {
      model, actions: null, labelAction: row => createElement("button", null, `Create label order ${row.draftDate}`),
    }));
    expect(html.indexOf(">Labels<")).toBeGreaterThan(-1);
    expect(html.indexOf(">Labels<")).toBeLessThan(html.indexOf(">Upcoming<"));
    expect(html).toContain("4 beers · 13,272 labels · order by Wed, Dec 16");
    expect(html).toContain(`Create label order ${DATE}`);
    expect(html).toMatch(/href="\/purchase-orders\/po-3"[^>]*>PO-0003</);
  });

  it("is not drawn with no rows", () => {
    const run = { id: "run", run_no: 1, planned_on: DATE, started_at: null, closed_at: null, cancelled_at: null, brand_name: "Bird #3", vessel_name: null, qty_planned: 136 };
    const html = htmlOf(createElement(PackagingRunsView, { model: toPackagingRunsViewProps([run], "UTC"), actions: null }));
    expect(html).toContain(">Upcoming<");
    expect(html).not.toContain(">Labels<");
  });
});

describe("Create label order", () => {
  it("names its date, and drafts that date under its own recovery target", () => {
    const html = htmlOf(createElement(LabelOrderButton, { plannedOn: DATE, title: "Wed, Dec 23", late: false }));
    expect(html.replace(/<[^>]+>/g, "")).toContain("Create label order for Wed, Dec 23");
    const onClick = acts.at(-1)![3] as () => void;
    onClick();
    expect(action.run).toHaveBeenCalledWith("draft_label_order", { plannedOn: DATE }, expect.any(Function), { target: `label-order:${DATE}` });
  });
});

describe("Planning's Create purchase order", () => {
  // busy clears before the push to Purchase orders finishes, and drafts do not count as on order,
  // so a second click in that gap drafted the same purchase order again.
  it("stays off once the order is drafted", () => {
    const button = () => htmlOf(createElement(DraftButton, { materialIds: ["ends"] }));
    expect(button()).not.toContain("disabled=\"\"");
    action.succeeded = "draft_purchase_order_from_requirements";
    expect(button()).toContain("disabled=\"\"");
    action.succeeded = null;
  });
});
