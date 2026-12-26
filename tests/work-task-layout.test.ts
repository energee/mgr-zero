import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkList } from "../app/(app)/work/work-list";
import { WorkView } from "../components/mgr/views/work";
import { QueueTable } from "../components/mgr/views/queue-table";
import { workWarehouse } from "./fixtures/work";
import { replenishmentDemo } from "./fixtures/replenishment";
import { PickSheetView } from "../components/mgr/views/pick-sheet";
import { ReplenishmentView } from "../components/mgr/views/replenishment";
import { workHrefsFor } from "../components/mgr/work-tabs";
import { defaultWorkKinds } from "../lib/commands/landings";
import type { StaffRole } from "../lib/commands/registry";
import { toPickSheetViewProps } from "../lib/mgr/pick-sheet-view";
import { toWorkViewProps, workFromQuery } from "../lib/mgr/work-view";

const replenishment = {
  backHref: "/work", locationId: null, locationName: null,
  locations: [], sources: [], suggestions: [], allocations: [], shortfalls: [], canEdit: false,
};

describe("Work task layout (#1259)", () => {
  it("tells only a role that can enter quantities that it still can when stock meets the pars", () => {
    const met = { ...replenishmentDemo, suggestions: replenishmentDemo.suggestions.map(suggestion => ({ ...suggestion, suggested: 0 })) };
    const html = (canEdit: boolean) => renderToStaticMarkup(createElement(ReplenishmentView, { model: { ...met, canEdit }, fromLocationId: "lantern-warehouse", qtys: {} }));
    expect(html(true)).toContain("You can still enter transfer quantities.");
    expect(html(false)).not.toContain("You can still enter transfer quantities.");
  });

  it.each(["Pick", "Replenishment"])("uses the sidebar heading, Work back link, and selected navigation on %s", (title) => {
    const workHrefs = workHrefsFor(["warehouse"]);
    const view = title === "Pick"
      ? createElement(PickSheetView, { model: toPickSheetViewProps({ orders: [] }, ["warehouse"]), backHref: "/work", workHrefs, filters: null })
      : createElement(ReplenishmentView, { model: replenishment, fromLocationId: "", qtys: {}, workHrefs });
    const html = renderToStaticMarkup(view);
    expect(html).toMatch(new RegExp(`<h1[^>]*>${title}</h1>`));
    expect(html).toMatch(/<a[^>]*href="\/work"[^>]*>(?:(?!<\/a>)[\s\S])*Work<\/a>/);
    expect(html).not.toContain("Finished goods");
    const selected = [...html.matchAll(/<a\b[^>]*role="tab"[^>]*>(.*?)<\/a>/g)]
      .filter(([tag]) => tag.includes('aria-selected="true"'));
    expect(selected.map(([, text]) => text)).toEqual([title]);
    expect(html).toContain('href="/pick"');
    expect(html).toContain('href="/replenishment"');
  });

  it("keeps task navigation role-filtered without adding nonexistent Work result kinds", () => {
    expect(workHrefsFor(["warehouse"])).toMatchObject({ pick: "/pick", replenishment: "/replenishment" });
    expect(workHrefsFor(["sales"]).pick).toBeUndefined();
    expect(workHrefsFor(["sales"]).replenishment).toBe("/replenishment");
    expect(workHrefsFor(["brewer"]).replenishment).toBeUndefined();
    expect(toWorkViewProps({ rows: [] }).workChips).not.toContain("pick");
    expect(toWorkViewProps({ rows: [] }).workChips).not.toContain("replenishment");
    const html = renderToStaticMarkup(createElement(WorkList, {
      rows: [], defaults: ["orders"], clock: { timeZone: "UTC", now: new Date("2026-12-10T12:00:00Z") }, createAction: null, chips: Object.keys(workHrefsFor(["warehouse"])),
    }));
    expect(html).toContain('href="/pick"');
    expect(html).toContain('href="/replenishment"');
    const sales = renderToStaticMarkup(createElement(WorkList, {
      rows: [], defaults: ["orders"], clock: { timeZone: "UTC", now: new Date("2026-12-10T12:00:00Z") }, createAction: null, chips: Object.keys(workHrefsFor(["sales"])),
    }));
    expect(sales).not.toContain('href="/pick"');
    expect(sales).toContain('href="/replenishment"');
  });

  it.each([
    [["warehouse"], ["All tasks", "Orders", "Purchase orders", "Deliveries"]],
    [["brewer"], ["All tasks", "Batches", "Packaging"]],
    [["sales"], ["All tasks", "Orders"]],
    [["admin"], ["All tasks", "Orders", "Batches", "Packaging", "Purchase orders", "Deliveries"]],
  ] as [StaffRole[], string[]][])("offers %s only filters their queue can fill", (roles, names) => {
    const html = renderToStaticMarkup(createElement(WorkList, {
      rows: [], defaults: defaultWorkKinds(roles), clock: { timeZone: "UTC", now: new Date("2026-12-10T12:00:00Z") }, createAction: null, chips: Object.keys(workHrefsFor(roles)),
    }));
    expect([...html.matchAll(/<button\b[^>]*role="tab"[^>]*>(.*?)<\/button>/g)].map(([, text]) => text)).toEqual(names);
  });

  it("keeps full-list destinations separate from queue filters", () => {
    const html = renderToStaticMarkup(createElement(WorkView, {
      model: { ...toWorkViewProps(workWarehouse), workHrefs: workHrefsFor(["warehouse"]) },
    }));
    expect(html).toContain('aria-label="Work destinations"');
    expect(html).toContain('aria-label="Filter work"');
    expect(html).toMatch(/<a\b[^>]*href="\/packaging"[^>]*>Packaging<\/a>/);
    expect(html).toMatch(/<button\b[^>]*role="tab"[^>]*>Packaging<\/button>/);
    expect(html).not.toMatch(/<button\b[^>]*role="tab"[^>]*>Transfers<\/button>/);
    expect(html).toMatch(/<a\b[^>]*href="\/pick"[^>]*>Pick<\/a>/);
    expect(html).toMatch(/<a\b[^>]*href="\/replenishment"[^>]*>Replenishment<\/a>/);
  });

  it("keeps same-supplier receipts and an unscheduled pick distinguishable", () => {
    const supplierName = "Demo Meadow Supply";
    const po = { kind: "POs" as const, supplierName, href: "/purchase-orders/po", verb: "Receive", tone: "info" as const, dueAt: null };
    const model = workFromQuery([
      { ...po, id: "po-2", poNumber: "PO-0002", label: `PO-0002 · ${supplierName}`, detail: "partially received · due Dec 13, 2026" },
      { ...po, id: "po-3", poNumber: "PO-0003", label: `PO-0003 · ${supplierName}`, detail: "sent · due Dec 20, 2026" },
      { kind: "orders", id: "order", orderId: "order", customerName: "Demo Juniper Bottle Shop", label: "ORD-0002", detail: "pick due · no ship date", href: "/orders/order/pick", verb: "Pick", tone: "info", dueAt: null },
    ], ["orders", "POs"], { timeZone: "UTC", now: new Date("2026-12-13T12:00:00Z") });
    expect(model.rows.map(row => row.title)).toEqual(["PO-0002", "PO-0003", "ORD-0002"]);
    expect(model.rows.every(row => !row.overdue)).toBe(true);
    const html = renderToStaticMarkup(createElement(QueueTable, { rows: model.rows }));
    expect(html).toMatch(/PO-0002[^]*?Demo Meadow Supply[^]*?partially received · due Dec 13, 2026/);
    expect(html).toMatch(/PO-0003[^]*?Demo Meadow Supply[^]*?sent · due Dec 20, 2026/);
    expect(html).toMatch(/ORD-0002[^]*?Demo Juniper Bottle Shop[^]*?pick due · no ship date/);
  });

  it("shows Overdue in the desktop table even when no row carries a state", () => {
    const row = { key: "reading", title: "FV3", detail: "reading due", overdue: true };
    const cells = renderToStaticMarkup(createElement(QueueTable, { rows: [row] })).split("<td").filter(cell => cell.includes("Overdue"));
    expect(cells).toHaveLength(2); // the phone line and the desktop State cell
  });

  it("draws the Work rows as Today's dense queue table, one row per item with its verb (rows-like-today task 2)", () => {
    const html = renderToStaticMarkup(createElement(WorkView, { model: toWorkViewProps(workWarehouse) }));
    expect(html.match(/<table/g)).toHaveLength(1);
    expect(html).toContain("[&amp;_td]:py-1");
    expect(html).not.toContain('data-slot="item"');
  });
});
