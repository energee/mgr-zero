// tests/purchasing.test.ts — Program 6: vendors, materials, contracts, POs
// (draft → mark sent → receive), planning drafts, and material cycle counts.
// Lead time lives on the vendor (spec 2026-09-07 §3); a PO status is derived
// from counted receipts and an empty PO never looks received (§2).
import { beforeAll, describe, expect, it } from "vitest";
import { admin, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMovement, sql } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import { poNo } from "@/lib/mgr/doc-no";
import { brewPlanActuals, type BrewMaterialSource, type BrewPlan } from "@/lib/mgr/brew-day-view";
import { brewIngredients } from "@/lib/mgr/brew-prep-view";
import { expectedFromLeadTime } from "@/lib/mgr/new-po-view";
import { BUSINESS_DAY_CASES } from "./business-day-cases";
import "@/lib/commands/all";

let b: { id: string };
let ctx: Awaited<ReturnType<typeof makeStaffCtx>>;
beforeAll(async () => {
  b = await makeBrewery();
  ctx = await makeStaffCtx(b.id, "warehouse");
});

describe("schema: lead time and PO status derivation", () => {
  it("lead_time_days lives on vendors; materials has no such column", () => {
    const col = (t: string) => sql(`select column_name from information_schema.columns
      where table_schema='public' and table_name='${t}' and column_name='lead_time_days'`);
    expect(col("vendors")).toEqual(["lead_time_days"]);
    expect(col("materials")).toEqual([]);
  });

  it("a PO with no lines derives no status (the trigger leaves it alone)", () => {
    // bool_and over zero rows is NULL; before the guard that read as partially_received.
    expect(sql(`select private.po_receipt_status('00000000-0000-4000-8000-000000000000'::uuid) is null`)).toEqual(["t"]);
  });
});

describe("vendors, materials, contracts", () => {
  it("creates and edits a vendor, a material with a default vendor, and a contract; the list joins them", async () => {
    const vendor = (await runCommand("upsert_vendor", { name: "Fictional Hops Supply", email: "orders@hops.example", leadTimeDays: 14 }, ctx)) as { id: string; lead_time_days: number };
    expect(vendor.lead_time_days).toBe(14);
    const renamed = (await runCommand("upsert_vendor", { id: vendor.id, name: "Fictional Hops Cooperative", leadTimeDays: 10, paymentTerms: "net15" }, ctx)) as { name: string; payment_terms: string };
    expect(renamed).toMatchObject({ name: "Fictional Hops Cooperative", payment_terms: "net15" });

    const citra = (await runCommand("upsert_material", {
      name: "Citra", category: "hop", baseUom: "lb", purchaseUom: "each", purchaseUomFactor: 44, packName: "box", lotTracked: true, defaultVendorId: vendor.id,
    }, ctx)) as { id: string; default_vendor_id: string; purchase_uom_factor: number };
    expect(citra.default_vendor_id).toBe(vendor.id);

    const contract = (await runCommand("upsert_material_contract", {
      vendorId: vendor.id, materialId: citra.id, qtyCommitted: 400, unitCostCents: 1250, contractNo: "Citra 2026",
    }, ctx)) as { id: string };

    const vendors = (await runCommand("list_vendors_and_contracts", {}, ctx)) as {
      id: string; name: string; lead_time_days: number;
      contracts: { id: string; material_id: string; qty_committed: number; qty_received: number; qty_on_order: number; qty_available: number }[];
    }[];
    expect(vendors.map((v) => v.name)).toEqual(["Fictional Hops Cooperative"]);
    expect(vendors[0].contracts).toEqual([{
      id: contract.id, vendor_id: vendor.id, material_id: citra.id, material_name: "Citra", purchase_uom: "each", pack_name: "box", contract_no: "Citra 2026", unit_cost_cents: 1250,
      starts_on: null, ends_on: null, qty_committed: 400, qty_received: 0, qty_on_order: 0, qty_available: 400,
    }]);

    const materials = (await runCommand("list_materials", {}, ctx)) as { id: string; default_vendor_id: string; purchase_uom_factor: number; lot_tracked: boolean }[];
    expect(materials.find((m) => m.id === citra.id)).toMatchObject({ default_vendor_id: vendor.id, purchase_uom_factor: 44, lot_tracked: true });

    // Pickers read the thin list, not the contract report.
    expect(await runCommand("list_vendors", {}, ctx)).toEqual([{ id: vendor.id, name: "Fictional Hops Cooperative", active: true, lead_time_days: 10, qbo_vendor_id: null, qbo_realm_id: null }]);
  });

  it("keeps the saved contract material and purchase unit when the material leaves the active picker", async () => {
    const brewery = await makeBrewery();
    const own = await makeStaffCtx(brewery.id, "warehouse");
    const vendor = await runCommand("upsert_vendor", { name: "Hop Supply" }, own) as { id: string };
    const hop = { name: "Citra", category: "hop", baseUom: "g", purchaseUom: "lb", purchaseUomFactor: 453.5924 };
    const material = await runCommand("upsert_material", hop, own) as { id: string };
    await runCommand("upsert_material_contract", { vendorId: vendor.id, materialId: material.id, qtyCommitted: 25 }, own);
    await runCommand("upsert_material", { ...hop, id: material.id, active: false }, own);
    expect(await runCommand("list_materials", {}, own)).toEqual([]);
    expect(await runCommand("list_vendors_and_contracts", {}, own)).toMatchObject([{
      contracts: [{ material_id: material.id, material_name: "Citra", purchase_uom: "lb", qty_available: 25 }],
    }]);
  });

  it("keeps base units per purchase unit to four decimals at the table, so a whole-unit count always converts exactly", async () => {
    const hop = { name: "Mosaic pellets", category: "hop", baseUom: "g", purchaseUom: "lb" } as const;
    const mosaic = (await runCommand("upsert_material", { ...hop, purchaseUomFactor: 453.5924 }, ctx)) as { id: string; purchase_uom_factor: number };
    expect(mosaic.purchase_uom_factor).toBe(453.5924);
    // Past the command's own check: the column refuses a fifth decimal from any writer.
    const { error } = await ctx.db.rpc("upsert_material", {
      p_brewery: ctx.breweryId, p_material: mosaic.id, p_name: hop.name, p_category: hop.category, p_base_uom: hop.baseUom,
      p_purchase_uom: hop.purchaseUom, p_purchase_uom_factor: 453.59237, p_lot_tracked: null, p_default_vendor: null,
      p_reorder_point: null, p_active: null, p_extract_potential: null, p_alpha_acid: null, p_pack_name: null, p_request_id: crypto.randomUUID(),
    });
    expect(error?.message).toMatch(/materials_purchase_uom_factor_four_decimals/);
  });

  it("list_vendors_and_contracts and list_materials q match the name in the query, with % and _ literal (#994)", async () => {
    const own = await makeStaffCtx((await makeBrewery()).id, "warehouse");
    for (const name of ["Hops 100% Direct", "Malt_Co", "MaltyCo"]) await runCommand("upsert_vendor", { name }, own);
    const vendors = async (q: string) => ((await runCommand("list_vendors_and_contracts", { q }, own)) as { name: string }[]).map((v) => v.name);
    expect(await vendors("malt")).toEqual(["Malt_Co", "MaltyCo"]);
    expect(await vendors("100%")).toEqual(["Hops 100% Direct"]);
    expect(await vendors("t_c")).toEqual(["Malt_Co"]);
    for (const name of ["Citra 50% Pellets", "Pale_Malt", "PaleXMalt"]) {
      await runCommand("upsert_material", { name, category: "other", baseUom: "lb", purchaseUom: "lb", purchaseUomFactor: 1 }, own);
    }
    const materials = async (q: string) => ((await runCommand("list_materials", { q }, own)) as { name: string }[]).map((m) => m.name);
    expect(await materials("pale")).toEqual(["Pale_Malt", "PaleXMalt"]);
    expect(await materials("50%")).toEqual(["Citra 50% Pellets"]);
    expect(await materials("e_m")).toEqual(["Pale_Malt"]);
  });

  it("list_materials narrows by type, alone or with a search (#1516)", async () => {
    const own = await makeStaffCtx((await makeBrewery()).id, "warehouse");
    for (const [name, category] of [["Pale malt", "malt"], ["Citra", "hop"], ["Malt extract", "adjunct"]]) {
      await runCommand("upsert_material", { name, category, baseUom: "lb", purchaseUom: "lb", purchaseUomFactor: 1 }, own);
    }
    const materials = async (input: Record<string, string>) => ((await runCommand("list_materials", input, own)) as { name: string }[]).map((m) => m.name);
    expect(await materials({ category: "malt" })).toEqual(["Pale malt"]);
    expect(await materials({ category: "hop", q: "malt" })).toEqual([]);
    expect(await materials({ q: "malt" })).toEqual(["Malt extract", "Pale malt"]);
    await expect(runCommand("list_materials", { category: "grain" }, own)).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("list_vendors_and_contracts and list_materials q treat * as literal text (#1029)", async () => {
    const own = await makeStaffCtx((await makeBrewery()).id, "warehouse");
    for (const name of ["Plain Supply", "Star*Hops"]) await runCommand("upsert_vendor", { name }, own);
    const vendors = async (q: string) => ((await runCommand("list_vendors_and_contracts", { q }, own)) as { name: string }[]).map((v) => v.name);
    expect(await vendors("*")).toEqual(["Star*Hops"]);
    expect(await vendors("(")).toEqual([]);
    for (const name of ["Plain Malt", "Star*Malt"]) {
      await runCommand("upsert_material", { name, category: "other", baseUom: "lb", purchaseUom: "lb", purchaseUomFactor: 1 }, own);
    }
    const materials = async (q: string) => ((await runCommand("list_materials", { q }, own)) as { name: string }[]).map((m) => m.name);
    expect(await materials("*")).toEqual(["Star*Malt"]);
    expect(await materials("r*m")).toEqual(["Star*Malt"]);
  });

  it("a sales user may not edit vendors", async () => {
    const sales = await makeStaffCtx(b.id, "sales");
    await expect(runCommand("upsert_vendor", { name: "Nope" }, sales)).rejects.toThrow(/permission/i);
  });
  it("deletes an unused contract and keeps one on a purchase order", async () => {
    const vendor = await runCommand("upsert_vendor", { name: "Delete contract supplier" }, ctx) as { id: string };
    const material = await runCommand("upsert_material", {
      name: "Delete contract malt", category: "malt", baseUom: "lb", purchaseUom: "lb",
    }, ctx) as { id: string };
    const unused = await runCommand("upsert_material_contract", {
      vendorId: vendor.id, materialId: material.id, qtyCommitted: 100,
    }, ctx) as { id: string };

    await runCommand("delete_material_contract", { contractId: unused.id }, ctx);
    expect((await admin.from("material_contracts").select("id").eq("id", unused.id)).data).toEqual([]);

    const referenced = await runCommand("upsert_material_contract", {
      vendorId: vendor.id, materialId: material.id, qtyCommitted: 100,
    }, ctx) as { id: string };
    await runCommand("create_purchase_order", {
      vendorId: vendor.id, lines: [{ materialId: material.id, qtyOrdered: 10, contractId: referenced.id }],
    }, ctx);
    await expect(runCommand("delete_material_contract", { contractId: referenced.id }, ctx))
      .rejects.toMatchObject({ status: 409, code: "conflict", message: "Contract is on purchase orders. Set an end date instead." });
    expect((await admin.from("material_contracts").select("id").eq("id", referenced.id)).data)
      .toEqual([{ id: referenced.id }]);
  });
});


describe("purchase orders: draft, mark sent, receive", () => {
  it.each([
    { factor: 50, rejected: 0.33333, accepted: 0.3333, message: /four decimals/ },
    { factor: 0.3333, rejected: 0.0001, accepted: 1, message: /too precise.*base unit/ },
  ])("keeps receipt counts and stock exact with conversion factor $factor", async ({ factor, rejected, accepted, message }) => {
    const own = await makeStaffCtx((await makeBrewery()).id, "warehouse");
    const wh = await seedLocation(own.breweryId);
    const vendor = await runCommand("upsert_vendor", { name: "Precision supplier" }, own) as { id: string };
    const material = await runCommand("upsert_material", {
      name: "Precision malt", category: "malt", baseUom: "lb", purchaseUom: "each",
      purchaseUomFactor: factor, lotTracked: true,
    }, own) as { id: string };
    const po = await runCommand("create_purchase_order", {
      vendorId: vendor.id, lines: [{ materialId: material.id, qtyOrdered: 2, unitCostCents: 100 }],
    }, own) as { id: string };
    await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, own);
    const detail = await runCommand("get_purchase_order", { poId: po.id }, own) as { lines: { id: string }[] };
    const lineId = detail.lines[0].id;
    const requestId = crypto.randomUUID();
    const receive = (qty: number) => own.db.rpc("receive_purchase_order", {
      p_brewery: own.breweryId, p_po: po.id, p_location: wh.id, p_bin: wh.binId,
      p_received_on: "2026-09-19", p_lines: [{ po_line_id: lineId, qty_counted: qty, lot_code: "PRECISE" }],
      p_request_id: requestId,
    });
    const invalid = await receive(rejected);
    expect(invalid.error?.message).toMatch(message);
    expect(sql(`select count(*) from public.receipts where po_id='${po.id}'`)).toEqual(["0"]);
    expect(sql(`select count(*) from public.material_lots where material_id='${material.id}'`)).toEqual(["0"]);
    expect(sql(`select count(*) from public.material_movements where material_id='${material.id}'`)).toEqual(["0"]);
    expect(sql(`select qty_received,qty_open from public.po_open_balances where po_line_id='${lineId}'`)).toEqual(["0|2.0000"]);
    expect(sql(`select status from public.purchase_orders where id='${po.id}'`)).toEqual(["sent"]);
    const posted = await receive(accepted);
    expect(posted.error).toBeNull();
    expect((await receive(accepted)).data).toEqual(posted.data);
    expect(sql(`select rl.qty_counted=${accepted},m.qty=rl.qty_counted*rl.purchase_uom_factor,
      b.qty_received=rl.qty_counted,b.qty_open=2-rl.qty_counted
      from public.receipt_lines rl join public.material_movements m on m.id=rl.movement_id
      join public.po_open_balances b on b.po_line_id=rl.po_line_id where rl.po_line_id='${lineId}'`)).toEqual(["t|t|t|t"]);
    expect(sql(`select count(*) from public.receipts where po_id='${po.id}'`)).toEqual(["1"]);
  });

  describe("a price may carry a fraction of a cent (labels at 8.25 cents each)", () => {
    // Refusals where a price is stored go straight to the SQL functions, since the commands refuse those values first.
    // A new brewery's draft PO for 3,120 labels at lineCents; NaN and Infinity go as text, as JSON has neither.
    const order = async (lineCents: number | string) => {
      const own = await makeStaffCtx((await makeBrewery()).id, "warehouse");
      const vendor = await runCommand("upsert_vendor", { name: "Fictional label printer" }, own) as { id: string };
      const label = await runCommand("upsert_material", {
        name: "Front label", category: "packaging", baseUom: "each", purchaseUom: "each",
      }, own) as { id: string };
      const created = await own.db.rpc("create_purchase_order", {
        p_brewery: own.breweryId, p_vendor: vendor.id, p_expected_on: null, p_note: null,
        p_lines: [{ material_id: label.id, qty_ordered: 3120, unit_cost_cents: lineCents }], p_request_id: crypto.randomUUID(),
      });
      return { own, created };
    };
    const setup = async (lineCents: number) => {
      const { own, created } = await order(lineCents);
      expect(created.error).toBeNull();
      const wh = await seedLocation(own.breweryId);
      const poId = (created.data as { id: string }).id;
      await runCommand("send_purchase_order", { poId, sentVia: "external" }, own);
      const lineId = sql(`select id from public.purchase_order_lines where po_id='${poId}'`)[0];
      const receive = (line: Record<string, unknown>) => own.db.rpc("receive_purchase_order", {
        p_brewery: own.breweryId, p_po: poId, p_location: wh.id, p_bin: wh.binId, p_received_on: "2026-12-15",
        p_lines: [{ po_line_id: lineId, qty_counted: 3120, ...line }], p_request_id: crypto.randomUUID(),
      });
      return { own, poId, lineId, receive };
    };
    // The generated RPC type says number; "NaN" and "Infinity" travel as text, which Postgres reads as numeric.
    const typedMaterialPrice = async (cents: number | string) => {
      const own = await makeStaffCtx((await makeBrewery()).id, "warehouse");
      return own.db.rpc("upsert_material", {
        p_brewery: own.breweryId, p_material: null, p_name: "Back label", p_category: "packaging", p_base_uom: "each",
        p_purchase_uom: "each", p_purchase_uom_factor: 1, p_lot_tracked: null, p_default_vendor: null, p_reorder_point: null,
        p_active: null, p_extract_potential: null, p_alpha_acid: null, p_pack_name: null, p_purchase_unit_cost_cents: cents as number,
        p_request_id: crypto.randomUUID(),
      });
    };
    const receiptCosts = (receiptId: string) => sql(`select rl.purchase_unit_cost_cents, m.unit_cost_cents
      from public.receipt_lines rl join public.material_movements m on m.id=rl.movement_id where rl.receipt_id='${receiptId}'`)[0].split("|").map(Number);

    it("a PO line saved at 8.25 reads back 8.25, and receiving 3,120 of it costs the receipt line and the movement 8.25", async () => {
      const { lineId, receive } = await setup(8.25);
      expect(sql(`select unit_cost_cents from public.purchase_order_lines where id='${lineId}'`).map(Number)).toEqual([8.25]);
      const received = await receive({});
      expect(received.error).toBeNull();
      expect(receiptCosts((received.data as { receipt_id: string }).receipt_id)).toEqual([8.25, 8.25]);
    });

    it("a material's typed price of 8.25 reads back 8.25", async () => {
      const own = await makeStaffCtx((await makeBrewery()).id, "warehouse");
      const { id } = await runCommand("upsert_material", {
        name: "Back label", category: "packaging", baseUom: "each", purchaseUom: "each", purchaseUomFactor: 1, purchaseUnitCostCents: 8.25,
      }, own) as { id: string };
      expect(sql(`select purchase_unit_cost_cents from public.materials where id='${id}'`).map(Number)).toEqual([8.25]);
    });

    // The columns hold the rule, so a price inherited by a receipt is always one a typed cost could be.
    const unstorable = [8.12345, "NaN", "Infinity", -1, 2147483648];
    it.each(unstorable)("a PO line price of %s is refused where it is stored", async (cents) => {
      expect((await order(cents)).created.error?.message).toMatch(/purchase_order_lines_unit_cost_cents_check/);
    });

    it.each(unstorable)("a material price of %s is refused where it is stored", async (cents) => {
      expect((await typedMaterialPrice(cents)).error?.message).toMatch(/materials_purchase_unit_cost_cents_check/);
    });

    it("a typed receipt cost of 8.25 is accepted and stored; five decimals or a negative cost is refused", async () => {
      const { poId, receive } = await setup(8);
      for (const cost of [8.12345, -1]) {
        expect((await receive({ unit_cost_cents: cost })).error?.message).toBe("unit cost must be cents from 0 to 2147483647 with at most four decimals");
      }
      expect(sql(`select count(*) from public.receipts where po_id='${poId}'`)).toEqual(["0"]);
      const received = await receive({ unit_cost_cents: 8.25 });
      expect(received.error).toBeNull();
      expect(receiptCosts((received.data as { receipt_id: string }).receipt_id)).toEqual([8.25, 8.25]);
    });

    it("a receipt correction takes a typed cost of 8.25 and refuses five decimals", async () => {
      const { own, lineId, receive } = await setup(8);
      const received = await receive({ unit_cost_cents: 8 });
      expect(received.error).toBeNull();
      const receiptId = (received.data as { receipt_id: string }).receipt_id;
      const refused = await own.db.rpc("correct_purchase_receipt", {
        p_brewery: own.breweryId, p_receipt: receiptId, p_reason: "Invoice price",
        p_lines: [{ po_line_id: lineId, qty_counted: 3120, unit_cost_cents: 8.12345 }], p_request_id: crypto.randomUUID(),
      });
      expect(refused.error?.message).toBe("unit cost must be cents from 0 to 2147483647 with at most four decimals");
      const corrected = await runCommand("correct_purchase_receipt", {
        receiptId, reason: "Invoice price", lines: [{ poLineId: lineId, qtyCounted: 3120, unitCostCents: 8.25 }],
      }, own) as { receipt_id: string };
      expect(receiptCosts(corrected.receipt_id)).toEqual([8.25, 8.25]);
    });
  });

  describe("receipt quantity-due concurrency (#2689)", () => {
    async function setup() {
      const own = await makeStaffCtx((await makeBrewery()).id, "warehouse");
      const other = await makeStaffCtx(own.breweryId, "admin");
      const wh = await seedLocation(own.breweryId);
      const vendor = await runCommand("upsert_vendor", { name: "Concurrency supplier" }, own) as { id: string };
      const materials = await Promise.all(["Rice hulls", "Fining"].map(name =>
        runCommand("upsert_material", { name, category: "other", baseUom: "lb", purchaseUom: "lb" }, own) as Promise<{ id: string }>));
      const po = await runCommand("create_purchase_order", {
        vendorId: vendor.id, lines: materials.map((material, index) => ({ materialId: material.id, qtyOrdered: index === 0 ? 100 : 20 })),
      }, own) as { id: string };
      await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, own);
      const detail = await runCommand("get_purchase_order", { poId: po.id }, own) as { lines: { id: string; material_id: string }[] };
      const lines = materials.map(material => detail.lines.find(line => line.material_id === material.id)!);
      return { own, other, materials, lines, input: { poId: po.id, locationId: wh.id, binId: wh.binId } };
    }

    it("refuses a stale two-line receipt atomically, without double stock", async () => {
      const { own, other, materials, lines, input } = await setup();
      await runCommand("receive_purchase_order", { ...input, lines: [{ poLineId: lines[0].id, qtyCounted: 100, qtyDue: 100 }] }, own);
      // Put the unchanged line first to prove the whole transaction rolls back.
      await expect(runCommand("receive_purchase_order", { ...input, lines: [
        { poLineId: lines[1].id, qtyCounted: 20, qtyDue: 20 },
        { poLineId: lines[0].id, qtyCounted: 100, qtyDue: 100 },
      ] }, other)).rejects.toMatchObject({ status: 409, code: "conflict", message: expect.stringContaining("Rice hulls now has 0 still due, not 100") });
      expect((await admin.from("receipts").select("id").eq("po_id", input.poId)).data).toHaveLength(1);
      expect((await admin.from("material_movements").select("qty, material_id").in("material_id", materials.map(material => material.id))).data)
        .toEqual([{ qty: 100, material_id: materials[0].id }]);
      expect(await runCommand("get_purchase_order", { poId: input.poId }, other)).toMatchObject({
        lines: expect.arrayContaining([
          expect.objectContaining({ id: lines[0].id, qty_received: 100, qty_open: 0 }),
          expect.objectContaining({ id: lines[1].id, qty_received: 0, qty_open: 20 }),
        ]),
      });
      // Only submitted lines are compared: receiving the other line still works.
      await runCommand("receive_purchase_order", { ...input, lines: [{ poLineId: lines[1].id, qtyCounted: 20, qtyDue: 20 }] }, other);
    });

    it("describes a same-person stale tab after a correction without inventing another delivery", async () => {
      const { own, materials, lines, input } = await setup();
      const receipt = await runCommand("receive_purchase_order", {
        ...input, lines: [{ poLineId: lines[0].id, qtyCounted: 15, qtyDue: 100 }],
      }, own) as { receipt_id: string };
      await runCommand("correct_purchase_receipt", {
        receiptId: receipt.receipt_id, reason: "Count corrected from 15 to 10",
        lines: [{ poLineId: lines[0].id, qtyCounted: 10 }],
      }, own);
      await expect(runCommand("receive_purchase_order", {
        ...input, lines: [{ poLineId: lines[0].id, qtyCounted: 5, qtyDue: 85 }],
      }, own)).rejects.toMatchObject({
        status: 409, code: "conflict",
        message: "Rice hulls now has 90 still due, not 85. The amount due changed after this order was loaded.",
      });
      expect((await admin.from("receipt_lines").select("qty_counted").eq("receipt_id", receipt.receipt_id)).data)
        .toEqual([{ qty_counted: 15 }]);
      expect((await admin.from("material_movements").select("qty").eq("material_id", materials[0].id)).data?.reduce((sum, row) => sum + Number(row.qty), 0)).toBe(10);
      expect((await admin.from("receipts").select("id").eq("po_id", input.poId)).data).toHaveLength(2);
    });

    it("serializes simultaneous stale counts so only one adds stock", async () => {
      const { own, other, materials, lines, input } = await setup();
      const count = { ...input, lines: [{ poLineId: lines[0].id, qtyCounted: 100, qtyDue: 100 }] };
      const results = await Promise.allSettled([runCommand("receive_purchase_order", count, own), runCommand("receive_purchase_order", count, other)]);
      expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
      expect(results.find(result => result.status === "rejected")).toMatchObject({ reason: { status: 409, code: "conflict" } });
      expect((await admin.from("material_movements").select("qty").eq("material_id", materials[0].id)).data).toEqual([{ qty: 100 }]);
      expect((await admin.from("receipts").select("id").eq("po_id", input.poId)).data).toHaveLength(1);
    });

    it.each([true, false])("accepts intentional overreceipt and exact replay with qtyDue present=%s", async guarded => {
      const { own, lines, input } = await setup();
      const requestId = crypto.randomUUID();
      const count = { ...input, lines: [{ poLineId: lines[0].id, qtyCounted: 105, ...(guarded ? { qtyDue: 100 } : {}) }] };
      // Save the legacy wire payload directly to prove omission stays canonical.
      const saved = await own.db.rpc("receive_purchase_order", {
        p_brewery: own.breweryId, p_po: input.poId, p_location: input.locationId, p_bin: input.binId, p_received_on: null,
        p_lines: [{ po_line_id: lines[0].id, qty_counted: 105, lot_code: null, best_by: null, ...(guarded ? { qty_due: 100 } : {}) }],
        p_request_id: requestId,
      });
      expect(saved.error).toBeNull();
      expect(await runCommand("receive_purchase_order", count, own, { requestId, correlationId: requestId })).toEqual(saved.data);
      const receipt = saved.data as { receipt_id: string };
      expect((await admin.from("receipt_lines").select("qty_expected, qty_counted, variance").eq("receipt_id", receipt.receipt_id)).data)
        .toEqual([{ qty_expected: 100, qty_counted: 105, variance: 5 }]);
      expect((await admin.from("receipts").select("id").eq("po_id", input.poId)).data).toHaveLength(1);
    });
  });

  it("records an overreceipt once and makes the missing damage/disposition contract explicit", async () => {
    const wh = await seedLocation(b.id, { name: "Overreceipt dock" });
    const vendor = await runCommand("upsert_vendor", { name: "Variance supplier" }, ctx) as { id: string };
    const material = await runCommand("upsert_material", {
      name: "Overage cans", category: "packaging", baseUom: "each", purchaseUom: "each",
    }, ctx) as { id: string };
    const po = await runCommand("create_purchase_order", {
      vendorId: vendor.id, lines: [{ materialId: material.id, qtyOrdered: 10, unitCostCents: 25 }],
    }, ctx) as { id: string };
    await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, ctx);
    const detail = await runCommand("get_purchase_order", { poId: po.id }, ctx) as { lines: { id: string }[] };
    const requestId = crypto.randomUUID();
    const input = { poId: po.id, locationId: wh.id, binId: wh.binId, receivedOn: "2026-09-19", lines: [{ poLineId: detail.lines[0].id, qtyCounted: 12 }] };
    const first = await runCommand("receive_purchase_order", input, ctx, { requestId, correlationId: requestId }) as { receipt_id: string; status: string };
    const replay = await runCommand("receive_purchase_order", input, ctx, { requestId, correlationId: requestId });

    expect(replay).toEqual(first);
    expect(first.status).toBe("received");
    expect((await admin.from("receipt_lines").select("qty_expected, qty_counted, variance").eq("receipt_id", first.receipt_id)).data)
      .toEqual([{ qty_expected: 10, qty_counted: 12, variance: 2 }]);
    expect((await admin.from("material_movements").select("qty, type").eq("material_id", material.id)).data)
      .toEqual([{ qty: 12, type: "receipt" }]);
    expect((await admin.from("receipts").select("id").eq("po_id", po.id)).data).toHaveLength(1);

    // R05's damaged quantity and supplier disposition are not representable in
    // the current receipt schema. Keep that boundary executable until designed.
    expect(sql(`select column_name from information_schema.columns
      where table_schema='public' and table_name in ('receipts','receipt_lines')
        and column_name in ('damaged_qty','supplier_disposition','disposition')`)).toEqual([]);
  });

  it("a lot-tracked line counted 0 needs no lot code and never creates an empty lot (#453)", async () => {
    const wh = await seedLocation(b.id, { name: "Zero-count dock" });
    const vendor = await runCommand("upsert_vendor", { name: "Zero-count supplier" }, ctx) as { id: string };
    const hop = await runCommand("upsert_material", {
      name: "Zero-count Mosaic", category: "hop", baseUom: "lb", purchaseUom: "lb", lotTracked: true,
    }, ctx) as { id: string };
    const cans = await runCommand("upsert_material", {
      name: "Zero-count cans", category: "packaging", baseUom: "each", purchaseUom: "each",
    }, ctx) as { id: string };
    const po = await runCommand("create_purchase_order", {
      vendorId: vendor.id, lines: [{ materialId: hop.id, qtyOrdered: 5 }, { materialId: cans.id, qtyOrdered: 10 }],
    }, ctx) as { id: string };
    await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, ctx);
    const detail = await runCommand("get_purchase_order", { poId: po.id }, ctx) as { lines: { id: string; material_id: string }[] };
    const hopLine = detail.lines.find((l) => l.material_id === hop.id)!;
    const canLine = detail.lines.find((l) => l.material_id === cans.id)!;

    // Counted 0 with no lot code: the receipt posts rather than refusing the whole count.
    const first = await runCommand("receive_purchase_order", {
      poId: po.id, locationId: wh.id, binId: wh.binId, receivedOn: "2026-09-19",
      lines: [{ poLineId: hopLine.id, qtyCounted: 0 }, { poLineId: canLine.id, qtyCounted: 10 }],
    }, ctx) as { receipt_id: string; status: string };
    expect(first.status).toBe("partially_received");
    expect((await admin.from("receipt_lines").select("qty_counted, lot_id, movement_id").eq("receipt_id", first.receipt_id).eq("po_line_id", hopLine.id)).data)
      .toEqual([{ qty_counted: 0, lot_id: null, movement_id: null }]);

    // Counted 0 with a lot code (the form prefills the expected one): still no lot row.
    await runCommand("receive_purchase_order", {
      poId: po.id, locationId: wh.id, binId: wh.binId, receivedOn: "2026-09-20",
      lines: [{ poLineId: hopLine.id, qtyCounted: 0, lotCode: "MOS-EMPTY" }],
    }, ctx);
    expect((await admin.from("material_lots").select("id").eq("material_id", hop.id)).data).toEqual([]);
  });

  it("fills a missing crop year but keeps the receiver's override on the next delivery of that lot", async () => {
    const wh = await seedLocation(b.id, { name: "Harvest dock" });
    const vendor = await runCommand("upsert_vendor", { name: "Harvest Hops" }, ctx) as { id: string };
    const hop = await runCommand("upsert_material", {
      name: "Harvest Cascade", category: "hop", baseUom: "lb", purchaseUom: "lb", lotTracked: true,
    }, ctx) as { id: string };
    const po = await runCommand("create_purchase_order", {
      vendorId: vendor.id, lines: [{ materialId: hop.id, qtyOrdered: 3, unitCostCents: 1200 }],
    }, ctx) as { id: string };
    await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, ctx);
    const { lines } = await runCommand("get_purchase_order", { poId: po.id }, ctx) as { lines: { id: string }[] };
    for (const cropYear of [undefined, 2025, 2026]) {
      await runCommand("receive_purchase_order", {
        poId: po.id, locationId: wh.id, binId: wh.binId,
        lines: [{ poLineId: lines[0].id, qtyCounted: 1, lotCode: "NL26-M123-RWA", cropYear }],
      }, ctx);
    }
    expect(await runCommand("list_material_lots", { materialId: hop.id }, ctx)).toEqual([
      expect.objectContaining({ lot_code: "NL26-M123-RWA", crop_year: 2025 }),
    ]);
  });

  it("draft → sent (mailto) → partial receipt → received; open balance and status derive from counts", async () => {
    const [expectedOn, firstReceivedOn, lastReceivedOn] = sql(`select concat_ws('|',
      private.brewery_today('${b.id}')+2, private.brewery_today('${b.id}')+3,
      private.brewery_today('${b.id}')+10)`, true)[0].split("|");
    const wh = await seedLocation(b.id);
    const vendor = (await runCommand("upsert_vendor", { name: "Fieldstone Malt", leadTimeDays: 7 }, ctx)) as { id: string };
    const malt = (await runCommand("upsert_material", { name: "2-row", category: "malt", baseUom: "lb", purchaseUom: "each", purchaseUomFactor: 55, lotTracked: true }, ctx)) as { id: string };
    const hulls = (await runCommand("upsert_material", { name: "Rice hulls", category: "adjunct", baseUom: "lb", purchaseUom: "each", purchaseUomFactor: 50 }, ctx)) as { id: string };

    const po = (await runCommand("create_purchase_order", {
      vendorId: vendor.id, expectedOn,
      lines: [
        { materialId: malt.id, qtyOrdered: 4, unitCostCents: 2850, expectedLotCode: "CM-26-4410" },
        { materialId: hulls.id, qtyOrdered: 6, unitCostCents: 62 },
      ],
    }, ctx)) as { id: string; status: string; po_no: number };
    expect(po.status).toBe("draft");
    expect(po.po_no).toBeGreaterThan(0);

    // Receiving a draft is refused: sent is the state that means awaiting receipt.
    await expect(runCommand("receive_purchase_order", { poId: po.id, locationId: wh.id, binId: wh.binId, lines: [{ poLineId: crypto.randomUUID(), qtyCounted: 1 }] }, ctx)).rejects.toThrow(/draft/);

    const sent = (await runCommand("send_purchase_order", { poId: po.id, sentVia: "mailto" }, ctx)) as { status: string; sent_via: string; sent_by: string; ordered_on: string };
    expect(sent).toMatchObject({ status: "sent", sent_via: "mailto", sent_by: ctx.userId });
    expect(sent.ordered_on).toBeTruthy();
    await expect(runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, ctx)).rejects.toThrow(/sent/);

    const detail = (await runCommand("get_purchase_order", { poId: po.id }, ctx)) as { lines: { id: string; material_id: string; qty_ordered: number; qty_received: number; qty_open: number }[] };
    const maltLine = detail.lines.find((l) => l.material_id === malt.id)!;
    const hullsLine = detail.lines.find((l) => l.material_id === hulls.id)!;
    expect(maltLine).toMatchObject({ qty_ordered: 4, qty_received: 0, qty_open: 4 });

    // 3 of 4 malt bags on a substituted lot, all 6 hulls: partially received, one bag open.
    const receipt = (await runCommand("receive_purchase_order", {
      poId: po.id, locationId: wh.id, binId: wh.binId, receivedOn: firstReceivedOn,
      lines: [
        { poLineId: maltLine.id, qtyCounted: 3, lotCode: "CM-26-4288", bestBy: "2027-03-31", cropYear: 2026 },
        { poLineId: hullsLine.id, qtyCounted: 6 },
      ],
    }, ctx)) as { status: string; receipt_id: string };
    expect(receipt.status).toBe("partially_received");

    const after = (await runCommand("get_purchase_order", { poId: po.id }, ctx)) as { status: string; lines: { material_id: string; qty_received: number; qty_open: number }[] };
    expect(after.status).toBe("partially_received");
    expect(after).toMatchObject({ receipts: [{ id: receipt.receipt_id, locations: { name: wh.name }, bins: { name: "Cold" } }] });
    expect(after.lines.find((l) => l.material_id === malt.id)).toMatchObject({ qty_received: 3, qty_open: 1 });
    expect(after.lines.find((l) => l.material_id === hulls.id)).toMatchObject({ qty_received: 6, qty_open: 0 });

    // Ledger: base units (3 bags × 55 lb), the lot read off the package, the hulls untracked.
    const moves = await admin.from("material_movements").select("material_id, qty, type, lot_id, bin_id").eq("brewery_id", b.id).in("material_id", [malt.id, hulls.id]).order("qty");
    expect(moves.data).toHaveLength(2);
    expect(moves.data!.find((m) => m.material_id === malt.id)).toMatchObject({ qty: 165, type: "receipt", bin_id: wh.binId });
    expect(moves.data!.find((m) => m.material_id === hulls.id)).toMatchObject({ qty: 300, lot_id: null });
    const lot = await admin.from("material_lots").select("lot_code, vendor_id, best_by, crop_year").eq("material_id", malt.id);
    expect(lot.data).toEqual([{ lot_code: "CM-26-4288", vendor_id: vendor.id, best_by: "2027-03-31", crop_year: 2026 }]);
    // The lot picker names the crop year beside the code.
    expect(await runCommand("list_material_lots", { materialId: malt.id }, ctx)).toEqual([expect.objectContaining({ lot_code: "CM-26-4288", crop_year: 2026 })]);

    // Replaying the same request does not double-receive.
    const requestId = crypto.randomUUID();
    const first = await runCommand("receive_purchase_order", { poId: po.id, locationId: wh.id, binId: wh.binId, receivedOn: lastReceivedOn, lines: [{ poLineId: maltLine.id, qtyCounted: 1, lotCode: "CM-26-4288" }] }, ctx, { requestId, correlationId: requestId });
    const replay = await runCommand("receive_purchase_order", { poId: po.id, locationId: wh.id, binId: wh.binId, receivedOn: lastReceivedOn, lines: [{ poLineId: maltLine.id, qtyCounted: 1, lotCode: "CM-26-4288" }] }, ctx, { requestId, correlationId: requestId });
    expect(replay).toEqual(first);
    expect((await admin.from("receipts").select("id").eq("po_id", po.id)).data).toHaveLength(2);
    // A later receipt of the same lot without a year keeps the year already recorded.
    expect((await admin.from("material_lots").select("crop_year").eq("material_id", malt.id).single()).data).toEqual({ crop_year: 2026 });

    const done = (await runCommand("get_purchase_order", { poId: po.id }, ctx)) as { status: string };
    expect(done.status).toBe("received");

    // Last receipt ten days after sending and eight days after the promise.
    const lead = (await runCommand("list_vendors_and_contracts", {}, ctx)) as { id: string; observed: { sent_via: string; n: number; avg_lead_days: number; avg_late_days: number }[] }[];
    const cm = lead.find((v) => v.id === vendor.id)!;
    expect(cm.observed).toHaveLength(1);
    expect(cm.observed[0]).toMatchObject({ sent_via: "mailto", n: 1, avg_lead_days: 10, avg_late_days: 8 });

    const list = (await runCommand("list_purchase_orders", {}, ctx)) as { id: string }[];
    expect(list.map((p) => p.id)).not.toContain(po.id);            // received POs leave the open list
    const all = (await runCommand("list_purchase_orders", { includeClosed: true }, ctx)) as { id: string; vendor_name: string; status: string }[];
    expect(all.find((p) => p.id === po.id)).toMatchObject({ vendor_name: "Fieldstone Malt", status: "received" });
  });

  it("a contracted line must be the PO vendor's contract for that material; a receipt needs a counted line; a cancelled draft is legal", async () => {
    const a = (await runCommand("upsert_vendor", { name: "Vendor A" }, ctx)) as { id: string };
    const bVendor = (await runCommand("upsert_vendor", { name: "Vendor B" }, ctx)) as { id: string };
    const hop = (await runCommand("upsert_material", { name: "Idaho 7", category: "hop", baseUom: "lb", purchaseUom: "lb" }, ctx)) as { id: string };
    const bContract = (await runCommand("upsert_material_contract", { vendorId: bVendor.id, materialId: hop.id, qtyCommitted: 100, unitCostCents: 900 }, ctx)) as { id: string };
    await expect(runCommand("create_purchase_order", { vendorId: a.id, lines: [{ materialId: hop.id, qtyOrdered: 5, contractId: bContract.id }] }, ctx)).rejects.toThrow(/contract/);
    const po = (await runCommand("create_purchase_order", { vendorId: bVendor.id, lines: [{ materialId: hop.id, qtyOrdered: 5, contractId: bContract.id }] }, ctx)) as { id: string };
    expect((await admin.from("purchase_order_lines").select("unit_cost_cents").eq("po_id", po.id)).data).toEqual([{ unit_cost_cents: 900 }]);   // contract price by default
    // An unsent PO can be cancelled without ever having a transport.
    expect((await admin.from("purchase_orders").update({ status: "cancelled" }).eq("id", po.id).select("status")).data).toEqual([{ status: "cancelled" }]);
    const wh = await seedLocation(b.id, { name: "Dock" });
    const sentPo = (await runCommand("create_purchase_order", { vendorId: bVendor.id, lines: [{ materialId: hop.id, qtyOrdered: 5 }] }, ctx)) as { id: string };
    await runCommand("send_purchase_order", { poId: sentPo.id, sentVia: "external" }, ctx);
    await expect(runCommand("receive_purchase_order", { poId: sentPo.id, locationId: wh.id, binId: wh.binId, lines: [] }, ctx)).rejects.toThrow();
  });

  it("editing a material without a reorder point keeps the one it had", async () => {
    const m = (await runCommand("upsert_material", { name: "Caramel 60", category: "malt", baseUom: "lb", purchaseUom: "lb", reorderPoint: 200 }, ctx)) as { id: string; reorder_point: number };
    const edited = (await runCommand("upsert_material", { id: m.id, name: "Caramel 60L", category: "malt", baseUom: "lb", purchaseUom: "lb" }, ctx)) as { reorder_point: number };
    expect(Number(edited.reorder_point)).toBe(200);
  });

  // #589: an omitted factor reset to 1, which also tripped the units guard
  // once the material had movements.
  it("editing a material without a purchase factor keeps the factor it had, even with movements", async () => {
    const wh = await seedLocation(b.id, { name: "Sack room" });
    const base = { category: "malt", baseUom: "lb", purchaseUom: "each" } as const;
    const m = (await runCommand("upsert_material", { name: "Golden Promise", ...base, purchaseUomFactor: 55 }, ctx)) as { id: string };
    await seedMovement(b.id, { materialId: m.id, locationId: wh.id, binId: wh.binId, qty: 110, createdBy: ctx.userId });
    const edited = (await runCommand("upsert_material", { id: m.id, name: "Golden Promise (Simpsons)", ...base }, ctx)) as { purchase_uom_factor: number };
    expect(Number(edited.purchase_uom_factor)).toBe(55);
  });

  // #430: nothing wrote extract_potential, so every recipe predicted OG 0.
  it("stores a material's extract potential, keeps it on an edit that omits it, and bounds it", async () => {
    const base = { category: "malt", baseUom: "lb", purchaseUom: "lb" } as const;
    const m = (await runCommand("upsert_material", { name: "Pale ale malt", ...base, extractPotential: 1.037 }, ctx)) as { id: string; extract_potential: number };
    expect(Number(m.extract_potential)).toBe(1.037);
    const edited = (await runCommand("upsert_material", { id: m.id, name: "Pale ale malt 2", ...base }, ctx)) as { extract_potential: number };
    expect(Number(edited.extract_potential)).toBe(1.037);
    const changed = (await runCommand("upsert_material", { id: m.id, name: "Pale ale malt 2", ...base, extractPotential: 1.036 }, ctx)) as { extract_potential: number };
    expect(Number(changed.extract_potential)).toBe(1.036);
    await expect(runCommand("upsert_material", { name: "Typo malt", ...base, extractPotential: 37 }, ctx)).rejects.toThrow();
  });

  it("stores a hop's alpha acid, lists it, keeps it on an edit that omits it, and bounds it", async () => {
    const base = { category: "hop", baseUom: "lb", purchaseUom: "lb" } as const;
    const m = (await runCommand("upsert_material", { name: "Alpha test hop", ...base, alphaAcid: 12.5 }, ctx)) as { id: string; alpha_acid: number };
    expect(Number(m.alpha_acid)).toBe(12.5);
    const edited = (await runCommand("upsert_material", { id: m.id, name: "Alpha test hop 2", ...base }, ctx)) as { alpha_acid: number };
    expect(Number(edited.alpha_acid)).toBe(12.5);
    const changed = (await runCommand("upsert_material", { id: m.id, name: "Alpha test hop 2", ...base, alphaAcid: 11 }, ctx)) as { alpha_acid: number };
    expect(Number(changed.alpha_acid)).toBe(11);
    const listed = (await runCommand("list_materials", { q: "Alpha test hop 2" }, ctx)) as { alpha_acid: number }[];
    expect(listed.map((row) => Number(row.alpha_acid))).toEqual([11]);
    await expect(runCommand("upsert_material", { name: "Typo hop", ...base, alphaAcid: 40 }, ctx)).rejects.toThrow();
    await expect(runCommand("upsert_material", { name: "Typo hop", ...base, alphaAcid: 0 }, ctx)).rejects.toThrow();
  });

  it("stores the word a material is sold by, lists it, keeps it on an edit that omits it, and refuses a word off the list", async () => {
    const base = { category: "malt", baseUom: "lb", purchaseUom: "each", purchaseUomFactor: 55 } as const;
    const m = (await runCommand("upsert_material", { name: "Pack word malt", ...base, packName: "bag" }, ctx)) as { id: string; pack_name: string | null };
    expect(m.pack_name).toBe("bag");
    const edited = (await runCommand("upsert_material", { id: m.id, name: "Pack word malt 2", ...base }, ctx)) as { pack_name: string | null };
    expect(edited.pack_name).toBe("bag");
    const changed = (await runCommand("upsert_material", { id: m.id, name: "Pack word malt 2", ...base, packName: "sack" }, ctx)) as { pack_name: string | null };
    expect(changed.pack_name).toBe("sack");
    const plain = (await runCommand("upsert_material", { name: "Pack word none", ...base }, ctx)) as { pack_name: string | null };
    expect(plain.pack_name).toBeNull();
    const listed = (await runCommand("list_materials", { q: "Pack word" }, ctx)) as { name: string; pack_name: string | null }[];
    expect(listed.map((row) => [row.name, row.pack_name])).toEqual([["Pack word malt 2", "sack"], ["Pack word none", null]]);
    // A purchase order's lines carry the word, so the order's email can say "163 sacks".
    const vendor = await runCommand("upsert_vendor", { name: "Pack word vendor" }, ctx) as { id: string };
    const po = await runCommand("create_purchase_order", { vendorId: vendor.id, lines: [{ materialId: m.id, qtyOrdered: 3 }] }, ctx) as { id: string };
    const detail = await runCommand("get_purchase_order", { poId: po.id }, ctx) as { lines: { material: { pack_name: string | null } }[] };
    expect(detail.lines.map((line) => line.material.pack_name)).toEqual(["sack"]);
    await expect(runCommand("upsert_material", { name: "Typo pack", ...base, packName: "crate" }, ctx)).rejects.toMatchObject({ code: "invalid_input" });
    // Past the command's own check: the column refuses a word off the list from any writer.
    const { error } = await ctx.db.rpc("upsert_material", {
      p_brewery: ctx.breweryId, p_material: m.id, p_name: "Pack word malt 2", p_category: base.category, p_base_uom: base.baseUom,
      p_purchase_uom: base.purchaseUom, p_purchase_uom_factor: null, p_lot_tracked: null, p_default_vendor: null,
      p_reorder_point: null, p_active: null, p_extract_potential: null, p_alpha_acid: null, p_pack_name: "crate", p_request_id: crypto.randomUUID(),
    });
    expect(error?.message).toMatch(/materials_pack_name_check/);
    // A caller that predates the pack word sends no p_pack_name: hosted takes the migration before the new app is
    // live, so the old app must still save a material, and the saved word must survive it.
    const older = await ctx.db.rpc("upsert_material", {
      p_brewery: ctx.breweryId, p_material: m.id, p_name: "Pack word malt 2", p_category: base.category, p_base_uom: base.baseUom,
      p_purchase_uom: base.purchaseUom, p_purchase_uom_factor: null, p_lot_tracked: null, p_default_vendor: null,
      p_reorder_point: null, p_active: null, p_extract_potential: null, p_alpha_acid: null, p_request_id: crypto.randomUUID(),
    });
    expect(older.error).toBeNull();
    expect((older.data as { pack_name: string | null }).pack_name).toBe("sack");
  });

  // #452: stock recorded without a lot cannot be counted, consumed, or moved
  // once the material is lot-tracked, so the switch waits until it is gone.
  it("lot tracking cannot turn on while unlotted stock is on hand; with none it can", async () => {
    const wh = await seedLocation(b.id, { name: "Malt room" });
    const base = { category: "malt", baseUom: "lb", purchaseUom: "lb" } as const;
    const stocked = (await runCommand("upsert_material", { name: "Munich", ...base }, ctx)) as { id: string };
    await seedMovement(b.id, { materialId: stocked.id, locationId: wh.id, binId: wh.binId, qty: 100, createdBy: ctx.userId });
    await expect(runCommand("upsert_material", { id: stocked.id, name: "Munich", ...base, lotTracked: true }, ctx)).rejects.toThrow(/without a lot/);
    expect((await admin.from("materials").select("lot_tracked").eq("id", stocked.id)).data).toEqual([{ lot_tracked: false }]);

    const empty = (await runCommand("upsert_material", { name: "Vienna", ...base }, ctx)) as { id: string };
    const tracked = (await runCommand("upsert_material", { id: empty.id, name: "Vienna", ...base, lotTracked: true }, ctx)) as { lot_tracked: boolean };
    expect(tracked.lot_tracked).toBe(true);
  });

  it("a PO needs at least one line, and a contract never gates ordering", async () => {
    const vendor = (await runCommand("upsert_vendor", { name: "Spot Hops" }, ctx)) as { id: string };
    const hop = (await runCommand("upsert_material", { name: "Mosaic", category: "hop", baseUom: "lb", purchaseUom: "lb" }, ctx)) as { id: string };
    await expect(runCommand("create_purchase_order", { vendorId: vendor.id, lines: [] }, ctx)).rejects.toThrow();
    const po = (await runCommand("create_purchase_order", { vendorId: vendor.id, lines: [{ materialId: hop.id, qtyOrdered: 20, unitCostCents: 1800 }] }, ctx)) as { id: string };
    expect(po.id).toBeTruthy();
  });

  it("a draft's vendor, expected date and lines can be edited until it is sent; its note stays (#1584)", async () => {
    const a = (await runCommand("upsert_vendor", { name: "Edit Vendor A" }, ctx)) as { id: string };
    const bVendor = (await runCommand("upsert_vendor", { name: "Edit Vendor B" }, ctx)) as { id: string };
    const hop = (await runCommand("upsert_material", { name: "Nelson", category: "hop", baseUom: "lb", purchaseUom: "lb" }, ctx)) as { id: string };
    const malt = (await runCommand("upsert_material", { name: "Edit-lane pale malt", category: "malt", baseUom: "lb", purchaseUom: "lb" }, ctx)) as { id: string };
    const bContract = (await runCommand("upsert_material_contract", { vendorId: bVendor.id, materialId: malt.id, qtyCommitted: 100, unitCostCents: 700 }, ctx)) as { id: string };
    const po = (await runCommand("create_purchase_order", { vendorId: a.id, note: "from planning", lines: [{ materialId: hop.id, qtyOrdered: 5 }] }, ctx)) as { id: string };
    // A contract must still be the new vendor's.
    await expect(runCommand("update_purchase_order", { poId: po.id, vendorId: a.id, lines: [{ materialId: malt.id, qtyOrdered: 3, contractId: bContract.id }] }, ctx)).rejects.toThrow(/contract/);
    await runCommand("update_purchase_order", { poId: po.id, vendorId: bVendor.id, expectedOn: "2026-11-10", lines: [
      { materialId: hop.id, qtyOrdered: 8, unitCostCents: 1500, expectedLotCode: "NZ-26" },
      { materialId: malt.id, qtyOrdered: 3, contractId: bContract.id },
    ] }, ctx);
    const saved = (await runCommand("get_purchase_order", { poId: po.id }, ctx)) as {
      vendor_id: string; expected_on: string; note: string; status: string;
      lines: { material_id: string; qty_ordered: number; unit_cost_cents: number; contract_id: string | null; expected_lot_code: string | null }[];
    };
    expect(saved).toMatchObject({ vendor_id: bVendor.id, expected_on: "2026-11-10", note: "from planning", status: "draft" });
    expect(saved.lines.map(({ material_id, qty_ordered, unit_cost_cents, contract_id, expected_lot_code }) => ({ material_id, qty_ordered, unit_cost_cents, contract_id, expected_lot_code }))
      .sort((x, y) => x.qty_ordered - y.qty_ordered)).toEqual([
      { material_id: malt.id, qty_ordered: 3, unit_cost_cents: 700, contract_id: bContract.id, expected_lot_code: null },
      { material_id: hop.id, qty_ordered: 8, unit_cost_cents: 1500, contract_id: null, expected_lot_code: "NZ-26" },
    ]);
    await expect(runCommand("update_purchase_order", { poId: po.id, vendorId: bVendor.id, lines: [] }, ctx)).rejects.toThrow();
    await runCommand("send_purchase_order", { poId: po.id, sentVia: "mailto" }, ctx);
    await expect(runCommand("update_purchase_order", { poId: po.id, vendorId: bVendor.id, lines: [{ materialId: hop.id, qtyOrdered: 1 }] }, ctx)).rejects.toThrow(/purchase order is sent/);
  });
});

// #614: readers such as get_recipe apply a material's current base unit to
// stored quantities, so the base unit locks once any row stores a quantity of
// the material. The purchase unit and its factor lock only once a row counts in
// purchase units: a purchase order line or a contract. Every other row stores
// base units, so a material already in recipes or in stock can still be given
// its pack (20261111215000_material_pack_in_use.sql has the table).
describe("material units lock once a stored quantity depends on them", () => {
  const lb = { category: "malt", baseUom: "lb", purchaseUom: "lb" } as const;
  const kg = { ...lb, baseUom: "kg", purchaseUom: "kg" } as const;
  // A 55 lb bag: the base unit stays lb, only the purchase side changes.
  const bag = { ...lb, purchaseUom: "each", purchaseUomFactor: 55, packName: "bag" } as const;
  const PURCHASE_LOCKED = "its purchase unit and base units per purchase unit cannot change";
  let owner: Awaited<ReturnType<typeof makeStaffCtx>>;
  beforeAll(async () => { owner = await makeStaffCtx(b.id, "admin"); });

  const units = async (id: string) => {
    const { data } = await admin.from("materials").select("base_uom, purchase_uom, purchase_uom_factor, pack_name").eq("id", id).single();
    return data;
  };
  const refusesBaseUnitChange = async (id: string, name: string, usedBy: string) => {
    await expect(runCommand("upsert_material", { id, name, ...kg }, owner)).rejects.toThrow(`material is in use by ${usedBy}: its base unit cannot change`);
    expect((await units(id))?.base_uom).toBe("lb");
  };
  const mash = [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }];

  it("a recipe version locks the base unit, so its predicted gravity cannot move", async () => {
    const m = (await runCommand("upsert_material", { name: "Maris Otter", ...lb, extractPotential: 1.037 }, owner)) as { id: string };
    const recipe = (await runCommand("create_recipe", { name: "Bitter" }, owner)) as { id: string };
    await runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: mash, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [{ materialId: m.id, perBblQty: 60, stage: "mash" }],
    }, owner);
    const before = (await runCommand("get_recipe", { recipeId: recipe.id }, owner)) as { ogPlato: number; abv: number };
    await refusesBaseUnitChange(m.id, "Maris Otter", "a recipe");
    const after = (await runCommand("get_recipe", { recipeId: recipe.id }, owner)) as { ogPlato: number; abv: number };
    expect({ ogPlato: after.ogPlato, abv: after.abv }).toEqual({ ogPlato: before.ogPlato, abv: before.abv });
  });

  it("a material only a recipe uses takes a pack: the recipe line and its predictions stay, and the base unit stays locked", async () => {
    const name = "Pack in use malt";
    const m = (await runCommand("upsert_material", { name, ...lb, extractPotential: 1.037 }, owner)) as { id: string };
    const recipe = (await runCommand("create_recipe", { name: "Pack in use ale" }, owner)) as { id: string };
    await runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: mash, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [{ materialId: m.id, perBblQty: 57.5, stage: "mash" }],
    }, owner);
    const line = async () => (await admin.from("recipe_ingredients").select("per_bbl_qty").eq("material_id", m.id)).data;
    const before = (await runCommand("get_recipe", { recipeId: recipe.id }, owner)) as { ogPlato: number; abv: number };

    await runCommand("upsert_material", { id: m.id, name, ...bag }, owner);
    expect(await units(m.id)).toEqual({ base_uom: "lb", purchase_uom: "each", purchase_uom_factor: 55, pack_name: "bag" });
    expect(await line()).toEqual([{ per_bbl_qty: 57.5 }]);
    const after = (await runCommand("get_recipe", { recipeId: recipe.id }, owner)) as { ogPlato: number; abv: number };
    expect({ ogPlato: after.ogPlato, abv: after.abv }).toEqual({ ogPlato: before.ogPlato, abv: before.abv });

    // The pack size alone can change again; the base unit still cannot.
    await runCommand("upsert_material", { id: m.id, name, ...bag, purchaseUomFactor: 50 }, owner);
    expect((await units(m.id))?.purchase_uom_factor).toBe(50);
    await expect(runCommand("upsert_material", { id: m.id, name, ...bag, baseUom: "kg" }, owner))
      .rejects.toThrow("material is in use by a recipe: its base unit cannot change");
    expect(await line()).toEqual([{ per_bbl_qty: 57.5 }]);
  });

  it("each use locks the base unit; only a purchase order line or a contract locks the purchase unit and its factor", async () => {
    const vendor = (await runCommand("upsert_vendor", { name: "Unit Lock Supply" }, owner)) as { id: string };
    const from = await seedLocation(b.id, { name: "Unit lock A" });
    const to = await seedLocation(b.id, { name: "Unit lock B" });
    const batch = (await runCommand("schedule_batch", { plannedOn: "2027-01-15", plannedBbl: 10 }, owner)) as { id: string };
    // [use, what the refusal calls it, counts in purchase units, how the material comes to be used]
    const uses: [string, string, boolean, (materialId: string) => Promise<unknown>][] = [
      ["bom", "a format's packaging materials", false, async (materialId) => {
        const format = (await runCommand("upsert_format", { name: "Unit lock case", basis: "packaged" }, owner)) as { id: string };
        return runCommand("replace_format_bom", { formatId: format.id, lines: [{ materialId, qtyPerUnit: 1 }] }, owner);
      }],
      ["po", "a purchase order", true, (materialId) => runCommand("create_purchase_order", { vendorId: vendor.id, lines: [{ materialId, qtyOrdered: 10 }] }, owner)],
      ["contract", "a contract", true, (materialId) => runCommand("upsert_material_contract", { vendorId: vendor.id, materialId, qtyCommitted: 100 }, owner)],
      ["transfer", "a transfer", false, (materialId) => runCommand("create_stock_transfer", {
        fromLocationId: from.id, toLocationId: to.id, lines: [{ materialId, qty: 5, fromBinId: from.binId, toBinId: to.binId }],
      }, owner)],
      ["stock", "stock movements", false, (materialId) => seedMovement(b.id, { materialId, locationId: from.id, binId: from.binId, qty: 110, createdBy: owner.userId })],
      ["pull", "a brew prep pull", false, (materialId) => runCommand("save_batch_pulls", {
        batchId: batch.id, vesselId: null, lines: [{ materialId, locationId: from.id, binId: from.binId, qty: 5 }],
      }, owner)],
    ];
    for (const [use, usedBy, purchaseUnits, reference] of uses) {
      const name = `Unit lock ${use}`;
      const m = (await runCommand("upsert_material", { name, ...lb }, owner)) as { id: string };
      await reference(m.id);
      await refusesBaseUnitChange(m.id, name, usedBy);
      if (purchaseUnits) {
        // Its quantity is counted in purchase units: neither the unit nor the size of one may move under it.
        await expect(runCommand("upsert_material", { id: m.id, name, ...bag }, owner)).rejects.toThrow(`material is in use by ${usedBy}: ${PURCHASE_LOCKED}`);
        await expect(runCommand("upsert_material", { id: m.id, name, ...lb, purchaseUomFactor: 55 }, owner)).rejects.toThrow(`material is in use by ${usedBy}: ${PURCHASE_LOCKED}`);
        await expect(runCommand("upsert_material", { id: m.id, name, ...lb, purchaseUom: "each" }, owner)).rejects.toThrow(`material is in use by ${usedBy}: ${PURCHASE_LOCKED}`);
        expect(await units(m.id)).toEqual({ base_uom: "lb", purchase_uom: "lb", purchase_uom_factor: 1, pack_name: null });
      } else {
        await runCommand("upsert_material", { id: m.id, name, ...bag }, owner);
        expect(await units(m.id)).toEqual({ base_uom: "lb", purchase_uom: "each", purchase_uom_factor: 55, pack_name: "bag" });
      }
      // A change that leaves the units alone still saves.
      const renamed = (await runCommand("upsert_material", { id: m.id, name: `${name} (renamed)`, baseUom: "lb", category: "malt", purchaseUom: purchaseUnits ? "lb" : "each" }, owner)) as { name: string };
      expect(renamed.name).toBe(`${name} (renamed)`);
    }
  });

  it("stock keeps its base-unit amount and cost when the material takes a pack", async () => {
    const wh = await seedLocation(b.id, { name: "Pack in use room" });
    const name = "Pack in use stock";
    const m = (await runCommand("upsert_material", { name, ...lb }, owner)) as { id: string };
    await seedMovement(b.id, { materialId: m.id, locationId: wh.id, binId: wh.binId, qty: 220, unitCostCents: 80, createdBy: owner.userId });
    const stock = async () => ({
      onHand: await runCommand("get_material_on_hand", { materialId: m.id }, owner),
      movements: (await admin.from("material_movements").select("qty, unit_cost_cents").eq("material_id", m.id)).data,
    });
    const before = await stock();
    expect(before.movements).toEqual([{ qty: 220, unit_cost_cents: 80 }]);
    await runCommand("upsert_material", { id: m.id, name, ...bag }, owner);
    expect(await stock()).toEqual(before);
  });

  it("the refusal names every purchase-unit use", async () => {
    const vendor = (await runCommand("upsert_vendor", { name: "Unit Lock Both" }, owner)) as { id: string };
    const name = "Unit lock po and contract";
    const m = (await runCommand("upsert_material", { name, ...lb }, owner)) as { id: string };
    await runCommand("upsert_material_contract", { vendorId: vendor.id, materialId: m.id, qtyCommitted: 100 }, owner);
    await runCommand("create_purchase_order", { vendorId: vendor.id, lines: [{ materialId: m.id, qtyOrdered: 10 }] }, owner);
    await expect(runCommand("upsert_material", { id: m.id, name, ...bag }, owner))
      .rejects.toThrow(`material is in use by a purchase order, a contract: ${PURCHASE_LOCKED}`);
  });

  it("a material nothing references can still change units", async () => {
    const m = (await runCommand("upsert_material", { name: "Unit lock unused", ...lb }, owner)) as { id: string };
    const edited = (await runCommand("upsert_material", { id: m.id, name: "Unit lock unused", ...kg }, owner)) as { base_uom: string };
    expect(edited.base_uom).toBe("kg");
  });
});

describe("planning: draft purchase orders from material gaps", () => {
  async function shortageFixture(onHand: number, onOrder = 0) {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id, "admin");
    const vendor = await runCommand("upsert_vendor", { name: "Shortage date supplier", leadTimeDays: 10 }, owner) as { id: string };
    const material = await runCommand("upsert_material", {
      name: "Shortage date malt", category: "malt", baseUom: "lb", purchaseUom: "each", purchaseUomFactor: 50, defaultVendorId: vendor.id,
    }, owner) as { id: string };
    const recipe = await runCommand("create_recipe", { name: "Shortage date ale" }, owner) as { id: string };
    const version = await runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [{ materialId: material.id, perBblQty: 50, stage: "mash" }],
    }, owner) as { id: string };
    const location = await seedLocation(brewery.id);
    if (onHand > 0) await seedMovement(brewery.id, { materialId: material.id, locationId: location.id, binId: location.binId, qty: onHand, createdBy: owner.userId });
    if (onOrder > 0) {
      const po = await runCommand("create_purchase_order", { vendorId: vendor.id, lines: [{ materialId: material.id, qtyOrdered: onOrder / 50 }] }, owner) as { id: string };
      await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, owner);
    }
    const day = (offset: number) => sql(`select ((now() at time zone 'America/New_York')::date + ${offset})::text`, true)[0];
    const schedule = (offset: number, barrels: number) => runCommand("schedule_batch", { recipeVersionId: version.id, plannedOn: day(offset), plannedBbl: barrels }, owner) as Promise<{ id: string }>;
    const requirement = async () => {
      const rows = await runCommand("get_material_requirements", {}, owner) as {
        material_id: string; required: number; projected: number; on_hand: number; on_order: number; short: number;
        purchase_units_short: number; needed_by: string | null; buy_by: string | null; out_of_reach: boolean;
      }[];
      return rows.find(row => row.material_id === material.id)!;
    };
    return { owner, material, location, day, schedule, requirement };
  }

  it.each([
    { name: "stock covers a near batch and the far shortage drafts", near: 3, stock: 5000, ordered: 0 },
    { name: "a covered past batch does not make the far shortage overdue", near: -30, stock: 5000, ordered: 0 },
    { name: "supply exactly covering the near batch dates the shortage from the far batch", near: 3, stock: 500, ordered: 0 },
    { name: "sent purchase orders help cover the near batch before dating the shortage", near: 3, stock: 100, ordered: 400 },
  ])("$name", async ({ near, stock, ordered }) => {
    const f = await shortageFixture(stock, ordered);
    await f.schedule(near, 10);
    await f.schedule(90, 120);
    const short = 6500 - stock - ordered;
    expect(await f.requirement()).toMatchObject({
      required: 6500, projected: 0, on_hand: stock, on_order: ordered, short, purchase_units_short: short / 50,
      needed_by: f.day(90), buy_by: sql(`select public.add_business_days('${f.day(90)}', -10)`, true)[0], out_of_reach: false,
    });
    const drafted = await runCommand("draft_purchase_order_from_requirements", { materialIds: [f.material.id] }, f.owner) as { purchaseOrderIds: string[]; skipped: unknown[] };
    expect(drafted.skipped).toEqual([]);
    expect(drafted.purchaseOrderIds).toHaveLength(1);
    expect(await runCommand("get_purchase_order", { poId: drafted.purchaseOrderIds[0] }, f.owner)).toMatchObject({
      lines: [{ material_id: f.material.id, qty_ordered: short / 50 }],
    });
  });

  it("an uncovered near batch stays out of reach and is skipped", async () => {
    const f = await shortageFixture(499);
    await f.schedule(3, 10);
    await f.schedule(90, 120);
    expect(await f.requirement()).toMatchObject({ required: 6500, short: 6001, needed_by: f.day(3), out_of_reach: true, purchase_units_short: 121 });
    expect(await runCommand("draft_purchase_order_from_requirements", { materialIds: [f.material.id] }, f.owner)).toEqual({
      purchaseOrderIds: [], skipped: [{ materialId: f.material.id, reason: "out_of_reach" }],
    });
  });

  it("packaging dates use the first uncovered run and keep counted rounding per line", async () => {
    const f = await shortageFixture(0);
    const material = await runCommand("upsert_material", {
      name: "Shortage date carriers", category: "packaging", baseUom: "each", purchaseUom: "each",
    }, f.owner) as { id: string };
    const catalog = await seedCatalog(f.owner.breweryId);
    await runCommand("replace_format_bom", { formatId: catalog.formatId, lines: [{ materialId: material.id, qtyPerUnit: 0.25 }] }, f.owner);
    await seedMovement(f.owner.breweryId, { materialId: material.id, locationId: f.location.id, binId: f.location.binId, qty: 2, createdBy: f.owner.userId });
    // Two same-day lines each round 0.25 up to one. Supply covers that whole day.
    for (const [offset, units] of [[3, 1], [3, 1], [90, 5]]) {
      await runCommand("schedule_packaging_run", {
        brandId: catalog.brandId, plannedOn: f.day(offset), outputs: [{ skuId: catalog.skuId, qtyPlanned: units }],
      }, f.owner);
    }
    expect((await f.owner.db.from("material_requirements").select("*").eq("material_id", material.id).single().throwOnError()).data).toMatchObject({
      required: 4, projected: 0, on_hand: 2, short: 2, purchase_units_short: 2, needed_by: f.day(90),
    });
  });

  it("a material with no shortage keeps its first need date", async () => {
    const f = await shortageFixture(6500);
    await f.schedule(3, 10);
    await f.schedule(90, 120);
    expect(await f.requirement()).toMatchObject({ required: 6500, short: 0, purchase_units_short: 0, needed_by: f.day(3) });
  });

  it("ingredients pending alone have no needed-by date and still draft; pending use takes supply before future work", async () => {
    const f = await shortageFixture(100);
    const batch = await f.schedule(-30, 10);
    const vessel = await runCommand("upsert_vessel", { name: "Pending date FV", kind: "fermenter", capacityBbl: 20 }, f.owner) as { id: string };
    await runCommand("record_brew_day", { batchId: batch.id, vesselId: vessel.id, brewedOn: f.day(-30), initialBbl: 10, ingredientsPending: true }, f.owner);
    expect(await f.requirement()).toMatchObject({ required: 500, short: 400, needed_by: null, buy_by: null, out_of_reach: false });
    expect(await runCommand("draft_purchase_order_from_requirements", { materialIds: [f.material.id] }, f.owner)).toMatchObject({
      purchaseOrderIds: [expect.any(String)], skipped: [],
    });

    // Cover the pending turn and the near batch exactly; only the far batch runs short.
    await seedMovement(f.owner.breweryId, { materialId: f.material.id, locationId: f.location.id, binId: f.location.binId, qty: 900, createdBy: f.owner.userId });
    await f.schedule(3, 10);
    await f.schedule(90, 120);
    expect(await f.requirement()).toMatchObject({
      required: 7000, on_hand: 1000, short: 6000, needed_by: f.day(90), out_of_reach: false,
    });
  });

  it("one draft per resolved vendor, gap rounded up to the purchase unit; a material with no vendor is skipped", async () => {
    // Dates well ahead of either UTC or the brewery day, so buy-by stays in reach.
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const brewer = await makeStaffCtx(b.id, "admin");
    const cm = (await runCommand("upsert_vendor", { name: "Fieldstone Malt Group", leadTimeDays: 5 }, ctx)) as { id: string };
    const pale = (await runCommand("upsert_material", { name: "Pale malt", category: "malt", baseUom: "lb", purchaseUom: "each", purchaseUomFactor: 55, defaultVendorId: cm.id }, ctx)) as { id: string };
    const wheat = (await runCommand("upsert_material", { name: "Wheat malt", category: "malt", baseUom: "lb", purchaseUom: "each", purchaseUomFactor: 55, defaultVendorId: cm.id }, ctx)) as { id: string };
    // One each is left on contract, so the draft splits wheat into a contracted line and an open one.
    await runCommand("upsert_material_contract", { vendorId: cm.id, materialId: wheat.id, qtyCommitted: 1 }, ctx);
    const orphan = (await runCommand("upsert_material", { name: "Mystery yeast", category: "yeast", baseUom: "each", purchaseUom: "each" }, ctx)) as { id: string };
    // 90 business days out on a need 30 days away: buy-by is already past, so it is out of reach.
    const slow = (await runCommand("upsert_vendor", { name: "Slow Boat Rice", leadTimeDays: 90 }, ctx)) as { id: string };
    const hulls = (await runCommand("upsert_material", { name: "Slow-boat rice hulls", category: "adjunct", baseUom: "lb", purchaseUom: "lb", defaultVendorId: slow.id }, ctx)) as { id: string };

    // A 10 bbl unbrewed batch needs 600 lb pale, 100 lb wheat, 2 yeast; 130 lb pale is on hand.
    const recipe = (await runCommand("create_recipe", { name: "Wheat Ale" }, brewer)) as { id: string };
    const version = (await runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [
        { materialId: pale.id, perBblQty: 60, stage: "mash" },
        { materialId: wheat.id, perBblQty: 10, stage: "mash" },
        { materialId: orphan.id, perBblQty: 0.2, stage: "fermentation" },
        { materialId: hulls.id, perBblQty: 1, stage: "mash" },
      ],
    }, brewer)) as { id: string };
    await runCommand("schedule_batch", { recipeVersionId: version.id, plannedOn: day(30), plannedBbl: 10 }, brewer);
    const wh = await seedLocation(b.id, { name: "Grain room" });
    await seedMovement(b.id, { materialId: pale.id, locationId: wh.id, binId: wh.binId, qty: 130, createdBy: ctx.userId });

    const reqs = (await runCommand("get_material_requirements", {}, ctx)) as {
      material_id: string; required: number; on_hand: number; on_order: number; short: number; needed_by: string;
      vendor_id: string | null; vendor_name: string | null; lead_time_days: number | null; contract_id: string | null; purchase_units_short: number;
      buy_by: string | null; out_of_reach: boolean;
    }[];
    // buy_by's date is pinned by the add_business_days fixture test and the Wednesday test below, not derived here.
    expect(reqs.find((r) => r.material_id === pale.id)).toMatchObject({ required: 600, on_hand: 130, on_order: 0, short: 470, needed_by: day(30), vendor_id: cm.id, vendor_name: "Fieldstone Malt Group", lead_time_days: 5, purchase_units_short: 9, out_of_reach: false });
    expect(reqs.find((r) => r.material_id === orphan.id)).toMatchObject({ short: 2, vendor_id: null, buy_by: null, out_of_reach: false });
    expect(reqs.find((r) => r.material_id === hulls.id)).toMatchObject({ vendor_id: slow.id, out_of_reach: true });

    // Out of reach and no vendor are both reported, never drafted (the RPC owns the rule, not the page).
    const drafted = (await runCommand("draft_purchase_order_from_requirements", { materialIds: [pale.id, wheat.id, orphan.id, hulls.id] }, ctx)) as {
      purchaseOrderIds: string[]; skipped: { materialId: string; reason: string }[];
    };
    expect(drafted.purchaseOrderIds).toHaveLength(1);
    expect(drafted.skipped.sort((x, y) => x.reason.localeCompare(y.reason))).toEqual([{ materialId: orphan.id, reason: "no_vendor" }, { materialId: hulls.id, reason: "out_of_reach" }]);
    const po = (await runCommand("get_purchase_order", { poId: drafted.purchaseOrderIds[0] }, ctx)) as { status: string; vendor_id: string; lines: { material_id: string; qty_ordered: number }[] };
    expect(po).toMatchObject({ status: "draft", vendor_id: cm.id });
    expect(po.lines.map((l) => [l.material_id, l.qty_ordered]).sort()).toEqual([[pale.id, 9], [wheat.id, 1], [wheat.id, 1]].sort());

    // The draft is not yet supply (only a sent PO is on order), so the gap stands until it is marked sent.
    type Drafted = { material_id: string; on_order: number; short: number; drafts: { poId: string; poNumber: string; qty: number }[] };
    const again = (await runCommand("get_material_requirements", {}, ctx)) as Drafted[];
    expect(again.find((r) => r.material_id === pale.id)!.on_order).toBe(0);
    // The gap names the draft instead, so Planning does not offer it a second time.
    const poNumber = poNo((await admin.from("purchase_orders").select("po_no").eq("id", drafted.purchaseOrderIds[0]).single()).data!.po_no);
    expect(again.find((r) => r.material_id === pale.id)).toMatchObject({ short: 470, drafts: [{ poId: drafted.purchaseOrderIds[0], poNumber, qty: 9 }] });
    expect(again.find((r) => r.material_id === wheat.id)!.drafts).toEqual([{ poId: drafted.purchaseOrderIds[0], poNumber, qty: 2 }]);
    expect(again.find((r) => r.material_id === orphan.id)!.drafts).toEqual([]);

    // #759: Planning shows only gaps; shortOnly asks Postgres for them instead of the page filtering.
    // Wheat fully covered: a requirement row with nothing short.
    await seedMovement(b.id, { materialId: wheat.id, locationId: wh.id, binId: wh.binId, qty: 100, createdBy: ctx.userId });
    const all = (await runCommand("get_material_requirements", {}, ctx)) as { material_id: string; short: number }[];
    expect(all.find((r) => r.material_id === wheat.id)).toMatchObject({ short: 0 });
    const gaps = (await runCommand("get_material_requirements", { shortOnly: true }, ctx)) as { material_id: string; short: number }[];
    expect(gaps.map((g) => g.material_id).sort()).toEqual(all.filter((r) => r.short > 0).map((r) => r.material_id).sort());
    expect(gaps.map((g) => g.material_id)).not.toContain(wheat.id);

    // A cancelled draft no longer holds the gap.
    await runCommand("cancel_purchase_order", { poId: drafted.purchaseOrderIds[0], reason: "Ordered twice" }, ctx);
    const cancelled = (await runCommand("get_material_requirements", { shortOnly: true }, ctx)) as Drafted[];
    expect(cancelled.find((r) => r.material_id === pale.id)!.drafts).toEqual([]);
  });

  /** A brewery planning one batch 90 days out, with one material and its default vendor. */
  async function plannedBatch({ perBblQty, plannedBbl, factor = 1, onHand = 0, leadTimeDays, basis }: { perBblQty: number; plannedBbl: number; factor?: number; onHand?: number; leadTimeDays?: number; basis?: { qty: number; bbl: number } }) {
    const own = await makeStaffCtx((await makeBrewery()).id, "admin");
    const vendor = await runCommand("upsert_vendor", { name: "Planned supplier", leadTimeDays }, own) as { id: string };
    const material = await runCommand("upsert_material", { name: "Planned malt", category: "malt", baseUom: "lb", purchaseUom: "each", purchaseUomFactor: factor, defaultVendorId: vendor.id }, own) as { id: string };
    const recipe = await runCommand("create_recipe", { name: "Planned ale" }, own) as { id: string };
    const version = await runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      process: { batchBbl: basis?.bbl },
      ingredients: [{ materialId: material.id, perBblQty, basis, stage: "mash" }],
    }, own) as { id: string };
    const day = (offset: number) => sql(`select private.brewery_today('${own.breweryId}') + ${offset}`, true)[0];
    const batch = await runCommand("schedule_batch", { recipeVersionId: version.id, plannedOn: day(90), plannedBbl }, own) as { id: string };
    const location = await seedLocation(own.breweryId);
    if (onHand) await seedMovement(own.breweryId, { materialId: material.id, locationId: location.id, binId: location.binId, qty: onHand, createdBy: own.userId });
    const requirement = async (shortOnly = false) => (await runCommand("get_material_requirements", { shortOnly }, own) as { material_id: string }[]).find(row => row.material_id === material.id);
    /** Each drafted line as [purchase units, unit cost in cents, contract]. */
    const draft = async () => {
      const { purchaseOrderIds } = await runCommand("draft_purchase_order_from_requirements", { materialIds: [material.id] }, own) as { purchaseOrderIds: string[] };
      const orders = await admin.from("purchase_orders").select("vendor_id, expected_on, purchase_order_lines(qty_ordered, unit_cost_cents, contract_id)").in("id", purchaseOrderIds).throwOnError();
      return orders.data!.map(order => ({
        vendorId: order.vendor_id, expectedOn: order.expected_on,
        lines: order.purchase_order_lines.map(line => [line.qty_ordered, line.unit_cost_cents, line.contract_id]).sort((a, z) => Number(a[1] ?? Infinity) - Number(z[1] ?? Infinity)),
      }));
    };
    return { own, vendor, material, recipe, batch, location, day, requirement, draft };
  }

  const tenBags = { perBblQty: 3.666667, plannedBbl: 150, factor: 55, basis: { qty: 550, bbl: 150 } };
  it.each([[0, 10], [550, 0], [549, 1], [549.9999, 1]])("drafts only missing bags at 150 bbl with %s lb on hand", async (onHand, bags) => {
    const f = await plannedBatch({ ...tenBags, onHand });
    expect(await runCommand("get_recipe", { recipeId: f.recipe.id }, f.own)).toMatchObject({ ingredients: [{ basis: tenBags.basis }] });
    expect(await f.requirement()).toMatchObject({ required: 550, purchase_units_short: bags });
    expect((await f.draft()).flatMap(order => order.lines)).toEqual(bags ? [[bags, null, null]] : []);
  });

  it.each([[150, 550], [100, 366.6667], [151, 553.6667]])("carries the plan through prep, pending and reconciliation at %s bbl", async (plannedBbl, qty) => {
    const f = await plannedBatch({ ...tenBags, plannedBbl, onHand: qty });
    expect(await f.requirement()).toMatchObject({ required: qty, short: 0 });
    const { plan, sources } = await runCommand("get_brew_day_plan", { batchId: f.batch.id }, f.own) as { plan: BrewPlan; sources: BrewMaterialSource[] };
    expect(brewIngredients(plan, [], sources, plannedBbl)[0].plan).toBe(qty);
    const vessel = await runCommand("upsert_vessel", { name: "FV", kind: "fermenter", capacityBbl: 200 }, f.own) as { id: string };
    const { record } = await runCommand("record_brew_day", { batchId: f.batch.id, vesselId: vessel.id, brewedOn: f.day(0), initialBbl: plannedBbl, ingredientsPending: true }, f.own) as { record: { id: string; plan_snapshot: BrewPlan } };
    expect(await f.requirement()).toMatchObject({ required: qty, short: 0 });
    const [line] = brewPlanActuals(record.plan_snapshot, plannedBbl, sources);
    expect(Number(line.qty)).toBe(qty);
    await runCommand("correct_brew_record", { recordId: record.id, reason: "Confirmed malt", initialBbl: plannedBbl, actuals: [
      { materialId: f.material.id, recipeIngredientId: line.recipeIngredientId, stage: line.stage, locationId: f.location.id, binId: f.location.binId, qty: Number(line.qty) },
    ] }, f.own);
    const used = await admin.from("material_movements").select("qty").eq("material_id", f.material.id).eq("type", "consumption").throwOnError();
    expect(used.data).toEqual([{ qty: -qty }]);
    expect(await f.requirement(true)).toBeUndefined();
  });

  it("keeps an intentional extra tick even when the six-place rate is unchanged", async () => {
    const f = await plannedBatch({ ...tenBags, basis: { qty: 550.0001, bbl: 150 }, onHand: 550 });
    expect(await f.requirement()).toMatchObject({ required: 550.0001, short: 0.0001, purchase_units_short: 1 });
  });

  // 2 bags of 55 lb in a 30 bbl recipe is stored as 3.666667 lb per bbl (#2700).
  const TWO_BAGS = { perBblQty: 3.666667, plannedBbl: 30, factor: 55 };
  it("needs exactly the whole bags a recipe uses, as brew day asks for them", async () => {
    const stocked = await plannedBatch({ ...TWO_BAGS, onHand: 110 });
    expect(await stocked.requirement()).toMatchObject({ required: 110, short: 0, purchase_units_short: 0 });
    expect(await stocked.requirement(true)).toBeUndefined();
    expect(await stocked.draft()).toEqual([]);

    const empty = await plannedBatch(TWO_BAGS);
    expect(await empty.requirement(true)).toMatchObject({ required: 110, short: 110, purchase_units_short: 2 });
    expect((await empty.draft())[0].lines).toEqual([[2, null, null]]);

    // A real shortage, however small, still takes a whole bag.
    expect(await (await plannedBatch({ ...TWO_BAGS, onHand: 109 })).requirement(true)).toMatchObject({ short: 1, purchase_units_short: 1 });
    expect(await (await plannedBatch({ ...TWO_BAGS, onHand: 109.9999 })).requirement(true)).toMatchObject({ short: 0.0001, purchase_units_short: 1 });
  });

  it("counts a turn with ingredients pending at the same whole bags", async () => {
    const f = await plannedBatch(TWO_BAGS);
    const vessel = await runCommand("upsert_vessel", { name: "Pending FV", kind: "fermenter", capacityBbl: 40 }, f.own) as { id: string };
    await runCommand("record_brew_day", { batchId: f.batch.id, vesselId: vessel.id, brewedOn: f.day(0), initialBbl: 30, ingredientsPending: true }, f.own);
    expect(await f.requirement()).toMatchObject({ required: 110, purchase_units_short: 2 });
  });

  it("draws the vendor's contracts soonest to end first, each at its own price, then orders the rest with neither", async () => {
    const f = await plannedBatch({ perBblQty: 20, plannedBbl: 1 });
    const contract = async (qtyCommitted: number, unitCostCents: number, more: { vendorId?: string; startsOn?: string; endsOn?: string } = {}) =>
      (await runCommand("upsert_material_contract", { vendorId: f.vendor.id, materialId: f.material.id, qtyCommitted, unitCostCents, ...more }, f.own) as { id: string }).id;
    // None of these may be drawn: under one purchase unit left, ended, not started, and another vendor's (which ends later).
    const other = await runCommand("upsert_vendor", { name: "Other supplier" }, f.own) as { id: string };
    await contract(0.5, 100, { vendorId: other.id, endsOn: f.day(5) });
    await contract(0.5, 200, { endsOn: f.day(10) });
    await contract(50, 300, { endsOn: f.day(-10) });
    await contract(50, 400, { startsOn: f.day(10) });
    await contract(50, 500, { vendorId: other.id });
    const old = await contract(5, 3000, { endsOn: f.day(30) });
    const next = await contract(8.5, 3500, { endsOn: f.day(300) });
    expect(await f.requirement()).toMatchObject({ vendor_id: f.vendor.id, contract_id: old });
    expect(await f.draft()).toEqual([expect.objectContaining({ vendorId: f.vendor.id, lines: [[5, 3000, old], [8, 3500, next], [7, null, null]] })]);

    // With room on the next contract, nothing is left without a price.
    await runCommand("upsert_material_contract", { id: next, vendorId: f.vendor.id, materialId: f.material.id, qtyCommitted: 1000, unitCostCents: 3500, endsOn: f.day(300) }, f.own);
    expect((await f.draft())[0].lines).toEqual([[5, 3000, old], [15, 3500, next]]);
  });

  it("expects the order on today plus the vendor's lead time, or on no date without one", async () => {
    const dated = await plannedBatch({ perBblQty: 1, plannedBbl: 10, leadTimeDays: 10 });
    const [{ expectedOn }] = await dated.draft();
    expect(expectedOn).toBe(expectedFromLeadTime(dated.day(0), 10));
    expect((await (await plannedBatch({ perBblQty: 1, plannedBbl: 10 })).draft())[0].expectedOn).toBeNull();
  });
});

describe("observed vendor lead time", () => {
  it("excludes a PO with any receipt before sending before selecting the latest ten, but keeps early arrivals and source history", async () => {
    const brewery = await makeBrewery();
    const own = await makeStaffCtx(brewery.id, "warehouse");
    const vendor = await runCommand("upsert_vendor", { name: "Lead time evidence" }, own) as { id: string };
    // Eleven eligible orders plus two newer discrepancies. One discrepancy
    // finishes after sending but its first receipt still predates the order.
    sql(`with orders as (
      insert into purchase_orders(brewery_id,vendor_id,status,ordered_on,expected_on,sent_via,created_by)
      select '${brewery.id}','${vendor.id}','received',current_date-n,current_date-n+3,'external','${own.userId}'
        from generate_series(10,20) n
      returning id,ordered_on
    ) insert into receipts(brewery_id,po_id,received_on,received_by)
      select '${brewery.id}',id,ordered_on+2,'${own.userId}' from orders;
    with orders as (
      insert into purchase_orders(brewery_id,vendor_id,status,ordered_on,sent_via,created_by)
      select '${brewery.id}','${vendor.id}','received',current_date-n,'external','${own.userId}'
        from generate_series(0,1) n
      returning id,ordered_on
    ) insert into receipts(brewery_id,po_id,received_on,received_by)
      select '${brewery.id}',id,ordered_on-1,'${own.userId}' from orders;
    insert into receipts(brewery_id,po_id,received_on,received_by)
      select brewery_id,id,ordered_on+10,'${own.userId}' from purchase_orders
      where brewery_id='${brewery.id}' and vendor_id='${vendor.id}' and ordered_on=current_date;`);
    const [row] = await runCommand("list_vendors_and_contracts", { vendorId: vendor.id }, own) as {
      observed: { n: number; avg_lead_days: number; avg_first_lead_days: number; avg_late_days: number }[];
      lead_time_evidence: { ordered_on: string; receipts: { received_on: string }[] }[];
    }[];
    expect(row.observed).toEqual([{ sent_via: "external", n: 10, avg_lead_days: 2, avg_first_lead_days: 2, avg_late_days: -1 }]);
    expect(row.lead_time_evidence.filter(po => po.receipts.some(receipt => receipt.received_on < po.ordered_on))).toHaveLength(2);
    expect(row).toMatchObject({ receipt_date_discrepancy: true });
    const listed = await runCommand("list_vendors_and_contracts", {}, own) as { id: string; receipt_date_discrepancy: boolean }[];
    expect(listed.find(v => v.id === vendor.id)?.receipt_date_discrepancy).toBe(true);
    expect(await runCommand("list_vendors_and_contracts", { vendorId: vendor.id }, ctx)).toEqual([]);
  });
});

describe("lead time counts business days", () => {
  it("add_business_days matches every shared case", () => {
    for (const c of BUSINESS_DAY_CASES) {
      expect(sql(`select public.add_business_days('${c.from}', ${c.days})`)[0], `${c.from} ${c.days}`).toBe(c.expected);
    }
  });

  it("buy_by is lead time business days before the need; a null lead time has no buy_by", async () => {
    // A Wednesday at least two weeks out (UTC, like current_date): five business days back is the Wednesday before.
    const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const soon = new Date(Date.now() + 14 * 86_400_000);
    const wednesday = soon.getTime() + ((3 - soon.getUTCDay() + 7) % 7) * 86_400_000;
    const brewer = await makeStaffCtx(b.id, "admin");
    const fiveDay = (await runCommand("upsert_vendor", { name: "Weekday Labels", leadTimeDays: 5 }, ctx)) as { id: string };
    const unset = (await runCommand("upsert_vendor", { name: "Undated Supply" }, ctx)) as { id: string };
    const labels = (await runCommand("upsert_material", { name: "Business-day adjunct", category: "adjunct", baseUom: "lb", purchaseUom: "lb", defaultVendorId: fiveDay.id }, ctx)) as { id: string };
    const undated = (await runCommand("upsert_material", { name: "Undated adjunct", category: "adjunct", baseUom: "lb", purchaseUom: "lb", defaultVendorId: unset.id }, ctx)) as { id: string };
    const recipe = (await runCommand("create_recipe", { name: "Business Day Ale" }, brewer)) as { id: string };
    const version = (await runCommand("create_recipe_version", {
      recipeId: recipe.id, mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }], brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      ingredients: [{ materialId: labels.id, perBblQty: 1, stage: "mash" }, { materialId: undated.id, perBblQty: 1, stage: "mash" }],
    }, brewer)) as { id: string };
    await runCommand("schedule_batch", { recipeVersionId: version.id, plannedOn: date(wednesday), plannedBbl: 10 }, brewer);

    const reqs = (await runCommand("get_material_requirements", {}, ctx)) as { material_id: string; needed_by: string; buy_by: string | null; out_of_reach: boolean }[];
    expect(reqs.find((r) => r.material_id === labels.id)).toMatchObject({ needed_by: date(wednesday), buy_by: date(wednesday - 7 * 86_400_000), out_of_reach: false });
    expect(reqs.find((r) => r.material_id === undated.id)).toMatchObject({ needed_by: date(wednesday), buy_by: null, out_of_reach: false });
  });
});

describe("material cycle count", () => {
  async function recordCount(input: { locationId: string; binId: string; lines: { materialId: string; qty: number }[] }) {
    const plan = await runCommand("get_material_count_preview", input, ctx) as { revision: string };
    return runCommand("record_material_count", { ...input, revision: plan.revision }, ctx);
  }
  it("equal count writes only the header; a shortage posts one negative count_adjustment", async () => {
    const wh = await seedLocation(b.id, { name: "Packaging store" });
    const cans = (await runCommand("upsert_material", { name: "Cans 16 oz", category: "packaging", baseUom: "each", purchaseUom: "each" }, ctx)) as { id: string };
    await seedMovement(b.id, { materialId: cans.id, locationId: wh.id, binId: wh.binId, qty: 3100, createdBy: ctx.userId });

    const same = (await recordCount({ locationId: wh.id, binId: wh.binId, lines: [{ materialId: cans.id, qty: 3100 }] })) as { id: string; lines: { material_id: string; qty_expected: number; qty_counted: number; movement_ids: string[] }[] };
    expect(same.lines).toEqual([{ material_id: cans.id, qty_expected: 3100, qty_counted: 3100, movement_ids: [] }]);
    expect((await admin.from("material_counts").select("id, location_id, bin_id").eq("id", same.id)).data).toEqual([{ id: same.id, location_id: wh.id, bin_id: wh.binId }]);

    const short = (await recordCount({ locationId: wh.id, binId: wh.binId, lines: [{ materialId: cans.id, qty: 3050 }] })) as { lines: { movement_ids: string[] }[] };
    expect(short.lines[0].movement_ids).toHaveLength(1);
    const moves = await admin.from("material_movements").select("qty, type, lot_id").eq("material_id", cans.id).eq("type", "count_adjustment");
    expect(moves.data).toEqual([{ qty: -50, type: "count_adjustment", lot_id: null }]);
  });

  it("a shortage consumes earliest best-by first and may split across lots; an overage lands on the newest lot", async () => {
    const wh = await seedLocation(b.id, { name: "Hop freezer" });
    const hop = (await runCommand("upsert_material", { name: "Simcoe", category: "hop", baseUom: "lb", purchaseUom: "lb", lotTracked: true }, ctx)) as { id: string };
    const lot = async (code: string, bestBy: string | null, receivedOn: string, qty: number) => {
      const { data } = await admin.from("material_lots").insert({ brewery_id: b.id, material_id: hop.id, lot_code: code, best_by: bestBy, received_on: receivedOn }).select("id").single();
      await seedMovement(b.id, { materialId: hop.id, locationId: wh.id, binId: wh.binId, lotId: data!.id, qty, type: "receipt", createdBy: ctx.userId });
      return data!.id as string;
    };
    const old = await lot("S-24", "2026-12-01", "2026-01-10", 10);   // expires first
    const mid = await lot("S-25", "2027-06-01", "2026-06-10", 20);
    const fresh = await lot("S-26", null, "2026-09-01", 30);        // no best-by: behind those that have one; newest receipt

    // 60 on hand, counted 45: −10 from S-24 (all of it), −5 from S-25.
    const short = (await recordCount({ locationId: wh.id, binId: wh.binId, lines: [{ materialId: hop.id, qty: 45 }] })) as { lines: { movement_ids: string[] }[] };
    expect(short.lines[0].movement_ids).toHaveLength(2);
    const after = await admin.from("material_movements").select("lot_id, qty").eq("material_id", hop.id).eq("type", "count_adjustment").order("qty");
    expect(after.data).toEqual([{ lot_id: old, qty: -10 }, { lot_id: mid, qty: -5 }]);

    // 45 on hand, counted 50: +5 on the newest lot.
    await recordCount({ locationId: wh.id, binId: wh.binId, lines: [{ materialId: hop.id, qty: 50 }] });
    const over = await admin.from("material_movements").select("lot_id, qty").eq("material_id", hop.id).eq("type", "count_adjustment").gt("qty", 0);
    expect(over.data).toEqual([{ lot_id: fresh, qty: 5 }]);
  });
});

// #1586: the vendor page reads one vendor's records through the registered
// lists, so each filter is a query input Postgres applies.
describe("vendor filters for the vendor page (#1586)", () => {
  /** A vendor with one contract and one received PO, in its own brewery's location. */
  async function vendorWithHistory(own: typeof ctx, name: string, wh: { id: string; binId: string }) {
    const vendor = await runCommand("upsert_vendor", { name }, own) as { id: string };
    const material = await runCommand("upsert_material", { name: `${name} malt`, category: "malt", baseUom: "lb", purchaseUom: "lb", defaultVendorId: vendor.id }, own) as { id: string };
    const contract = await runCommand("upsert_material_contract", { vendorId: vendor.id, materialId: material.id, qtyCommitted: 100 }, own) as { id: string };
    const received = await runCommand("create_purchase_order", { vendorId: vendor.id, lines: [{ materialId: material.id, qtyOrdered: 5 }] }, own) as { id: string };
    await runCommand("send_purchase_order", { poId: received.id, sentVia: "external" }, own);
    const detail = await runCommand("get_purchase_order", { poId: received.id }, own) as { ordered_on: string; lines: { id: string }[] };
    // A same-day delivery has zero lead time even when the database and brewery dates differ.
    await runCommand("receive_purchase_order", {
      poId: received.id, locationId: wh.id, binId: wh.binId, receivedOn: detail.ordered_on,
      lines: [{ poLineId: detail.lines[0].id, qtyCounted: 5 }],
    }, own);
    const draft = await runCommand("create_purchase_order", { vendorId: vendor.id, lines: [{ materialId: material.id, qtyOrdered: 2 }] }, own) as { id: string };
    return { vendor, material, contract, received, draft };
  }

  let own: typeof ctx;
  let a: Awaited<ReturnType<typeof vendorWithHistory>>;
  let other: Awaited<ReturnType<typeof vendorWithHistory>>;
  beforeAll(async () => {
    const brewery = await makeBrewery();
    own = await makeStaffCtx(brewery.id, "warehouse");
    const wh = await seedLocation(brewery.id);
    a = await vendorWithHistory(own, "Alpha supply", wh);
    other = await vendorWithHistory(own, "Beta supply", wh);
  });

  it("list_vendors_and_contracts vendorId returns that vendor with only its contracts and observed lead times", async () => {
    const rows = await runCommand("list_vendors_and_contracts", { vendorId: a.vendor.id }, own) as { id: string; contracts: { id: string }[]; observed: { n: number }[]; lead_time_evidence: { id: string; ordered_on: string; receipts: { id: string; received_on: string }[] }[] }[];
    expect(rows.map((v) => v.id)).toEqual([a.vendor.id]);
    expect(rows[0].contracts.map((c) => c.id)).toEqual([a.contract.id]);
    expect(rows[0].observed.map((o) => o.n)).toEqual([1]);
    expect(rows[0].lead_time_evidence.map(order => order.id)).toEqual([a.received.id]);
    expect(rows[0].lead_time_evidence[0].receipts[0].received_on).toBe(rows[0].lead_time_evidence[0].ordered_on);
    const brewer = await makeStaffCtx(own.breweryId, "brewer");
    const [visible] = await runCommand("list_vendors_and_contracts", { vendorId: a.vendor.id }, brewer) as typeof rows;
    expect(visible.lead_time_evidence).toEqual(rows[0].lead_time_evidence);
    expect(await runCommand("list_vendors_and_contracts", { vendorId: a.vendor.id }, ctx)).toEqual([]);
    expect(await runCommand("list_vendors_and_contracts", { vendorId: crypto.randomUUID() }, own)).toEqual([]);
    await expect(runCommand("list_vendors_and_contracts", { vendorId: "not-a-uuid" }, own)).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("keeps a backdated partial receipt separate from the completed-order lead average", async () => {
    const wh = await seedLocation(own.breweryId, { name: "Date evidence warehouse" });
    const history = await vendorWithHistory(own, "Date evidence supply", wh);
    const partial = await runCommand("create_purchase_order", {
      vendorId: history.vendor.id, lines: [{ materialId: history.material.id, qtyOrdered: 5 }],
    }, own) as { id: string };
    await runCommand("send_purchase_order", { poId: partial.id, sentVia: "external" }, own);
    const detail = await runCommand("get_purchase_order", { poId: partial.id }, own) as { ordered_on: string; lines: { id: string }[] };
    const receipt = await runCommand("receive_purchase_order", {
      poId: partial.id, locationId: wh.id, binId: wh.binId, receivedOn: "2000-01-01",
      lines: [{ poLineId: detail.lines[0].id, qtyCounted: 1 }],
    }, own) as { receipt_id: string };
    const [vendor] = await runCommand("list_vendors_and_contracts", { vendorId: history.vendor.id }, own) as {
      observed: { n: number; avg_lead_days: number }[];
      lead_time_evidence: { id: string; status: string; ordered_on: string; receipts: { id: string; received_on: string }[] }[];
    }[];
    expect(vendor.observed).toMatchObject([{ n: 1, avg_lead_days: 0 }]);
    expect(vendor).toMatchObject({ receipt_date_discrepancy: true });
    expect(vendor.lead_time_evidence.find(order => order.id === partial.id)).toMatchObject({
      status: "partially_received", ordered_on: detail.ordered_on,
      receipts: [{ id: receipt.receipt_id, received_on: "2000-01-01" }],
    });
    await runCommand("receive_purchase_order", {
      poId: partial.id, locationId: wh.id, binId: wh.binId, receivedOn: "2000-01-02",
      lines: [{ poLineId: detail.lines[0].id, qtyCounted: 4 }],
    }, own);
    const [completed] = await runCommand("list_vendors_and_contracts", { vendorId: history.vendor.id }, own) as typeof vendor[];
    expect(completed.observed).toMatchObject([{ n: 1, avg_lead_days: 0 }]);
    expect(completed.lead_time_evidence.find(order => order.id === partial.id)).toMatchObject({
      status: "received", receipts: expect.arrayContaining([{ id: receipt.receipt_id, received_on: "2000-01-01" }]),
    });
  });

  it("flags a vendor whose only completed PO has an excluded receipt date on both list and detail", async () => {
    const vendor = await runCommand("upsert_vendor", { name: "Only excluded receipt" }, own) as { id: string };
    const material = await runCommand("upsert_material", {
      name: "Only excluded malt", category: "malt", baseUom: "lb", purchaseUom: "lb",
    }, own) as { id: string };
    const po = await runCommand("create_purchase_order", { vendorId: vendor.id, lines: [{ materialId: material.id, qtyOrdered: 1 }] }, own) as { id: string };
    await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, own);
    const wh = await seedLocation(own.breweryId, { name: "Only excluded receiving" });
    const detail = await runCommand("get_purchase_order", { poId: po.id }, own) as { lines: { id: string }[] };
    await runCommand("receive_purchase_order", {
      poId: po.id, locationId: wh.id, binId: wh.binId, receivedOn: "2000-01-01",
      lines: [{ poLineId: detail.lines[0].id, qtyCounted: 1 }],
    }, own);
    for (const filter of [{}, { vendorId: vendor.id }, { q: "Only excluded" }]) {
      const rows = await runCommand("list_vendors_and_contracts", filter, own) as { id: string; observed: unknown[]; receipt_date_discrepancy: boolean }[];
      expect(rows.find(v => v.id === vendor.id)).toMatchObject({ observed: [], receipt_date_discrepancy: true });
    }
    const brewer = await makeStaffCtx(own.breweryId, "brewer");
    expect(await runCommand("list_vendors_and_contracts", { vendorId: vendor.id }, brewer))
      .toMatchObject([{ observed: [], receipt_date_discrepancy: true }]);
    expect((await runCommand("list_vendors_and_contracts", { vendorId: a.vendor.id }, own) as { receipt_date_discrepancy: boolean }[])[0].receipt_date_discrepancy).toBe(false);
  });

  it("list_purchase_orders vendorId returns only that vendor's orders, open unless includeClosed", async () => {
    const ids = async (input: Record<string, unknown>) => ((await runCommand("list_purchase_orders", input, own)) as { id: string }[]).map((p) => p.id);
    expect(await ids({ vendorId: a.vendor.id })).toEqual([a.draft.id]);
    expect((await ids({ vendorId: a.vendor.id, includeClosed: true })).sort()).toEqual([a.draft.id, a.received.id].sort());
    expect(await ids({ vendorId: other.vendor.id })).toEqual([other.draft.id]);
    const brewer = await makeStaffCtx(own.breweryId, "brewer");
    await expect(runCommand("list_purchase_orders", { vendorId: a.vendor.id }, brewer)).rejects.toMatchObject({ code: "permission_denied" });
  });

  it("list_materials defaultVendorId returns only that vendor's default materials, with inactive ones on request and q combined", async () => {
    await runCommand("upsert_material", { name: "Alpha retired hop", category: "hop", baseUom: "lb", purchaseUom: "lb", defaultVendorId: a.vendor.id, active: false }, own);
    const names = async (input: Record<string, unknown>) => ((await runCommand("list_materials", input, own)) as { name: string }[]).map((m) => m.name);
    expect(await names({ defaultVendorId: a.vendor.id })).toEqual(["Alpha supply malt"]);
    expect(await names({ defaultVendorId: a.vendor.id, includeInactive: true })).toEqual(["Alpha retired hop", "Alpha supply malt"]);
    expect(await names({ defaultVendorId: a.vendor.id, includeInactive: true, q: "hop" })).toEqual(["Alpha retired hop"]);
  });
});
