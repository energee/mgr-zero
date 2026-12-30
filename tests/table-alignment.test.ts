// Gates semantic table alignment and the shared Formats / Import drawings (#909 S1).
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { E } from "@/components/mgr/e";
import { OrdersView } from "@/components/mgr/views/orders-list";
import { BatchesView } from "@/components/mgr/views/batches";
import { MonthlyComplianceView } from "@/components/mgr/views/monthly-compliance";
import { FinishedGoodsView } from "@/components/mgr/views/finished-goods";
import { ordersWorkList } from "./fixtures/orders";
import { batchesBrewer } from "./fixtures/production";
import { monthlyComplianceAugust } from "./fixtures/monthly-compliance";
import { finishedGoodsList, finishedGoodsMovements } from "./fixtures/inventory";
import { toOrdersListViewProps } from "@/lib/mgr/orders-list-view";
import { toBatchesViewProps } from "@/lib/mgr/batches-view";
import { toMonthlyComplianceViewProps } from "@/lib/mgr/monthly-compliance-view";
import { toFinishedGoodsViewProps } from "@/lib/mgr/finished-goods-view";
import { PriceGroupsView } from "@/components/mgr/views/price-groups";
import { pricingGrid } from "./fixtures/pricing";
import { toPriceGroupsViewProps } from "@/lib/mgr/price-groups-view";
import { ImportView } from "@/components/mgr/views/import";
import { importPreview } from "./fixtures/import";
import { FormatsView } from "@/components/mgr/views/formats";
import { CatalogView } from "@/components/mgr/views/catalog";
import { catalogBrands, formatsInventory } from "./fixtures/catalog";
import { toCatalogViewProps } from "@/lib/mgr/catalog-view";
import { toFormatsViewProps } from "@/lib/mgr/formats-view";

function cells(html: string, tag: "th" | "td") {
  return [...html.matchAll(new RegExp(`<${tag}\\b[^>]*class="([^"]*)"[^>]*>([\\s\\S]*?)</${tag}>`, "g"))]
    .map(match => ({ alignment: match[1].split(" ").filter(value => value === "text-left" || value === "text-right"), content: match[2].replace(/<[^>]*>/g, "") }));
}

function expectAlignment(html: string, alignment: ("l" | "r")[]) {
  for (const tag of ["th", "td"] as const) {
    const rendered = cells(html, tag);
    expect(rendered.length).toBeGreaterThan(0);
    rendered.forEach((cell, index) => expect(cell.alignment, `${tag}: ${cell.content}`).toEqual([alignment[index % alignment.length] === "r" ? "text-right" : "text-left"]));
  }
}

describe("E.tbl column alignment", () => {
  it("defaults every text column to left and retains real table sections", () => {
    const html = renderToStaticMarkup(E.tbl(["Record", "Match", "State"], [["Long customer name", "Exact match", "Ready"]]));
    expectAlignment(html, ["l", "l", "l"]);
    for (const tag of ["table", "thead", "tbody", "tr", "th", "td"]) expect(html).toMatch(new RegExp(`<${tag}\\b`));
    expect(cells(html, "td").map(cell => cell.content)).toEqual(["Long customer name", "Exact match", "Ready"]);
  });

  it("aligns quantities and amounts right, including a numeric first column", () => {
    const html = renderToStaticMarkup(E.tbl(["Row", "Item", "Qty", "Amount", "State"], [["1", "Hazy IPA", "1,234.5", "−$25.00", "Review"], ["2", "Pils", "0", "—", "Ready"]], ["r", "l", "r", "r", "l"]));
    expectAlignment(html, ["r", "l", "r", "r", "l"]);
    expect(cells(html, "td").map(cell => cell.content)).toContain("−$25.00");
  });

  it("draws each header as a sort button without changing its alignment", () => {
    const html = renderToStaticMarkup(E.tbl(["Item", "Qty"], [["Hazy IPA", "1,234.5"], ["Pils", "0"]], ["l", "r"]));
    expectAlignment(html, ["l", "r"]);
    const heads = [...html.matchAll(/<th\b[^>]*>[\s\S]*?<\/th>/g)].map(match => match[0]);
    for (const head of heads) {
      expect(head).toContain('aria-sort="none"');
      expect(head).toMatch(/<button\b/);
    }
    expect(cells(html, "td").map(cell => cell.content)).toEqual(["Hazy IPA", "1,234.5", "Pils", "0"]);
    expect(html).toContain("shrink-0");
    expect(html).toContain("min-w-max");
  });

  it("draws plain header text when the table is not sortable", () => {
    const html = renderToStaticMarkup(E.tbl(["Item", "Qty"], [["Hazy IPA", "1"]], ["l", "r"], { sortable: false }));
    expectAlignment(html, ["l", "r"]);
    expect(html).not.toContain("aria-sort");
    expect(html).not.toMatch(/<button\b/);
    expect(cells(html, "th").map(cell => cell.content)).toEqual(["Item", "Qty"]);
  });

  it("leaves unspecified columns left when alignment is partial", () => {
    expectAlignment(renderToStaticMarkup(E.tbl(["Qty", "Record", "State"], [["0", "Missing amount", "Unknown"]], ["r"])), ["r", "l", "l"]);
  });

  it("aligns Formats text left and volume right", () => {
    expectAlignment(renderToStaticMarkup(createElement(FormatsView, { model: toFormatsViewProps(formatsInventory) })), ["l", "l", "r", "l"]);
  });

  it("aligns Import row numbers right and text left", () => {
    expectAlignment(renderToStaticMarkup(createElement(ImportView, { model: importPreview })), ["r", "l", "l", "l"]);
  });

  it("keeps every format value in labeled phone records and desktop columns, the name linking the format", () => {
    const model = toFormatsViewProps({ ...formatsInventory, formatHref: row => `/catalog/formats/${row.id}` });
    const html = renderToStaticMarkup(createElement(FormatsView, { model }));
    const records = html.split(/data-slot="item"(?=[\s>])/).slice(1);
    expect(records.length).toBe(model.rows.length);
    expect(cells(html, "td").length).toBe(model.rows.length * 4);
    expect(cells(html, "td").filter((_, index) => index % 4 === 0).map(cell => cell.content)).toEqual(model.rows.map(row => row.cells[0]));
    expect(html).not.toContain("Open format");
    records.forEach((record, index) => {
      const row = model.rows[index];
      for (const value of row.cells) expect(record).toContain(value);
      expect([...record.matchAll(/<dt\b[^>]*>(.*?)<\/dt>/g)].map(match => match[1])).toEqual(model.headers.slice(1));
      expect(record).toMatch(new RegExp(`<a\\b[^>]*href="${row.href}"[^>]*>${row.cells[0]}</a>`));
    });
  });

  it("renders the Catalog brand table with text left, and counts and COLA right at the table's edge", () => {
    const html = renderToStaticMarkup(createElement(CatalogView, { model: toCatalogViewProps(catalogBrands) }));
    expectAlignment(html, ["l", "l", "r", "r", "r"]);
  });

  it("keeps import results and original preview row numbers with text results left", () => {
    const rowError = "Name already exists";
    const html = renderToStaticMarkup(createElement(ImportView, { model: {
      ...importPreview, step: 3, previewRows: [2, 4],
      rows: [...importPreview.rows, { name: "Fourth cafe" }],
      validation: [["Missing type"], [], ["Missing channel"], []],
      result: { committed: 1, blocked: 1, outcomes: [
        { row: 1, status: "committed", result: { id: "saved-record" } },
        { row: 2, status: "blocked", error: rowError },
      ] },
    } }));
    // Row, Record, Result (#1497): the row number right, the record name and result text left.
    expectAlignment(html, ["r", "l", "l"]);
    const values = cells(html, "td").map(cell => cell.content);
    expect(values.filter((_, index) => index % 3 === 0)).toEqual(["1", "2", "3", "4"]);
    expect(values[2]).toBe("Left out: Missing type");
    expect(values[4]).toBe("Al’s Bar");
    expect(values[5]).toBe("Imported");
    expect(values.join(" ")).not.toContain("saved-record");
    expect(values[8]).toBe("Left out: Missing channel");
    expect(values[11]).toBe(`Blocked: ${rowError}`);
  });

  it("keeps every format and group of the showing channel in the scrollable price matrix", () => {
    const model = toPriceGroupsViewProps(pricingGrid);
    const html = renderToStaticMarkup(createElement(PriceGroupsView, { model }));
    expectAlignment(html, ["l", ...model.formats.map(() => "r" as const)]);
    expect((html.match(/<table\b/g) ?? []).length).toBe(1);
    expect(cells(html, "th").length).toBe(model.formats.length + 1);
    expect(cells(html, "td").length).toBe(model.channel!.rows.length * (model.formats.length + 1));
    expect(html).toContain("overflow-x-auto");
    for (const row of model.channel!.rows) for (const value of row.cells) if (value !== null) expect(html).toContain(`value="${value}"`);
  });
});

/** Rendered headers: each one's text and whether it is a sort button. */
function sortHeads(view: ReactNode) {
  const html = renderToStaticMarkup(createElement("div", null, view));
  return [...html.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(match => ({ text: match[1].replace(/<[^>]*>/g, ""), sorts: /<button\b/.test(match[1]) }));
}

describe("view table sorting", () => {
  it.each([
    ["Orders", "Status", createElement(OrdersView, { model: toOrdersListViewProps(ordersWorkList) })],
    ["Batches", "Vessel and latest reading", createElement(BatchesView, { model: toBatchesViewProps(batchesBrewer) })],
  ])("%s sorts its %s column by an explicit value, since the cell is a component", (_name, header, view) => {
    expect(sortHeads(view).filter(head => head.text === header).map(head => head.sorts)).toContain(true);
  });

  // Finished goods lists SKUs under a heading per brand, and sorting would scatter them.
  it.each([
    ["Monthly compliance", createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(monthlyComplianceAugust) })],
    ["Price groups", createElement(PriceGroupsView, { model: toPriceGroupsViewProps(pricingGrid) })],
    ["Finished goods", createElement(FinishedGoodsView, { model: toFinishedGoodsViewProps(finishedGoodsList), movements: finishedGoodsMovements })],
  ])("%s keeps its saved row order: no header sorts", (_name, view) => {
    const heads = sortHeads(view);
    expect(heads.length).toBeGreaterThan(0);
    expect(heads.filter(head => head.sorts)).toEqual([]);
  });
});
