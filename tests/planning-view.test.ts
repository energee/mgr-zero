import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PlanningView } from "../components/mgr/views/planning";
import { planningDemo } from "./fixtures/planning";
import { toPlanningViewProps, type PlanningViewModel } from "../lib/mgr/planning-view";
import type { ReleaseBatchRow, ReleaseRow } from "../lib/mgr/release-view";
import { activeTab, STAFF_NAV } from "../lib/mgr/nav";
import type { StaffRole } from "../lib/commands/registry";

const htmlOf = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));
const rows = (model: PlanningViewModel) => model.groups.flatMap((group) => group.rows);
const gap = {
  material_id: "ends", material_name: "Ends", base_uom: "each", purchase_uom: "case",
  required: 10, projected: 0, on_hand: 0, on_order: 0, short: 10, purchase_units_short: 1,
  needed_by: "2026-11-02", vendor_id: "can-co", vendor_name: "Can Co", lead_time_days: 7, buy_by: "2026-10-26", out_of_reach: false, label: false,
};

describe("Planning view", () => {

  it("maps only fields returned by live material requirements", () => {
    const model = toPlanningViewProps({ requirements: [{
      material_id: "ends", material_name: "Ends", base_uom: "each", purchase_uom: "case",
      required: 2832, projected: 0, on_hand: 2400, on_order: 0, short: 432, purchase_units_short: 1,
      needed_by: "2026-09-12", vendor_id: null, vendor_name: null, lead_time_days: null,
      buy_by: null, out_of_reach: false, label: false,
    }] });
    expect(rows(model)[0]).toMatchObject({ title: "Ends", quantity: "1 case", warning: true });
    expect(rows(model)[0].detail).not.toContain("projected");
    expect(model.horizon).toBeUndefined();
  });

  it("marks the projected part without splitting or hiding the material gap", () => {
    const model = toPlanningViewProps({ requirements: [{
      material_id: "labels", material_name: "Labels", base_uom: "each", purchase_uom: "roll",
      required: 960, projected: 480, on_hand: 120, on_order: 0, short: 840, purchase_units_short: 2,
      needed_by: "2026-10-30", vendor_id: "vendor", vendor_name: "Label supplier", lead_time_days: 7,
      buy_by: "2026-10-23", out_of_reach: false, label: false,
    }] });
    expect(rows(model)).toHaveLength(1);
    expect(rows(model)[0]).toMatchObject({ key: "labels", quantity: "2 roll", warning: false });
    expect(rows(model)[0].detail).toContain("need 960");
    expect(rows(model)[0].detail).toContain("includes 480 projected");
    expect(rows(model)[0].detail).toContain("needed by Oct 30, 2026");
    expect(rows(model)[0].detail).toContain("buy by Oct 23, 2026");
  });

  it("groups gaps by vendor, A to Z, with the rows that have no vendor last (#1516)", () => {
    const model = toPlanningViewProps({ requirements: [
      { ...gap, material_id: "hops", vendor_id: null, vendor_name: null, lead_time_days: null, buy_by: null },
      { ...gap, material_id: "ends" },
      { ...gap, material_id: "labels", vendor_id: "acme", vendor_name: "Acme Labels" },
      { ...gap, material_id: "trays" },
    ] });
    expect(model.groups.map((group) => [group.vendor, group.rows.map((row) => row.key)])).toEqual([
      ["Acme Labels", ["labels"]], ["Can Co", ["ends", "trays"]], [null, ["hops"]],
    ]);
    // The heading names the vendor, so a row does not repeat it.
    expect(model.groups[1].rows[0].detail).not.toContain("Can Co");
    expect(model.groups[1].rows[0].detail).toContain("7 business day lead · buy by Oct 26, 2026");
  });

  it("a vendor's purchase order covers its rows still in reach; a vendorless group drafts nothing (#1516)", () => {
    const model = toPlanningViewProps({ requirements: [
      { ...gap, material_id: "ends" }, { ...gap, material_id: "late", out_of_reach: true },
      { ...gap, material_id: "hops", vendor_id: null, vendor_name: null },
    ] });
    expect(model.groups.map((group) => group.draftIds)).toEqual([["ends"], []]);
  });

  it("links the draft that already holds a vendor's shortage and offers only what no draft holds (#1516)", () => {
    const draft = (qty: number) => ({ poId: "po-1", poNumber: "PO-0012", qty });
    const requirements = [{ ...gap, drafts: [draft(2)] }, { ...gap, material_id: "trays", material_name: "Trays", drafts: [draft(1.5)] }];
    const [group] = toPlanningViewProps({ requirements, roles: ["warehouse"] }).groups;
    expect(group.draftOrders).toEqual([{ key: "po-1", title: "PO-0012", detail: "Draft, not sent · 2 case Ends, 1.5 case Trays", href: "/purchase-orders/po-1" }]);
    expect(group.draftIds).toEqual([]);
    // The draft is not supply: both rows still read short.
    expect(group.rows.map((row) => row.quantity)).toEqual(["1 case", "1 case"]);

    const partly = toPlanningViewProps({ requirements: [requirements[0], { ...gap, material_id: "trays" }], roles: ["warehouse"] });
    expect(partly.groups[0].draftIds).toEqual(["trays"]);
    const html = htmlOf(createElement(PlanningView, { model: partly }));
    expect(html).toContain('href="/purchase-orders/po-1"');
    // Every material on the draft is readable, however many it holds.
    expect(html).toContain("item-description]]:line-clamp-none");
    expect(html).toContain("Create purchase order");
    // A row drafted in time and since late is on the draft, so it is not also "left off".
    const [late, undrafted] = toPlanningViewProps({ requirements: [{ ...requirements[0], out_of_reach: true }, { ...gap, material_id: "trays", out_of_reach: true }] }).groups[0].rows;
    expect(late.detail).toMatch(/^past the buy-by date · needed by Nov 2, 2026 · need/);
    expect(undrafted.detail).toMatch(/^past the buy-by date · left off the purchase order · needed by Nov 2, 2026 · need/);
    // Brewer reads Planning but cannot open Purchase orders.
    expect(toPlanningViewProps({ requirements, roles: ["brewer"] }).groups[0].draftOrders[0].href).toBeUndefined();
  });

  it("drafts no label: a label vendor's group has no draft ids and each row says where labels are ordered", () => {
    const model = toPlanningViewProps({ requirements: [
      { ...gap, material_id: "label-lantern", vendor_id: "print", vendor_name: "Harbor Print", label: true },
      { ...gap, material_id: "label-bird", vendor_id: "print", vendor_name: "Harbor Print", label: true },
    ] });
    expect(model.groups.map((group) => [group.vendor, group.draftIds])).toEqual([["Harbor Print", []]]);
    expect(rows(model).every((row) => row.detail.endsWith("order from the packaging schedule"))).toBe(true);
  });

  it("offers Set vendor only on rows with no vendor, linking Materials for a role that can open it (#1516)", () => {
    const requirements = [{ ...gap }, { ...gap, material_id: "hops", material_name: "Hop bags", vendor_id: null, vendor_name: null }];
    const live = (roles: StaffRole[]) => toPlanningViewProps({ requirements, roles }).groups.flatMap((group) => group.rows.map((row) => row.setVendorHref));
    expect(live(["brewer"])).toEqual([undefined, "/materials?q=Hop%20bags"]);
    expect(live(["sales"])).toEqual([undefined, null]);
    const html = htmlOf(createElement(PlanningView, { model: toPlanningViewProps({ requirements, roles: ["brewer"] }), groupAction: null }));
    expect(html.match(/>Set vendor</g)).toHaveLength(1);
    expect(html).toContain('href="/materials?q=Hop%20bags"');
    expect(html).toMatch(/>Can Co<[\s\S]*Ends[\s\S]*>No vendor<[\s\S]*Hop bags/);
  });

  it("offers Order on a row past its buy-by date, opening New PO filled in (#2519)", () => {
    const late = { ...gap, material_id: "malt", material_name: "Pale malt", out_of_reach: true, purchase_units_short: 12 };
    const orderHrefs = (row: Partial<typeof late> & { drafts?: { poId: string; poNumber: string; qty: number }[] }, roles: StaffRole[]) =>
      rows(toPlanningViewProps({ requirements: [{ ...late, ...row }], roles })).map((r) => r.orderHref);
    const href = "/purchase-orders/new?vendor=can-co&material=malt&qty=12";
    expect(orderHrefs({}, ["warehouse"])).toEqual([href]);
    // In reach: Create purchase order drafts it.
    expect(orderHrefs({ out_of_reach: false }, ["warehouse"])).toEqual([undefined]);
    // Already on a draft, a label, or a role that cannot order.
    expect(orderHrefs({ drafts: [{ poId: "po-1", poNumber: "PO-0012", qty: 12 }] }, ["warehouse"])).toEqual([undefined]);
    expect(orderHrefs({ label: true }, ["warehouse"])).toEqual([undefined]);
    expect(orderHrefs({}, ["brewer"])).toEqual([undefined]);

    const html = htmlOf(createElement(PlanningView, { model: toPlanningViewProps({ requirements: [late], roles: ["warehouse"] }), groupAction: null }));
    expect(html).toContain(`href="${href.replaceAll("&", "&amp;")}"`);
    expect(html).toContain('Order<span class="sr-only"> Pale malt</span>');
    expect(html).toContain("12 case");
  });

  it("the inventory draws one Create purchase order per vendor group that can draft (#1516)", () => {
    const html = htmlOf(createElement(PlanningView, { model: toPlanningViewProps({ requirements: [{ ...gap }, { ...gap, material_id: "hops", vendor_id: null, vendor_name: null }] }) }));
    expect(html.match(/>Create purchase order</g)).toHaveLength(1);
  });

  it("the live route mounts PlanningView, slots DraftButton, and has no E tree", () => {
    const page = readFileSync("app/(app)/planning/page.tsx", "utf8");
    expect(page).toMatch(/from "@\/components\/mgr\/views\/planning"/);
    expect(page).toMatch(/<PlanningView\b/);
    expect(page).toMatch(/<DraftButton\b/);
    expect(page).not.toMatch(/\bE\./);
  });

  it("leads a gap whose needed-by date is before the brewery's today with overdue (#993)", () => {
    const row = {
      material_id: "ends", material_name: "Ends", base_uom: "each", purchase_uom: "case",
      required: 10, projected: 0, on_hand: 0, on_order: 0, short: 10, purchase_units_short: 1,
      vendor_id: "vendor", vendor_name: "Can Co", lead_time_days: 7, buy_by: "2026-09-05", out_of_reach: false, label: false,
    };
    const model = toPlanningViewProps({ today: "2026-10-08", requirements: [
      { ...row, material_id: "late", needed_by: "2026-10-07" },
      { ...row, material_id: "today", needed_by: "2026-10-08" },
      { ...row, material_id: "undated", needed_by: null },
    ] });
    expect(rows(model).map((r) => [r.key, r.detail.startsWith("overdue · "), r.warning])).toEqual([
      ["late", true, true], ["today", false, false], ["undated", false, false],
    ]);
  });

  it("the live back link returns to the nav group that holds Planning; the inventory fixture leaves it inert (#1142)", () => {
    const parent = activeTab(STAFF_NAV, "/planning")!.href;
    expect(readFileSync("app/(app)/planning/page.tsx", "utf8")).toContain(`backHref: "${parent}"`);
    const html = htmlOf(createElement(PlanningView, { model: toPlanningViewProps({ requirements: [], backHref: parent, roles: ["brewer"] }) }));
    expect(html).toMatch(new RegExp(`<a[^>]*href="${parent}"[^>]*>.*?More</a>`));
    expect(toPlanningViewProps(planningDemo).backHref).toBeUndefined();
  });

  it("an empty shortage list says it is shortage-only and links, inside the empty block, to where demand is set up (#1142)", () => {
    const { empty } = toPlanningViewProps({ requirements: [], roles: ["brewer"] });
    expect(empty?.title).toBe("No material shortages");
    expect(empty?.links).toEqual([
      expect.objectContaining({ title: "Batches", href: "/batches" }),
      expect.objectContaining({ title: "Packaging", href: "/packaging" }),
      expect.objectContaining({ title: "Materials", href: "/materials" }),
    ]);
    const html = htmlOf(createElement(PlanningView, { model: toPlanningViewProps({ requirements: [], roles: ["brewer"] }) }));
    expect(html).toContain("No material shortages");
    expect(html).toMatch(/data-slot="empty-content"[\s\S]*href="\/batches"[\s\S]*href="\/packaging"[\s\S]*href="\/materials"/);
    expect(toPlanningViewProps(planningDemo).empty).toBeUndefined();
  });

  it("rows that are not short still leave the empty state (#1142)", () => {
    const covered = {
      material_id: "malt", material_name: "Malt", base_uom: "lb", purchase_uom: "bag",
      required: 100, projected: 0, on_hand: 100, on_order: 0, short: 0, purchase_units_short: 0,
      needed_by: null, vendor_id: "vendor", vendor_name: "Malt Co", lead_time_days: 7, buy_by: null, out_of_reach: false, label: false,
    };
    const model = toPlanningViewProps({ requirements: [covered] });
    expect(model.groups).toEqual([]);
    expect(model.empty?.title).toBe("No material shortages");
  });

  it("the empty state links only pages the viewer's roles can open (#1142)", () => {
    const hrefs = (roles: StaffRole[]) => toPlanningViewProps({ requirements: [], roles }).empty?.links.map((link) => link.href);
    expect(hrefs(["brewer"])).toEqual(["/batches", "/packaging", "/materials"]);
    expect(hrefs(["warehouse"])).toEqual(["/packaging", "/materials"]);
    expect(readFileSync("app/(app)/planning/page.tsx", "utf8")).toContain("roles: brewery.roles");
  });

  it("the inventory draws every empty-state link row, inert (#1142)", () => {
    expect(toPlanningViewProps({ requirements: [] }).empty?.links).toEqual([
      { title: "Batches", detail: expect.any(String) },
      { title: "Packaging", detail: expect.any(String) },
      { title: "Materials", detail: expect.any(String) },
    ]);
  });

  it("names the base unit after every figure, and a short that rounds away still reads as short", () => {
    const hops = { ...gap, material_id: "hops", base_uom: "lb", required: 1.04, on_hand: 1, on_order: 0, short: 0.04, purchase_uom: "each" };
    expect(rows(toPlanningViewProps({ requirements: [hops] }))[0].detail)
      .toContain("need 1 lb · on hand 1 lb · on order 0 lb · short <0.1 lb");
    const noUnit = { ...gap, base_uom: null, required: 44, on_hand: 22, short: 22 };
    expect(rows(toPlanningViewProps({ requirements: [noUnit] }))[0].detail).toContain("need 44 · on hand 22 · on order 0 · short 22");
  });

  it("a row with no vendor reads no lead time set, and its Set vendor link covers the row", () => {
    const requirements = [{ ...gap, material_id: "hops", material_name: "Hop bags", vendor_id: null, vendor_name: null, lead_time_days: null }];
    const model = toPlanningViewProps({ requirements, roles: ["brewer"] });
    const late = toPlanningViewProps({ requirements: [{ ...gap, out_of_reach: true, lead_time_days: null }] });
    expect(rows(late)[0].detail).toContain("no lead time set");
    expect(rows(late)[0].detail).not.toContain("typed");
    expect(rows(late)[0].detail).not.toContain("left out of the draft");
    const html = htmlOf(createElement(PlanningView, { model, groupAction: null }));
    expect(html).toMatch(/<a[^>]*class="[^"]*after:absolute[^"]*"[^>]*href="\/materials\?q=Hop%20bags"|<a[^>]*href="\/materials\?q=Hop%20bags"[^>]*class="[^"]*after:absolute/);
  });

  it("the inventory draws an overdue gap through the adapter, so the marker has a frame (#1037)", () => {
    const overdue = rows(toPlanningViewProps(planningDemo)).filter((r) => r.detail.startsWith("overdue · "));
    expect(overdue).toHaveLength(1);
    expect(overdue[0].warning).toBe(true);
  });
});


describe("Planning release rows (portal releases)", () => {
  const batch = (batchId: string, batchNo: number): ReleaseBatchRow => ({ batch_id: batchId, batch_no: batchNo, sku_id: `${batchId}-keg`, planned_bbl: 10, wholesale_bbl: null, needed_by: "2026-12-04", skus: { name: "Stout · ⅙ bbl keg", brands: { name: "Stout" } } });
  const released: ReleaseRow = { id: "r1", batch_id: "b1", batch_no: 12, sku_id: "b1-keg", sku_name: "Stout · ⅙ bbl keg", qty: 40, ships_from: "2026-12-04", orders_close_on: null, withdrawn_at: null, ready_on: "2026-12-04", open: true, cancelled: false, confirmed: 0, preordered: 0, remaining: 40 };
  const snapshot = { requirements: [], batches: [batch("b1", 12), batch("b2", 13)], releases: [released] };

  it("shows Ordering closed without a release action when every package has an expired release", () => {
    const twoPackages = [batch("b1", 12), { ...batch("b1", 12), sku_id: "b1-case" }];
    const closed = { ...released, open: false, orders_close_on: "2026-11-27" };
    const model = toPlanningViewProps({ requirements: [], batches: twoPackages, releases: [closed, { ...closed, id: "r2", sku_id: "b1-case" }], today: "2026-11-28" });
    expect(model.releaseBatches![0].form.lines).toEqual([]);
    const html = htmlOf(createElement(PlanningView, { model }));
    expect(html).toContain("Ordering closed");
    expect(html).not.toContain("Release for ordering");
    const reopened = toPlanningViewProps({ requirements: [], batches: twoPackages, releases: [released, { ...closed, id: "r2", sku_id: "b1-case" }] });
    expect(htmlOf(createElement(PlanningView, { model: reopened }))).toContain("Released");
  });

  it("lists each planned batch once and marks one with an open release Released", () => {
    const model = toPlanningViewProps(snapshot);
    expect(model.releaseBatches?.map((b) => [b.title, b.released])).toEqual([["B-0012 · Stout", true], ["B-0013 · Stout", false]]);
  });

  it("marks a batch whose ready date is before the brewery's today overdue", () => {
    const model = toPlanningViewProps({ ...snapshot, batches: [batch("b1", 12), { ...batch("b2", 13), needed_by: "2026-12-11" }], today: "2026-12-10" });
    expect(model.releaseBatches?.map((b) => [b.key, b.detail.startsWith("overdue · "), b.warning])).toEqual([["b1", true, true], ["b2", false, false]]);
    const html = htmlOf(createElement(PlanningView, { model }));
    expect(html).toContain("overdue · ready Dec 4, 2026");
  });

  it("links each batch's title to its page for a role that can open Batches; the inventory leaves it plain", () => {
    const href = (roles?: StaffRole[]) => toPlanningViewProps({ ...snapshot, roles }).releaseBatches?.map((b) => b.href);
    expect(href(["brewer"])).toEqual(["/batches/b1", "/batches/b2"]);
    expect(href(["warehouse"])).toEqual([undefined, undefined]);
    expect(href()).toEqual([undefined, undefined]);
    const html = htmlOf(createElement(PlanningView, { model: toPlanningViewProps({ ...snapshot, roles: ["brewer"] }) }));
    expect(html).toMatch(/<a[^>]*href="\/batches\/b2"[^>]*>B-0013 · Stout<\/a>/);
  });

  it("keeps Release for ordering on a batch until every package it projects is released", () => {
    const twoPackages = [batch("b1", 12), { ...batch("b1", 12), sku_id: "b1-case", skus: { name: "Stout · case", brands: { name: "Stout" } } }];
    const [row] = toPlanningViewProps({ requirements: [], batches: twoPackages, releases: [released] }).releaseBatches!;
    expect(row).toMatchObject({ released: false, canRelease: true });
    expect(row.form.lines.map((l) => l.skuId)).toEqual(["b1-case"]);
  });

  it("offers Release for ordering to admin and sales only; the inventory draws it inert", () => {
    const can = (roles?: StaffRole[]) => toPlanningViewProps({ ...snapshot, roles }).releaseBatches?.[1].canRelease;
    expect(can(["admin"])).toBe(true);
    expect(can(["sales"])).toBe(true);
    expect(can(["warehouse", "brewer"])).toBe(false);
    expect(can()).toBe(true);
    const html = htmlOf(createElement(PlanningView, { model: toPlanningViewProps(snapshot) }));
    expect(html).toMatch(/Released/);
    expect(html).toMatch(/Release for ordering/);
    expect(htmlOf(createElement(PlanningView, { model: toPlanningViewProps({ ...snapshot, roles: ["brewer"] }) }))).not.toMatch(/Release for ordering/);
  });
});
