import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FinishedGoodsView } from "../components/mgr/views/finished-goods";
import { WeeklyCountView } from "../components/mgr/views/weekly-count";
import { TapBoardView } from "../components/mgr/views/tap-board";
import { MaterialsOnHandView } from "../components/mgr/views/materials-on-hand";
import { KegFleetView } from "../components/mgr/views/keg-fleet";
import { PickSheetView } from "../components/mgr/views/pick-sheet";
import { finishedGoodsList, finishedGoodsMovements } from "./fixtures/inventory";
import { weeklyCount, tapBoard, tapBoardSkus } from "./fixtures/taproom";
import { materialsOnHandList } from "./fixtures/purchasing";
import { kegFleet } from "./fixtures/kegs";
import { pickSheet } from "./fixtures/pick-sheet";
import { DEMO_TIME_ZONE } from "./fixtures/settings";
import { toFinishedGoodsViewProps } from "../lib/mgr/finished-goods-view";
import { toMaterialsOnHandViewProps } from "../lib/mgr/materials-on-hand-view";
import { toKegFleetViewProps } from "../lib/mgr/keg-fleet-view";
import { toPickSheetViewProps } from "../lib/mgr/pick-sheet-view";
import { ComplianceMonthsView } from "../components/mgr/views/compliance-months";
import { navTitle, STAFF_NAV } from "../lib/mgr/nav";
import { VendorsView } from "../components/mgr/views/vendors";
import { toVendorsViewProps } from "../lib/mgr/vendors-view";

const destinations = [
  ["/inventory", "Finished goods", createElement(FinishedGoodsView, { model: toFinishedGoodsViewProps(finishedGoodsList), movements: finishedGoodsMovements })],
  ["/taproom", "Weekly count", createElement(WeeklyCountView, { model: weeklyCount })],
  ["/taproom/board", "Tap board", createElement(TapBoardView, { state: tapBoard, skus: tapBoardSkus, timeZone: DEMO_TIME_ZONE, navigation: { locations: [{ value: "taproom", label: "Taproom" }], location: "taproom" } })],
  ["/materials", "Materials on hand", createElement(MaterialsOnHandView, { model: toMaterialsOnHandViewProps(materialsOnHandList) })],
  ["/kegs", "Keg fleet", createElement(KegFleetView, { model: toKegFleetViewProps(kegFleet) })],
] as const;

describe("destination names", () => {
  it.each(destinations)("uses one sidebar, heading and tab name for %s", (href, name, view) => {
    const entry = STAFF_NAV.flatMap(tab => tab.children ?? []).find(item => item.href === href)!;
    expect(entry.label).toBe(name);
    expect(navTitle(href)).toBe(name);
    expect(renderToStaticMarkup(view)).toContain(`>${entry.label}</h1>`);
  });
});

it("uses the canonical navigation title for the Pick sheet heading", () => {
  expect(renderToStaticMarkup(createElement(PickSheetView, { model: toPickSheetViewProps(pickSheet, ["warehouse"]) }))).toContain(`>${navTitle("/pick")}</h1>`);
});

it("Compliance returns to More through the shared header", () => {
  const markup = renderToStaticMarkup(createElement(ComplianceMonthsView, {
    model: { backHref: "/more", cadences: ["Monthly"], cadence: 0, months: [], registry: { key: "registry", title: "Licenses", detail: "" }, lots: [] },
  }));
  expect(markup).toMatch(/href="\/more"[^>]*>[\s\S]*?More<\/a>/);
});

it("Vendors returns to More without replacing the shared header", () => {
  const markup = renderToStaticMarkup(createElement(VendorsView, {
    model: toVendorsViewProps({ backHref: "/more" }),
    createAction: createElement("button", null, "Add vendor"),
  }));
  expect(markup).toMatch(/href="\/more"[^>]*>[\s\S]*?More<\/a>/);
  expect(markup).toContain(">Vendors</h1>");
  expect(markup).toContain(">Add vendor</button>");
});
