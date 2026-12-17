import { describe, expect, it } from "vitest";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import { supplyWorkflow } from "@/lib/mgr/supply-workflow";
import { cappedDb, type PageFailure, type Row } from "./capped-db";
import "@/lib/commands/purchasing";
import "@/lib/commands/taproom";

const breweryId = "10000000-0000-4000-8000-000000000000";
const customerId = "20000000-0000-4000-8000-000000000000";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const tenant = (rows: Row[]) => rows.map(row => ({ brewery_id: breweryId, ...row }));

function context(tables: Record<string, Row[]>, failure?: PageFailure): Ctx {
  return { db: cappedDb(tables, { failure }), userId: "staff", breweryId, roles: ["warehouse"] };
}

function purchasingRows(): Record<string, Row[]> {
  const indexes = Array.from({ length: 1001 }, (_, n) => n);
  return {
    vendors: tenant(indexes.map(n => ({ id: id(n), name: "Same supplier name", active: true }))),
    materials: tenant(indexes.map(n => ({ id: id(n), name: "Same material name", active: true, category: "packaging", default_vendor_id: id(n), brands: [] }))),
    material_contracts: tenant(indexes.map(n => ({ id: id(n), vendor_id: id(n), material_id: id(n), created_at: "2026-12-01", materials: { name: "Material" } }))),
    contract_balances: tenant(indexes.map(n => ({ contract_id: id(n), vendor_id: id(n), qty_committed: 20, qty_received: 5, qty_on_order: 5, qty_available: 10 }))),
    vendor_lead_times: tenant(indexes.map(n => ({ vendor_id: id(n), sent_via: "external", n: 1, avg_lead_days: 2, avg_first_lead_days: 2, avg_late_days: null }))),
    material_requirements: tenant(indexes.map(n => ({ material_id: id(n), material_name: "Same material", needed_by: "2026-12-20", required: 2, projected: 0, on_hand: n === 1000 ? 0 : 2, on_order: 0, short: n === 1000 ? 2 : 0, purchase_units_short: n === 1000 ? 2 : 0, vendor_id: id(n), out_of_reach: false }))),
    purchase_orders: tenant(indexes.map(n => ({ id: id(n), vendor_id: id(n), status: n === 1000 ? "partially_received" : "draft", created_at: "2026-12-01", vendors: { name: "Supplier" } }))),
    po_open_balances: tenant(indexes.map(n => ({ po_line_id: id(n), po_id: id(n), qty_open: 2 }))),
  };
}

describe("complete purchasing decisions", () => {
  it("keeps every supplier and contract balance past the response cap without inventing exhaustion", async () => {
    const ctx = context(purchasingRows());
    const vendors = await runCommand("list_vendors", {}, ctx) as { id: string }[];
    expect(vendors.map(row => row.id)).toEqual(Array.from({ length: 1001 }, (_, n) => id(n)));
    const contracts = await runCommand("list_vendors_and_contracts", {}, ctx) as { id: string; observed: { avg_late_days: number | null }[]; contracts: { qty_available: number }[] }[];
    expect(contracts.map(row => row.id)).toEqual(vendors.map(row => row.id));
    expect(contracts.at(-1)).toMatchObject({ contracts: [{ qty_available: 10 }], observed: [{ avg_late_days: null }] });
    expect(supplyWorkflow("list_vendors_and_contracts", contracts)?.state).toBe("supplier_contracts");
    // One supplier's read also carries lead-time evidence; its other facts equal the full list's row.
    expect(await runCommand("list_vendors_and_contracts", { vendorId: id(1000) }, ctx)).toEqual([{ ...contracts.at(-1), lead_time_evidence: expect.any(Array) }]);
  });

  it("does not fabricate zero commitment if a contract disappears between its fact reads", async () => {
    const tables = purchasingRows();
    tables.contract_balances.pop();
    await expect(runCommand("list_vendors_and_contracts", {}, context(tables))).rejects.toMatchObject({ status: 409, code: "conflict" });
  });

  it("finds a late-page material shortage and applies material and shortage filters before paging", async () => {
    const tables = purchasingRows();
    tables.materials.unshift({ brewery_id: "another-brewery", id: "foreign", name: "Same material name", active: true, category: "packaging" });
    tables.materials.push({ brewery_id: breweryId, id: id(1001), name: "Inactive", active: false, category: "packaging" });
    const ctx = context(tables);
    const materials = await runCommand("list_materials", { category: "packaging", q: "same" }, ctx) as { id: string }[];
    expect(materials.map(row => row.id)).toEqual(Array.from({ length: 1001 }, (_, n) => id(n)));
    expect(await runCommand("list_materials", { defaultVendorId: id(1000) }, ctx)).toEqual([materials.at(-1)]);
    const requirements = await runCommand("get_material_requirements", {}, ctx) as { material_id: string }[];
    expect(requirements.map(row => row.material_id)).toEqual(materials.map(row => row.id));
    expect(supplyWorkflow("get_material_requirements", requirements)).toMatchObject({ state: "material_shortages", actions: [{ command: "draft_purchase_order_from_requirements" }] });
    expect(await runCommand("get_material_requirements", { shortOnly: true }, ctx)).toEqual([requirements.at(-1)]);
  });

  it("keeps late purchase orders and their true open-line count", async () => {
    const ctx = context(purchasingRows());
    const orders = await runCommand("list_purchase_orders", {}, ctx) as { id: string; lines_open: number }[];
    expect(new Set(orders.map(row => row.id))).toEqual(new Set(Array.from({ length: 1001 }, (_, n) => id(n))));
    expect(orders.find(row => row.id === id(1000))).toMatchObject({ status: "partially_received", lines_open: 1 });
    expect(supplyWorkflow("list_purchase_orders", orders)?.attention).toEqual(["outstanding_materials"]);
    expect(await runCommand("list_purchase_orders", { vendorId: id(1000) }, ctx)).toEqual([orders.find(row => row.id === id(1000))]);
  });

  it.each([
    ["list_vendors", "vendors"], ["list_materials", "materials"],
    ["list_vendors_and_contracts", "material_contracts"], ["list_vendors_and_contracts", "contract_balances"],
    ["list_vendors_and_contracts", "vendor_lead_times"], ["get_material_requirements", "material_requirements"],
    ["list_purchase_orders", "purchase_orders"], ["list_purchase_orders", "po_open_balances"],
  ])("fails %s instead of deriving decisions from a failed later %s page", async (command, table) => {
    await expect(runCommand(command, {}, context(purchasingRows(), { table, start: 500 }))).rejects.toThrow();
  });

  it("refuses a changed result total instead of marking a partial requirements list covered", async () => {
    await expect(runCommand("get_material_requirements", {}, context(purchasingRows(), { table: "material_requirements", start: 500, changed: true })))
      .rejects.toMatchObject({ status: 409, code: "conflict" });
  });
});

function receiptRows(): Record<string, Row[]> {
  const indexes = Array.from({ length: 1001 }, (_, n) => n);
  const poId = id(9000), latest = id(11000);
  return {
    purchase_orders: tenant([{ id: poId, status: "received", vendors: null }]),
    // seq is the line tables' entry order. It repeats the padded id here because the stub compares strings.
    purchase_order_lines: tenant(indexes.map(n => ({ id: id(n), seq: id(n), po_id: poId, material_id: id(n), qty_ordered: 2, materials: { name: "Current material", lot_tracked: false, brands: n === 0 ? [{ name: "Bird #3", alias: null }] : [] } }))),
    po_open_balances: tenant(indexes.map(n => ({ po_line_id: id(n), po_id: poId, qty_received: 2, qty_open: 0 }))),
    receipts: tenant(indexes.map(n => ({ id: id(10000 + n), po_id: poId, received_on: "2026-12-01", corrects_receipt_id: n === 1000 ? id(10000) : null, qbo_bill_request_id: n === 0 ? "frozen-bill" : null, qbo_bill_id: n === 0 ? "bill" : null, qbo_bill_status: n === 0 ? "pushed" : null, qbo_bill_error: null,
      // The old embedded read gets a separately capped child array from PostgREST.
      receipt_lines: n === 1000 ? indexes.slice(0, 1000).map(line => ({ po_line_id: id(line), qty_counted: 2, material_name: `Frozen material ${line}` }))
        : [{ po_line_id: id(n), qty_counted: 1 }],
    }))),
    receipt_lines: tenant([
      ...indexes.slice(0, -1).map(n => ({ id: id(20000 + n), seq: id(20000 + n), receipt_id: id(10000 + n), po_line_id: id(n), qty_counted: 1, variance: 0 })),
      ...indexes.map(n => ({ id: id(30000 + n), seq: id(30000 + n), receipt_id: latest, po_line_id: id(n), qty_counted: 2, variance: 0, purchase_uom_factor: 1, material_name: `Frozen material ${n}`, purchase_uom: "each", base_uom: "each", lot_best_by: null })),
    ]),
  };
}

describe("complete receipt correction facts", () => {
  it("keeps every revision and frozen receipt line instead of correcting a truncated count", async () => {
    const result = await runCommand("get_purchase_order", { poId: id(9000), correctionReceiptId: id(11000) }, context(receiptRows())) as {
      lines: { id: string; qty_received: number; qty_open: number; material: { label_for: unknown } }[];
      receipts: { id: string; corrected_by_receipt_id: string | null; qbo_bill_receipt_id: string | null; qbo_bill_id: string | null; receipt_lines: { material_name: string }[] }[];
      correction_lines: { id: string; qty_counted: number; material: { name: string; label_for: unknown } }[];
    };
    expect(result.lines.map(row => [row.id, row.qty_received, row.qty_open])).toEqual(Array.from({ length: 1001 }, (_, n) => [id(n), 2, 0]));
    expect(result.receipts.find(row => row.id === id(10000))?.corrected_by_receipt_id).toBe(id(11000));
    expect(result.receipts.find(row => row.id === id(11000))).toMatchObject({ qbo_bill_receipt_id: id(10000), qbo_bill_id: "bill" });
    expect(result.correction_lines.map(row => [row.id, row.qty_counted, row.material.name])).toEqual(Array.from({ length: 1001 }, (_, n) => [id(n), 2, `Frozen material ${n}`]));
    expect(supplyWorkflow("get_purchase_order", result)?.state).toBe("receipt_correctable");
    // A label line's brand reaches both the live line and its correction, so Correct receipt shows the per-1,000 hint.
    const labelFor = (rows: { id: string; material: { label_for: unknown } }[]) => rows.filter(row => row.material.label_for).map(row => [row.id, row.material.label_for]);
    expect(labelFor(result.lines)).toEqual([[id(0), { name: "Bird #3", alias: null }]]);
    expect(labelFor(result.correction_lines)).toEqual([[id(0), { name: "Bird #3", alias: null }]]);
  });

  it("reads past a receipt's embedded-array cap even when there is only one receipt", async () => {
    const tables = receiptRows();
    const latest = tables.receipts.at(-1)!;
    tables.receipts = [{ ...latest, corrects_receipt_id: null }];
    const result = await runCommand("get_purchase_order", { poId: id(9000), correctionReceiptId: id(11000) }, context(tables)) as { correction_lines: { id: string }[] };
    expect(result.correction_lines.map(line => line.id)).toEqual(Array.from({ length: 1001 }, (_, n) => id(n)));
  });

  it("does not invent received and open amounts when the balance snapshot lacks a PO line", async () => {
    const tables = receiptRows();
    tables.po_open_balances.pop();
    await expect(runCommand("get_purchase_order", { poId: id(9000) }, context(tables))).rejects.toMatchObject({ status: 409, code: "conflict" });
  });

  it.each(["purchase_order_lines", "po_open_balances", "receipts", "receipt_lines"])("does not offer correction after a later %s page failed", async table => {
    await expect(runCommand("get_purchase_order", { poId: id(9000), correctionReceiptId: id(11000) }, context(receiptRows(), { table, start: 500 }))).rejects.toThrow();
  });
});

describe("complete customer keg facts", () => {
  function kegRows(): Record<string, Row[]> {
    const indexes = Array.from({ length: 1001 }, (_, n) => n);
    return {
      keg_pools: tenant(indexes.map(n => ({ id: id(n), name: "Same pool name", active: n !== 1000 }))),
      keg_customer_balances: tenant(indexes.map(n => ({ customer_id: customerId, pool_id: id(n), keg_size: "half_bbl", qty: n === 1000 ? 3 : 2 }))),
      keg_deposit_balances: tenant(indexes.map(n => ({ customer_id: customerId, keg_pool_id: id(n), keg_size: "half_bbl", kegs_on_deposit: n === 1000 ? 3 : 2, deposit_cents: 100 }))),
    };
  }

  it("retains a customer's late-page shells, deposits and retired pool status", async () => {
    const tables = kegRows();
    tables.keg_customer_balances.unshift({ brewery_id: "foreign", customer_id: customerId, pool_id: "foreign", qty: 99 });
    const result = await runCommand("get_customer_keg_balance", { customerId }, context(tables)) as { rows: { pool_id: string; pool_active: boolean; kegs_out: number }[]; kegs_out: number; deposit_cents: number };
    expect(result.kegs_out).toBe(2003);
    expect(result.deposit_cents).toBe(100100);
    expect(result.rows.map(row => row.pool_id)).toEqual(Array.from({ length: 1001 }, (_, n) => id(n)));
    expect(result.rows.at(-1)).toMatchObject({ pool_active: false, kegs_out: 3 });
    expect(supplyWorkflow("get_customer_keg_balance", { rows: [result.rows.at(-1)] })).toMatchObject({ actions: [{ blockedBy: "active_pool_required" }] });
  });

  it.each(["keg_customer_balances", "keg_deposit_balances"])("refuses incomplete %s totals", async table => {
    await expect(runCommand("get_customer_keg_balance", { customerId }, context(kegRows(), { table, start: 500 }))).rejects.toThrow();
  });
});
