import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { toLotTraceViewProps } from "@/lib/mgr/lot-trace-view";
import { toMaterialLotTraceViewProps } from "@/lib/mgr/material-lot-trace-view";
import { toMaterialsOnHandViewProps } from "@/lib/mgr/materials-on-hand-view";
import { LotTraceView } from "@/components/mgr/views/lot-trace";
import { MaterialLotTraceView } from "@/components/mgr/views/material-lot-trace";
import { MaterialsOnHandView } from "@/components/mgr/views/materials-on-hand";
import { lotTraceHazy, materialLotTraceCitra } from "./fixtures/compliance";
import { RunClosedView } from "@/components/mgr/views/run-closed";
import { InventoryDetailView } from "@/components/mgr/views/inventory-detail";
import { INVENTORY_DETAIL } from "./fixtures/inventory-detail";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import type { MaterialLotTraceSnapshot } from "@/lib/mgr/material-lot-trace-view";
import "@/lib/commands/all";

const timeZone = "America/New_York";
const recipient = materialLotTraceCitra.recipients[0];
const sale = { ...lotTraceHazy.movements[0], id: "sale", type: "sale_removal", qty: -6, ref: recipient.id, occurred_on: "2026-12-25" };
const movements = [sale,
  { ...sale, id: "other-bin", qty: -2 },
  { ...sale, id: "second-day", qty: -3, occurred_on: "2026-12-26" },
  { ...sale, id: "second-sku", qty: -1, sku: "Sixtel" },
  { ...sale, id: "returned", type: "return_in", qty: 2, ref: "credit", source_movement_id: "sale", occurred_on: "2026-12-28" },
  { ...sale, id: "unrelated-return", type: "return_in", qty: 99, source_movement_id: "another-sale" },
];

describe("lot recall details", () => {
  it.each(["admin", "sales", "warehouse", "brewer"] as const)("keeps lot codes unbroken and exposes run/history trace links only to %s's permissions", role => {
    const lot = { id: "finished", code: "TRACE-DEC-25", packaged_on: "2026-12-25", best_by: null };
    const run = renderToStaticMarkup(createElement(RunClosedView, { roles: [role], model: {
      title: "RUN-0001", state: "Closed", source: "FV-1", plannedOn: lot.packaged_on, closedAt: "2026-12-25T12:00:00Z", timeZone, lot,
    } }));
    const stock = renderToStaticMarkup(createElement(InventoryDetailView, { roles: [role], model: {
      ...INVENTORY_DETAIL, movements: [{ ...INVENTORY_DETAIL.movements[0], lot_id: lot.id, lots: { code: lot.code } }],
    } }));
    for (const html of [run, stock]) {
      expect(html).toContain("whitespace-nowrap");
      expect(html).toContain(lot.code);
      if (role === "admin" || role === "sales") expect(html).toContain('href="/compliance/lots/finished"');
      else expect(html).not.toContain('href="/compliance/lots/');
    }
  });

  it("includes shipment rows after the first page and finished lots after the first ID chunk", async () => {
    const lots = Array.from({ length: 101 }, (_, index) => ({ id: `lot-${index}`, code: `LOT-${index}`, packaged_on: "2026-12-25", brands: { name: "Recall pale" } }));
    const shipped = Array.from({ length: 501 }, (_, index) => ({
      ...sale, id: `sale-${index}`, qty: -1, lot_id: "lot-0", skus: { name: sale.sku }, lots: { code: "LOT-0" },
    }));
    shipped.push({ ...shipped[0], id: "last-lot", lot_id: "lot-100", lots: { code: "LOT-100" } });
    const db = {
      rpc: () => Promise.resolve({ data: { ...materialLotTraceCitra, lots, order_ids: [] }, error: null }),
      from: (table: string) => {
        let selected: string[] = [];
        let start = 0, end = 499;
        const chain: object = new Proxy({}, { get: (_, method) => {
          if (method === "then") {
            const all = (table === "lots" ? lots : shipped).filter(row => selected.includes("lot_id" in row ? row.lot_id : row.id));
            const result = Promise.resolve({ data: all.slice(start, end + 1), error: null, count: all.length });
            return result.then.bind(result);
          }
          return (...args: unknown[]) => {
            if (method === "in" && (args[0] === "id" || args[0] === "lot_id")) selected = args[1] as string[];
            if (method === "range") [start, end] = args as number[];
            return chain;
          };
        } });
        return chain;
      },
    };
    const ctx = { db, userId: crypto.randomUUID(), breweryId: crypto.randomUUID(), roles: ["admin"] } as unknown as Ctx;
    const result = await runCommand("trace_material_lot", { materialLotId: crypto.randomUUID() }, ctx) as MaterialLotTraceSnapshot;
    expect(result.lots).toHaveLength(101);
    expect(result.lots[100].brand).toBe("Recall pale");
    const model = toMaterialLotTraceViewProps({ ...result, recipients: [recipient] }, timeZone);
    expect(model.recipients[0].received).toEqual([
      "501 × 16 oz case · Dec 25, 2026 · LOT-0",
      "1 × 16 oz case · Dec 25, 2026 · LOT-100",
    ]);
  });
  it("totals a recipient's shipped units by SKU and ship day, subtracting only linked returns", () => {
    const model = toLotTraceViewProps({ ...lotTraceHazy, movements, recipients: [recipient] }, timeZone);
    expect(model.recipients?.[0].received).toEqual([
      "6 × 16 oz case · Dec 25, 2026 · 2 returned",
      "3 × 16 oz case · Dec 26, 2026",
      "1 × Sixtel · Dec 25, 2026",
    ]);
    const html = renderToStaticMarkup(createElement(LotTraceView, { model }));
    expect(html).toContain("Received");
    expect(html).not.toContain("No carrier or tracking");
    expect(html).toContain("INV-0101");
  });

  it("keeps fractional units exact and fully returned shipments visible", () => {
    const model = toLotTraceViewProps({ ...lotTraceHazy, recipients: [recipient], movements: [
      { ...sale, qty: -0.3 }, { ...sale, id: "r1", type: "return_in", qty: 0.1, source_movement_id: "sale" },
      { ...sale, id: "r2", type: "return_in", qty: 0.2, source_movement_id: "sale" },
    ] }, timeZone);
    expect(model.recipients?.[0].received).toEqual(["0 × 16 oz case · Dec 25, 2026 · 0.3 returned"]);
  });

  it("names each affected finished lot and its beer, and gates consumption destinations by role", () => {
    const snapshot = { ...materialLotTraceCitra, lots: materialLotTraceCitra.lots.map(lot => ({ ...lot, brand: "Hazy IPA" })), movements: movements.map(m => ({ ...m, lot_code: "L-240831-HZ" })) };
    const admin = toMaterialLotTraceViewProps(snapshot, timeZone, "/compliance", ["admin"]);
    expect(admin.lots[0].detail).toBe("Hazy IPA · packaged Aug 31, 2026");
    expect(admin.uses[0].href).toBe("/batches/batch40");
    expect(admin.recipients[0].received[0]).toBe("6 × 16 oz case · Dec 25, 2026 · L-240831-HZ · 2 returned");
    expect(renderToStaticMarkup(createElement(MaterialLotTraceView, { model: admin }))).toContain('href="/batches/batch40"');
    const sales = toMaterialLotTraceViewProps(snapshot, timeZone, "/compliance", ["sales"]);
    expect(sales.uses[0].href).toBeUndefined();
    const run = toMaterialLotTraceViewProps({ ...snapshot, runs: [{ id: "run", run_no: 4, closed_at: null }], used: [{ ...snapshot.used[0], batch_id: null, run_id: "run" }] }, timeZone, "/compliance", ["admin"]);
    expect(run.uses[0].href).toBe("/packaging/run");
    const unlinked = toMaterialLotTraceViewProps({ ...snapshot, used: [{ ...snapshot.used[0], batch_id: null, run_id: null }] }, timeZone, "/compliance", ["admin"]);
    expect(unlinked.uses[0]).toMatchObject({ title: "Unlinked consumption", href: undefined });
  });

  it("discloses actual material lots with balance, received day and only authorized trace links", () => {
    const rows = [{ key: "hop", name: "Citra", category: "hop", unit: "lb", onHand: 7, lotTracked: true, active: true }];
    const lots = [{ material_id: "hop", lot_id: "lot", lot_code: "SUPPLIER-25", qty: 7, received_on: "2026-12-25" }];
    const admin = toMaterialsOnHandViewProps({ rows, lots, roles: ["admin"], backHref: "/beer" });
    expect(admin.rows[0].lots).toBe("1 lot");
    const html = renderToStaticMarkup(createElement(MaterialsOnHandView, { model: admin }));
    expect(html).toContain("<details");
    expect(html).not.toContain("<details open");
    expect(html).toContain("SUPPLIER-25");
    expect(html).toContain("7 lb");
    expect(html).toContain("received Dec 25, 2026");
    expect(html).toContain('href="/compliance/material-lots/lot"');
    for (const role of ["warehouse", "brewer"] as const) {
      const model = toMaterialsOnHandViewProps({ rows, lots, roles: [role], backHref: "/beer" });
      expect(model.rows[0].lotDetails?.[0].href).toBeUndefined();
    }
    expect(toMaterialsOnHandViewProps({ rows, lots: [] }).rows[0].lots).toBe("Yes");
    const legacy = toMaterialsOnHandViewProps({ rows: [{ ...rows[0], lotTracked: false }], lots });
    expect(legacy.rows[0].lots).toBe("1 lot");
    expect(renderToStaticMarkup(createElement(MaterialsOnHandView, { model: legacy }))).toContain(">1 lot</summary>");
  });
});
