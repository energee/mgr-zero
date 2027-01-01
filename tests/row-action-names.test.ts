// tests/row-action-names.test.ts — a list's row buttons each say which row they
// act on (#2727, #2725). The words on screen stay the bare verb; the row's name
// follows it as hidden text (E.verb). RecordTable draws a desktop and a phone
// copy of every row, so names are compared as a set.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh() {}, push() {}, replace() {} }),
}));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => "brewery", useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
import { BatchesView } from "@/components/mgr/views/batches";
import { DriverRouteView } from "@/components/mgr/views/driver-route";
import { PlanningView } from "@/components/mgr/views/planning";
import { PortalOrdersView } from "@/components/mgr/views/portal-orders";
import { SkuEditForm } from "@/app/(app)/catalog/sku-form";
import { toPortalOrdersViewProps } from "@/lib/mgr/portal-orders-view";
import { FinishedGoodsView } from "@/components/mgr/views/finished-goods";
import { OrdersView } from "@/components/mgr/views/orders-list";
import { PackagingRunsView } from "@/components/mgr/views/packaging-runs";
import { PickSheetView } from "@/components/mgr/views/pick-sheet";
import { QueueTable, type QueueRow } from "@/components/mgr/views/queue-table";
import { ProposalsView } from "@/components/mgr/views/proposals";
import { toProposalViewProps } from "@/lib/mgr/proposal-view";
import { RoutesView } from "@/components/mgr/views/routes";
import { TapBoardView } from "@/components/mgr/views/tap-board";
import { TransfersView } from "@/components/mgr/views/transfers";
import { ColaReview } from "@/app/(app)/catalog/cola-review";
import { ReleaseForm } from "@/app/(app)/catalog/release-form";
import { RecordPaymentForm } from "@/app/(app)/invoices/[id]/payment-form";
import { CountForm } from "@/app/(app)/materials/count-form";
import type { FinishedGoodsRowView } from "@/lib/mgr/finished-goods-view";
import type { OrdersListRowView } from "@/lib/mgr/orders-list-view";
import type { PackagingRunRowView, ReadyTankRowView } from "@/lib/mgr/packaging-runs-view";
import type { TapInterval } from "@/lib/mgr/tap-board-state";
import { finishedGoodsMovements } from "./fixtures/inventory";
import { tapBoard } from "./fixtures/taproom";
import { batchReleaseForms } from "@/lib/mgr/release-view";

/** What a screen reader reads for each link and button whose name starts with one of `verbs`. */
function names(view: ReactElement, ...verbs: string[]) {
  const texts = [...renderToStaticMarkup(view).matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/g)]
    .map(([, , attributes, body]) => /aria-label="([^"]*)"/.exec(attributes)?.[1] ?? body.replace(/<[^>]+>/g, ""));
  return [...new Set(texts.filter(text => verbs.some(verb => text.startsWith(verb))))];
}

function links(view: ReactElement) {
  return [...renderToStaticMarkup(view).matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
    .map(([, href, text]) => [text.replace(/<[^>]+>/g, ""), href]);
}

const noChips = { workChips: ["all"], workChipIndex: 0 };

describe("row actions name their row", () => {
  it("keeps delivery and refusal links on their own stop", () => {
    const stops = [1, 2, 3, 4].map(n => ({
      key: String(n), title: `Stop ${n} · Dock`, detail: "",
      ...n < 3 ? { next: n === 1, deliverHref: `/work/deliveries/${n}` } : { outstanding: 1, returnHref: `/work/deliveries/${n}/return` },
    }));
    const targets = links(createElement(DriverRouteView, { model: { title: "Route", departed: "8 AM", driverVehicle: "Van", stops } }));
    expect(targets).toEqual(expect.arrayContaining([
      ["Deliver Stop 1 · Dock", "/work/deliveries/1"], ["Deliver Stop 2 · Dock", "/work/deliveries/2"],
      ["Check in Stop 3 · Dock", "/work/deliveries/3/return"], ["Check in Stop 4 · Dock", "/work/deliveries/4/return"],
    ]));
  });

  it("Planning links to the named material", () => {
    const rows = ["Malt", "Hops"].map(title => ({ key: title, title, detail: "", quantity: "2", warning: false, setVendorHref: `/materials?q=${title}` }));
    const groups = [{ key: "none", vendor: null, rows, draftIds: [], draftOrders: [] }];
    expect(links(createElement(PlanningView, { model: { groups } }))).toEqual(expect.arrayContaining([
      ["Set vendor Malt", "/materials?q=Malt"], ["Set vendor Hops", "/materials?q=Hops"],
    ]));
  });

  it("keeps each buyer action separate from its order link", () => {
    const orders = ["draft", "draft", "shipped", "shipped"].map((status, i) => ({
      id: `o${i}`, order_no: 1000 + i, status, requested_ship_date: null, order_lines: [],
    }));
    const model = toPortalOrdersViewProps({ breweryName: "Test", orders });
    const targets = links(createElement(PortalOrdersView, { model, linkRows: true }));
    expect(targets).toEqual(expect.arrayContaining([
      ["Continue / edit ORD-1000", "/portal?draft=o0"], ["Continue / edit ORD-1001", "/portal?draft=o1"],
      ["Reorder ORD-1002", "/portal?reorder=o2"], ["Reorder ORD-1003", "/portal?reorder=o3"],
    ]));
    for (const order of orders) expect(targets).toContainEqual([`ORD-${order.order_no}`, `/portal/orders/${order.id}`]);
  });

  it("names the SKU on the trigger shared by both brand lists", () => {
    const edits = ["Case", "Keg"].map(formatName => createElement(SkuEditForm, { key: formatName, formatName,
      sku: { id: formatName, name: `Pils · ${formatName}`, active: true, upc: null, batch_share: null, portal_from_stock: true },
    }));
    expect(names(createElement("div", null, edits), "Edit SKU")).toEqual(["Edit SKU Pils · Case", "Edit SKU Pils · Keg"]);
  });

  it("Today and Work", () => {
    const rows: QueueRow[] = ["ORD-0001", "ORD-0002"].map(title => ({ key: title, title, detail: "", verb: "Confirm", tone: "info", href: `/orders/${title}/confirm` }));
    expect(names(createElement(QueueTable, { rows, linkRows: true }), "Confirm")).toEqual(["Confirm ORD-0001", "Confirm ORD-0002"]);
  });

  it("distinguishes decisions on two orders awaiting confirmation", () => {
    const rows = ["ORD-0001", "ORD-0002"].map(id => ({
      id, model: toProposalViewProps({
        command: "confirm_order", agentName: "Agent", timeZone: "UTC", description: "", undo: "",
        status: "pending", failure: null, rows: [{ field: "orderId", value: id }],
      }),
    }));
    const list = createElement(ProposalsView, { rows });
    expect(names(list, "Approve")).toEqual(["Approve ORD-0001", "Approve ORD-0002"]);
    expect(names(list, "Decline")).toEqual(["Decline ORD-0001", "Decline ORD-0002"]);
  });

  it("Orders", () => {
    const rows = ["ORD-0001", "ORD-0002"].map(orderNo => ({ key: orderNo, orderNo, customer: "Ridgeline", shipDate: null, status: "confirmed", statusLabel: "Confirmed", action: { verb: "Pick", tone: "info", href: `/orders/${orderNo}/pick` } }) as OrdersListRowView);
    const model = { status: "all", statusOptions: [], rows } as unknown as Parameters<typeof OrdersView>[0]["model"];
    expect(names(createElement(OrdersView, { model }), "Pick ")).toEqual(["Pick ORD-0001", "Pick ORD-0002"]);
  });

  it("Pick", () => {
    const rows = ["Ridgeline · ORD-0001", "Ridgeline · ORD-0002"].map(title => ({ key: title, title, detail: "", action: { verb: "Pick", tone: "info", href: "/" } }));
    const model = { groups: [{ key: "g", title: "Dec 30, 2026", rows, totals: [] }] } as unknown as Parameters<typeof PickSheetView>[0]["model"];
    expect(names(createElement(PickSheetView, { model, linkRows: true }), "Pick ")).toEqual(["Pick Ridgeline · ORD-0001", "Pick Ridgeline · ORD-0002"]);
  });

  it("Deliveries and Transfers", () => {
    const rows = ["First", "Second"].map(title => ({ key: title, title, detail: "", verb: "Return", tone: "attention" as const, href: `/${title}` }));
    const routes = { title: "Deliveries", status: "open", statusOptions: [], rows, ...noChips } as unknown as Parameters<typeof RoutesView>[0]["model"];
    const transfers = { title: "Transfers", rows, ...noChips } as unknown as Parameters<typeof TransfersView>[0]["model"];
    expect(names(createElement(RoutesView, { model: routes }), "Return")).toEqual(["Return First", "Return Second"]);
    expect(names(createElement(TransfersView, { model: transfers, linkRows: true }), "Return")).toEqual(["Return First", "Return Second"]);
  });

  it("Packaging: a run by its number, a ready tank by its name", () => {
    const upcoming = ["RUN-0001", "RUN-0002"].map(runNo => ({ key: runNo, runNo, brand: "Pils", date: "Dec 30, 2026", verb: "Close", tone: "attention", href: `/packaging/${runNo}` }) as unknown as PackagingRunRowView);
    const ready: ReadyTankRowView[] = ["BBT1", "BBT2"].map(tank => ({ key: tank, tank, brand: "Pils", batch: "B-0001", volume: "10 bbl", href: `/packaging?tank=${tank}` }));
    const view = createElement(PackagingRunsView, { model: { upcoming, recent: [], labels: [], ...noChips }, ready, actions: null });
    expect(names(view, "Close", "Schedule")).toEqual(["Schedule BBT1", "Schedule BBT2", "Close RUN-0001", "Close RUN-0002"]);
  });

  it("Finished goods: the package with its brand, or a package that has no brand", () => {
    const row = (key: string, name: string, brand?: string) => ({ key, name, brand, onHand: "1", allocated: "0", atp: "1", shortfallHref: "/", movementHref: `/inventory?skuId=${key}` }) as FinishedGoodsRowView;
    const model = { rows: [row("a", "Case", "Pils"), row("b", "Case", "Stout"), row("c", "Gift box")] };
    expect(names(createElement(FinishedGoodsView, { model, createAction: "New", movements: finishedGoodsMovements }), "Record movement"))
      .toEqual(["Record movement Pils · Case", "Record movement Stout · Case", "Record movement Gift box"]);
  });

  it("Batches: Reading by its vessel", () => {
    const readings = ["FV1", "FV2"].map(vessel => ({ key: vessel, vessel, reading: "3.2 °P", href: `/cellar/${vessel}/reading` }));
    const active = [{ key: "b", batchNo: "B-0001", brand: "Pils", recipe: "Pils", plannedBbl: "10", readings }];
    const model = { title: "Batches", planned: [], active, ...noChips } as unknown as Parameters<typeof BatchesView>[0]["model"];
    expect(names(createElement(BatchesView, { model }), "Reading")).toEqual(["Reading FV1", "Reading FV2"]);
  });

  it("Tap board: the tap and the beer, since a keg may have no tap number", () => {
    const tap = (id: string, tap_number: string | null, label: string) => ({ id, tap_number, label, sku_id: null, sku_name: null, nominal_bbl: 0.5, opened_at: "2026-12-29T12:00:00Z", opened_by_label: null, opening_fill: 1 }) as unknown as TapInterval;
    const state = { sheet: null, snapshot: { open: [tap("a", "1", "Cider"), tap("b", null, "Porter")], history: [] } };
    const view = createElement(TapBoardView, { state, skus: [], timeZone: "UTC", navigation: { locations: [{ value: "t", label: "Taproom" }], location: "t" } });
    expect(names(view, "Swap", "Kick")).toEqual(["Swap Tap 1 · Cider", "Kick Tap 1 · Cider", "Swap Porter", "Kick Porter"]);
  });

  it("names same-beer actions by local opening time and breaks guest ties by interval after refresh", () => {
    const own = { ...tapBoard.snapshot.open[0], tap_number: null, sku_name: "Lantern Pils", opened_at: "2026-12-29T01:00:00Z" };
    const guest = { ...own, sku_id: null, sku_name: null, label: "Guest cider" };
    const open = [own, { ...own, id: "second", opened_at: "2026-12-29T02:00:00Z" }, { ...guest, id: "guest-1" }, { ...guest, id: "guest-2" }];
    const actions = (rows: TapInterval[]) => names(createElement(TapBoardView, {
      state: { sheet: null, snapshot: { open: rows, history: [] } }, skus: [], timeZone: "America/New_York",
      navigation: { locations: [{ value: "t", label: "Taproom" }], location: "t" },
    }), "Swap", "Kick");
    const titles = [
      "Lantern Pils · 0.5 bbl · opened Dec 28, 2026, 8:00 PM",
      "Lantern Pils · 0.5 bbl · opened Dec 28, 2026, 9:00 PM",
      "Guest cider · 0.5 bbl · opened Dec 28, 2026, 8:00 PM · reference guest-1",
      "Guest cider · 0.5 bbl · opened Dec 28, 2026, 8:00 PM · reference guest-2",
    ];
    const verbs = (title: string) => [`Swap ${title}`, `Kick ${title}`];
    expect(actions(open)).toEqual(titles.flatMap(verbs));
    expect(actions(open.toReversed().map(tap => ({ ...tap })))).toEqual(titles.toReversed().flatMap(verbs));
  });

  it("the forms a row opens: Count, Find COLA, Release for ordering and Record payment", () => {
    const [release] = batchReleaseForms([{ batch_id: "b", batch_no: 7, sku_id: "s", planned_bbl: 10, wholesale_bbl: null, needed_by: "2026-12-30", skus: { name: "Case", brands: { name: "Pils" } } }], "2026-12-29");
    expect(names(createElement(CountForm, { materials: [{ id: "m", name: "Pale Malt", uom: "lb" }], locations: [], bins: [], onHand: [] }), "Count")).toEqual(["Count Pale Malt"]);
    expect(names(createElement(ColaReview, { brands: [{ id: "b", name: "Pils", alias: null, colas: [] }], single: true }), "Find")).toEqual(["Find COLA Pils"]);
    expect(names(createElement(ReleaseForm, { title: `Release for ordering · ${release.title}`, forms: [release] }), "Release")).toEqual([`Release for ordering · ${release.title}`]);
    expect(names(createElement(RecordPaymentForm, { invoiceId: "i", invoiceLabel: "INV-1042 · Al’s Bar", balanceCents: 100, today: "2026-12-29", quickbooksConnected: false }), "Record")).toEqual(["Record payment INV-1042 · Al’s Bar"]);
  });
});
