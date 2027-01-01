import { rawDatabase } from "./raw-database";
import { assert } from "vitest";
// tests/rls-command-boundary.test.ts — live PostgREST proof that staff writes use only role-scoped RPCs.
// Every mutation RPC takes a p_request_id (request ledger); direct calls here mint a fresh one.
import { beforeAll, describe, expect, it } from "vitest";
import { allowFractionalOrders, orderLineBaseline, admin, ins, makeBrewery, makeCustomerUser, makeStaff, makeStaffCtx, seedCatalog, seedLocation, seedCustomer, seedPriceGroup, seedPour, priceSku } from "./helpers"
import { runCommand, type Ctx, type StaffRole } from "../lib/commands/registry";
import "../lib/commands/all";

type StaffCtx = Ctx;

let brewery: { id: string };
let adminCtx: StaffCtx;
let salesCtx: StaffCtx;
let warehouseCtx: StaffCtx;
let brewerCtx: StaffCtx;
let taproomCtx: StaffCtx;
let pricingCtx: StaffCtx;
let formatId: string;
let skuId: string;
let locationId: string;
let binId: string;
let taproomId: string;
let saleChannelId: string;
let posConnectionId: string;
let customerId: string;
let shipToId: string;

beforeAll(async () => {
  brewery = await makeBrewery();
  allowFractionalOrders(brewery.id);
  adminCtx = await makeStaffCtx(brewery.id, "admin");
  salesCtx = await makeStaffCtx(brewery.id, "sales");
  warehouseCtx = await makeStaffCtx(brewery.id, "warehouse");
  brewerCtx = await makeStaffCtx(brewery.id, "brewer");
  taproomCtx = await makeStaffCtx(brewery.id, "taproom");
  pricingCtx = await makeStaffCtx(brewery.id, "pricing_manager");

  const cat = await seedCatalog(brewery.id, { product: "Boundary IPA", sku: "Boundary case" });
  ({ formatId, skuId } = cat);
  ({ id: locationId, binId } = await seedLocation(brewery.id, { name: "Boundary warehouse" }));
  taproomId = (await seedLocation(brewery.id, { name: "Boundary taproom", uses: ["taproom"] })).id;
  ({ customerId, shipToId, saleChannelId } = await seedCustomer(brewery.id, { name: "Boundary customer" }));
  const { data: posConnection, error: posConnectionError } = await admin.from("pos_connections").insert({ brewery_id: brewery.id, merchant_id: `boundary-${crypto.randomUUID()}`, state: "connected" }).select("id").single();
  if (posConnectionError) throw posConnectionError;
  posConnectionId = posConnection.id;
  await priceSku(brewery.id, { saleChannelId, brandId: cat.brandId, formatId, cents: 1200 });
});

describe("staff command database boundary", () => {
  it.each(["sales", "warehouse", "taproom"] as const)("refuses %s at both late-packaging authorization boundaries", async role => {
    const ctx = contexts()[role];
    const occupancyId = crypto.randomUUID(), brandId = crypto.randomUUID();
    const packagedOn = "2026-10-01";
    const outputs = [{ skuId, qtyActual: 1 }];
    const rpcOutputs = [{ sku_id: skuId, qty_actual: 1 }];
    const preview = { occupancyId, brandId, outputs, packagedOn };
    const cases = [
      {
        name: "release_tank_for_packaging",
        input: { occupancyId, emptiedOn: packagedOn, confirmInTankBbl: 1 },
        args: { p_brewery: brewery.id, p_occupancy: occupancyId, p_on: packagedOn, p_confirm_in_tank_bbl: 1, p_request_id: crypto.randomUUID() },
      },
      {
        name: "resolve_pending_packaging",
        input: { occupancyId, emptiedOn: packagedOn, confirmInTankBbl: 1, emptyTankAction: "loss", reason: "No packages" },
        args: { p_brewery: brewery.id, p_occupancy: occupancyId, p_on: packagedOn, p_confirm_in_tank_bbl: 1, p_action: "loss", p_reason: "No packages", p_request_id: crypto.randomUUID() },
      },
      {
        name: "list_late_packaging_sources",
        input: {},
        args: { p_brewery: brewery.id, p_batch: null },
      },
      {
        name: "get_late_packaging_plan",
        input: preview,
        args: { p_brewery: brewery.id, p_occupancy: occupancyId, p_loss: null, p_brand: brandId, p_outputs: rpcOutputs, p_packaged_on: packagedOn },
      },
      {
        name: "record_late_packaging",
        input: { ...preview, locationId, binId, lotCode: "AUTH-CHECK", reason: "Final counts", reviewKey: "reviewed", actuals: [] },
        args: {
          p_brewery: brewery.id, p_occupancy: occupancyId, p_loss: null, p_brand: brandId, p_outputs: rpcOutputs, p_packaged_on: packagedOn,
          p_location: locationId, p_bin: binId, p_lot_code: "AUTH-CHECK", p_best_by: null, p_reason: "Final counts",
          p_review_key: "reviewed", p_actuals: [], p_confirm_loss_bbl: null, p_request_id: crypto.randomUUID(),
        },
      },
    ];
    for (const entry of cases) {
      await expect(runCommand(entry.name, entry.input, ctx)).rejects.toMatchObject({ code: "permission_denied" });
      const result = await rawDatabase(ctx.db).rpc(entry.name, entry.args);
      expect(result.error?.code, entry.name).toBe("42501");
    }
  });

  it("denies raw brand inserts to every staff role", async () => {
    const adminRaw = await adminCtx.db.from("brands")
      .insert({ brewery_id: brewery.id, name: "admin raw brand" });
    const salesRaw = await salesCtx.db.from("brands")
      .insert({ brewery_id: brewery.id, name: "sales raw brand" });
    const warehouseRaw = await warehouseCtx.db.from("brands")
      .insert({ brewery_id: brewery.id, name: "warehouse raw brand" });
    const brewerRaw = await brewerCtx.db.from("brands")
      .insert({ brewery_id: brewery.id, name: "brewer raw brand" });

    expect(adminRaw.error?.code).toBe("42501");
    expect(salesRaw.error?.code).toBe("42501");
    expect(warehouseRaw.error?.code).toBe("42501");
    expect(brewerRaw.error?.code).toBe("42501");
  });

  it("allows sales to create brands only through its RPC and rejects warehouse and brewer", async () => {
    const args = (name: string) => ({ p_request_id: crypto.randomUUID(), p_brewery: brewery.id, p_id: null, p_name: name,
      p_style: null, p_abv: null, p_description: null, p_category: null, p_price_group: null, p_hops: null });
    const allowed = await salesCtx.db.rpc("upsert_brand", args("sales rpc product"));
    const warehouse = await warehouseCtx.db.rpc("upsert_brand", args("warehouse rpc product"));
    const brewer = await brewerCtx.db.rpc("upsert_brand", args("brewer rpc product"));

    expect(allowed.error).toBeNull();
    expect(allowed.data).toMatchObject({ name: "sales rpc product", brewery_id: brewery.id });
    expect(warehouse.error?.code).toBe("42501");
    expect(brewer.error?.code).toBe("42501");
  });

  it("refuses location and customer creation by Sales alone", async () => {
    const location = await adminCtx.db.rpc("create_location", { p_request_id: crypto.randomUUID(),
      p_brewery: brewery.id, p_name: "admin rpc location", p_uses: ["taproom"],
    });
    const salesLocation = await salesCtx.db.rpc("create_location", { p_request_id: crypto.randomUUID(),
      p_brewery: brewery.id, p_name: "sales rpc location", p_uses: ["taproom"],
    });
    const customer = await salesCtx.db.rpc("upsert_customer", { p_request_id: crypto.randomUUID(),
      p_id: null, p_brewery: brewery.id, p_name: "sales rpc customer", p_type: "retailer", p_state: "PA",
      p_sale_channel: saleChannelId, p_license_no: null, p_payment_terms: null, p_tax_treatment: null,
    });
    const warehouseCustomer = await warehouseCtx.db.rpc("upsert_customer", { p_request_id: crypto.randomUUID(),
      p_id: null, p_brewery: brewery.id, p_name: "warehouse rpc customer", p_type: "retailer", p_state: "PA",
      p_sale_channel: saleChannelId, p_license_no: null, p_payment_terms: null, p_tax_treatment: null,
    });

    expect(location.error).toBeNull();
    expect(salesLocation.error?.code).toBe("42501");
    expect(customer.error?.code).toBe("42501");
    expect(warehouseCustomer.error?.code).toBe("42501");
  });

  it("keeps warehouse movement and sales order lifecycle RPCs role-bound", async () => {
    const movement = await warehouseCtx.db.rpc("record_inventory_movement", { p_request_id: crypto.randomUUID(),
      p_brewery: brewery.id, p_sku: skuId, p_location: locationId, p_bin: binId, p_qty: 100,
      p_type: "opening_balance", p_sale_channel: null, p_dest_state: null, p_note: null,
    });
    const salesMovement = await salesCtx.db.rpc("record_inventory_movement", { p_request_id: crypto.randomUUID(),
      p_brewery: brewery.id, p_sku: skuId, p_location: locationId, p_bin: binId, p_qty: 100,
      p_type: "opening_balance", p_sale_channel: null, p_dest_state: null, p_note: null,
    });
    const order = await salesCtx.db.rpc("create_order", { p_request_id: crypto.randomUUID(),
      p_brewery: brewery.id, p_kind: "wholesale", p_customer: customerId, p_ship_to: shipToId,
      p_from_location: locationId, p_to_location: null, p_requested: null, p_po: null, p_note: null,
      p_lines: [{ sku_id: skuId, qty: 1 }],
    });
    const warehouseOrder = await warehouseCtx.db.rpc("create_order", { p_request_id: crypto.randomUUID(),
      p_brewery: brewery.id, p_kind: "wholesale", p_customer: customerId, p_ship_to: shipToId,
      p_from_location: locationId, p_to_location: null, p_requested: null, p_po: null, p_note: null,
      p_lines: [{ sku_id: skuId, qty: 1 }],
    });

    expect(movement.error).toBeNull();
    expect(salesMovement.error?.code).toBe("42501");
    expect(order.error).toBeNull();
    expect(warehouseOrder.error?.code).toBe("42501");
  });
});

type MatrixInput = { command: Record<string, unknown>; rpc: Record<string, unknown> };
type MatrixCase = {
  command: string;
  rpc: string;
  allowed: StaffRole[];
  input: (role: StaffRole) => Promise<MatrixInput>;
};

const staffRoles: StaffRole[] = ["admin", "sales", "warehouse", "brewer", "taproom", "pricing_manager"];
const contexts = (): Record<StaffRole, StaffCtx> => ({
  admin: adminCtx,
  sales: salesCtx,
  warehouse: warehouseCtx,
  brewer: brewerCtx,
  taproom: taproomCtx,
  pricing_manager: pricingCtx,
});
const unique = (label: string, role: StaffRole) => `${label} ${role} ${crypto.randomUUID().slice(0, 8)}`;
// price_groups is unique on (brewery, position); seedPriceGroup picks the next free one.
const nextPosition = async () => {
  const { data } = await admin.from("price_groups").select("position").eq("brewery_id", brewery.id).order("position", { ascending: false }).limit(1).maybeSingle();
  return (data?.position ?? 0) + 1;
};

async function posMenuFixture(role: StaffRole, configured = false) {
  const location = await seedLocation(brewery.id, { name: unique("matrix pos location", role), uses: ["taproom"] });
  const catalog = await seedCatalog(brewery.id, { product: unique("matrix pos brand", role), sku: unique("matrix pos keg", role), packageType: "keg", bblPerUnit: 0.5, format: unique("Half bbl", role) });
  const poured = { id: await seedPour(brewery.id, { brandId: catalog.brandId, name: unique("Pint", role), ounces: 16 }) };
  const externalLocation = unique("L", role);
  const { error: locationError } = await admin.from("pos_locations").insert({ brewery_id: brewery.id, connection_id: posConnectionId, external_location_id: externalLocation, location_id: location.id, available: true });
  if (locationError) throw locationError;
  await ins("inventory_movements", { brewery_id: brewery.id, sku_id: catalog.skuId, location_id: location.id, bin_id: location.binId, qty: 1, bbl: 0.5, type: "opening_balance", created_by: adminCtx.userId });
  await priceSku(brewery.id, { saleChannelId, brandId: catalog.brandId, formatId: poured.id, cents: 700 });
  if (configured) await runCommand("configure_pos_menu", { posLocationId: externalLocation, binId: location.binId, saleChannelId }, adminCtx);
  return { externalLocation, location, formatId: poured.id, brandId: catalog.brandId };
}

async function draftOrder() {
  const order = await runCommand("create_order", {
    kind: "wholesale", customerId, shipToId, fromLocationId: locationId, lines: [{ skuId, qty: 1 }],
  }, adminCtx) as { order_id: string };
  return order.order_id;
}

async function orderLine(orderId: string) {
  const { data, error } = await admin.from("order_lines").select("id").eq("order_id", orderId).single();
  if (error) throw error;
  return data.id;
}

async function submittedOrder() {
  const orderId = await draftOrder();
  await runCommand("submit_order", { orderId }, adminCtx);
  return orderId;
}

async function confirmedOrder() {
  const orderId = await submittedOrder();
  await runCommand("confirm_order", { orderId }, adminCtx);
  return orderId;
}

async function pickedOrder() {
  const orderId = await confirmedOrder();
  const lineId = await orderLine(orderId);
  await runCommand("record_pick", { orderId, picks: [{ lineId, qty: 1 }] }, adminCtx);
  return { orderId, lineId };
}

async function invoicedOrder() {
  const { orderId, lineId } = await pickedOrder();
  const shipped = await runCommand("ship_order", {
    orderId, ship: [{ lineId, qty: 1 }],
  }, adminCtx) as { invoice_id: string };
  const { data, error } = await admin.from("invoice_lines").select("id").eq("invoice_id", shipped.invoice_id).single();
  if (error) throw error;
  return { invoiceId: shipped.invoice_id, invoiceLineId: data.id };
}

describe("tenant-safe document counters", () => {
  it("no authenticated user can call next_no directly, for their own or another brewery", async () => {
    const other = await makeBrewery();
    for (const ctx of [adminCtx, salesCtx, warehouseCtx, brewerCtx]) {
      for (const b of [brewery.id, other.id]) {
        // next_no lives in `private`, outside the Data API: PostgREST cannot resolve it at all.
        const { error } = await rawDatabase(ctx.db).rpc("next_no", { b, k: "order" });
        expect(error?.code, `${ctx.roles.join("+")} next_no(${b === other.id ? "other" : "own"})`).toMatch(/^(42501|PGRST202)$/);
      }
    }
    const { data: counters } = await admin.from("brewery_counters").select("key").eq("brewery_id", other.id);
    expect(counters).toEqual([]);
  });

  it("orders created through the authorized lifecycle RPC still number from the owning brewery's counter only", async () => {
    const other = await makeBrewery();
    const { data: before } = await admin.from("brewery_counters").select("next").eq("brewery_id", brewery.id).eq("key", "order").maybeSingle();
    const { data, error } = await salesCtx.db.rpc("create_order", { p_request_id: crypto.randomUUID(),
      p_brewery: brewery.id, p_kind: "wholesale", p_customer: customerId, p_ship_to: shipToId,
      p_from_location: locationId, p_to_location: null, p_requested: null, p_po: null, p_note: null,
      p_lines: [{ sku_id: skuId, qty: 1 }],
    });
    expect(error).toBeNull();
    assert(data !== null);
    const { data: order } = await admin.from("orders").select("order_no").eq("id", data.order_id).single();
    expect(order!.order_no).toBe((before?.next ?? 1));
    const { data: foreign } = await admin.from("brewery_counters").select("key").eq("brewery_id", other.id);
    expect(foreign).toEqual([]);
  });
});

describe("registered staff mutation role × RPC matrix", () => {
  const matrix: MatrixCase[] = [
    {
      command: "configure_pos_menu", rpc: "configure_pos_menu", allowed: ["admin"],
      input: async role => {
        const fixture = await posMenuFixture(role);
        return { command: { posLocationId: fixture.externalLocation, binId: fixture.location.binId, saleChannelId }, rpc: { p_brewery: brewery.id, p_external_location: fixture.externalLocation, p_bin: fixture.location.binId, p_sale_channel: saleChannelId } };
      },
    },
    {
      command: "set_pos_price_override", rpc: "set_pos_price_override", allowed: ["admin", "pricing_manager"],
      input: async role => {
        const fixture = await posMenuFixture(role, true);
        return { command: { posLocationId: fixture.externalLocation, formatId: fixture.formatId, brandId: fixture.brandId, unitPriceCents: 725 }, rpc: { p_brewery: brewery.id, p_external_location: fixture.externalLocation, p_format: fixture.formatId, p_brand: fixture.brandId, p_unit_price_cents: 725 } };
      },
    },
    {
      command: "set_pos_website_publication", rpc: "set_pos_website_publication", allowed: ["admin", "warehouse"],
      input: async role => {
        const fixture = await posMenuFixture(role, true);
        return { command: { posLocationId: fixture.externalLocation, formatId: fixture.formatId, brandId: fixture.brandId, published: true }, rpc: { p_brewery: brewery.id, p_external_location: fixture.externalLocation, p_format: fixture.formatId, p_brand: fixture.brandId, p_published: true } };
      },
    },
    {
      command: "upsert_brand", rpc: "upsert_brand", allowed: ["admin", "sales"],
      input: async role => {
        const name = unique("matrix brand", role);
        return {
          command: { name, style: "Lager" },
          rpc: { p_brewery: brewery.id, p_id: null, p_name: name, p_style: "Lager", p_abv: null, p_description: null, p_category: null, p_price_group: null, p_hops: null },
        };
      },
    },
    {
      command: "create_sku", rpc: "create_sku", allowed: ["admin", "sales"],
      input: async role => {
        const { data: b } = await admin.from("brands").insert({ brewery_id: brewery.id, name: unique("matrix sku brand", role) }).select("id").single();
        return {
          command: { brandId: b!.id, formatId },
          rpc: { p_brewery: brewery.id, p_brand: b!.id, p_format: formatId, p_name: null, p_upc: null },
        };
      },
    },
    {
      command: "upsert_format", rpc: "upsert_format", allowed: ["admin", "sales"],
      input: async role => {
        const name = unique("matrix format", role);
        return {
          command: { name, basis: "packaged", packageType: "can", bblPerUnit: 0.0645 },
          rpc: { p_brewery: brewery.id, p_id: null, p_name: name, p_basis: "packaged", p_package_type: "can", p_keg_size: null, p_units_per_case: null, p_bbl_per_unit: 0.0645 },
        };
      },
    },
    {
      command: "replace_format_components", rpc: "replace_format_components", allowed: ["admin", "sales"],
      input: async role => {
        const { data: parent } = await admin.from("formats").insert({ brewery_id: brewery.id, name: unique("matrix case", role), basis: "packaged", package_type: "can" }).select("id").single();
        return {
          command: { formatId: parent!.id, components: [{ childFormatId: formatId, qty: 6 }] },
          rpc: { p_brewery: brewery.id, p_format: parent!.id, p_components: [{ child_format_id: formatId, qty: 6 }] },
        };
      },
    },
    {
      command: "replace_format_bom", rpc: "replace_format_bom", allowed: ["admin", "sales"],
      input: async () => ({ command: { formatId, lines: [] }, rpc: { p_brewery: brewery.id, p_format: formatId, p_lines: [] } }),
    },
    {
      command: "create_location", rpc: "create_location", allowed: ["admin"],
      input: async role => {
        const name = unique("matrix location", role);
        return {
          command: { name, uses: ["taproom"] },
          rpc: { p_brewery: brewery.id, p_name: name, p_uses: ["taproom"] },
        };
      },
    },
    {
      command: "resolve_invoice_question", rpc: "resolve_invoice_question", allowed: ["admin", "sales"],
      input: async () => {
        const { data: inv } = await admin.from("invoices").insert({ brewery_id: brewery.id, customer_id: customerId, kind: "invoice" }).select("id").single();
        const { data: q } = await admin.from("invoice_questions").insert({ brewery_id: brewery.id, invoice_id: inv!.id, customer_id: customerId, body: "matrix", created_by: adminCtx.userId }).select("id").single();
        return {
          command: { questionId: q!.id },
          rpc: { p_brewery: brewery.id, p_question: q!.id },
        };
      },
    },
    {
      command: "update_staff_role", rpc: "update_staff_role", allowed: ["admin"],
      input: async () => {
        const member = await makeStaff(brewery.id, "brewer");
        return {
          command: { userId: member.id, roles: ["warehouse"] },
          rpc: { p_brewery: brewery.id, p_user: member.id, p_roles: ["warehouse"] },
        };
      },
    },
    {
      command: "revoke_staff", rpc: "revoke_staff", allowed: ["admin"],
      input: async () => {
        const member = await makeStaff(brewery.id, "brewer");
        return {
          command: { userId: member.id },
          rpc: { p_brewery: brewery.id, p_user: member.id },
        };
      },
    },
    {
      command: "revoke_customer_user", rpc: "revoke_customer_user", allowed: ["admin", "sales"],
      input: async () => {
        const buyer = await makeCustomerUser(customerId);
        return {
          command: { customerId, userId: buyer.id },
          rpc: { p_brewery: brewery.id, p_customer: customerId, p_user: buyer.id },
        };
      },
    },
    {
      command: "update_brewery", rpc: "update_brewery", allowed: ["admin"],
      input: async role => {
        const name = unique("matrix brewery", role);
        return {
          command: { name, timezone: "America/New_York", readingDueHours: 24 },
          rpc: { p_brewery: brewery.id, p_name: name, p_timezone: "America/New_York", p_ttb_registry_no: null, p_customer_phone: null, p_reading_due_hours: 24 },
        };
      },
    },
    {
      command: "create_stock_transfer", rpc: "create_stock_transfer", allowed: ["admin", "warehouse"],
      input: async () => {
        const to = await seedLocation(brewery.id, { name: unique("matrix storage", "admin"), uses: ["storage"] });
        return {
          command: { fromLocationId: locationId, toLocationId: to.id, lines: [{ skuId, qty: 1, fromBinId: binId, toBinId: to.binId }] },
          rpc: { p_brewery: brewery.id, p_from: locationId, p_to: to.id, p_requested: null, p_note: null,
                 p_lines: [{ sku_id: skuId, qty: 1, from_bin_id: binId, to_bin_id: to.binId }] },
        };
      },
    },
    {
      command: "receive_stock_transfer", rpc: "receive_stock_transfer", allowed: ["admin", "warehouse"],
      input: async () => {
        const to = await seedLocation(brewery.id, { name: unique("matrix receive", "admin"), uses: ["storage"] });
        const db = contexts().admin.db;
        const { data } = await db.rpc("create_stock_transfer", { p_brewery: brewery.id, p_from: locationId, p_to: to.id, p_requested: null, p_note: null,
          p_lines: [{ sku_id: skuId, qty: 1, from_bin_id: binId, to_bin_id: to.binId }], p_request_id: crypto.randomUUID() });
        const transferId = (data as { transfer_id: string }).transfer_id;
        const { data: line } = await admin.from("stock_transfer_lines").select("id").eq("transfer_id", transferId).single();
        await db.rpc("record_stock_transfer_pick", { p_transfer: transferId, p_picks: [{ line_id: line!.id, qty: 1 }], p_request_id: crypto.randomUUID() });
        return { command: { transferId, lines: [{ lineId: line!.id, qty: 1 }] }, rpc: { p_transfer: transferId, p_lines: [{ line_id: line!.id, qty: 1 }] } };
      },
    },
    {
      command: "move_stock_bin", rpc: "move_stock_bin", allowed: ["admin", "warehouse"],
      input: async () => {
        const { data: bins } = await admin.from("bins").select("id").eq("location_id", locationId).order("name");
        await contexts().admin.db.rpc("record_inventory_movement", { p_brewery: brewery.id, p_sku: skuId, p_location: locationId, p_bin: bins![0].id, p_qty: 5, p_type: "opening_balance", p_sale_channel: null, p_dest_state: null, p_note: null, p_request_id: crypto.randomUUID() });
        return {
          command: { skuId, qty: 1, fromBinId: bins![0].id, toBinId: bins![1].id },
          rpc: { p_brewery: brewery.id, p_sku: skuId, p_material: null, p_keg_pool: null, p_keg_size: null, p_qty: 1, p_from_bin: bins![0].id, p_to_bin: bins![1].id, p_note: null },
        };
      },
    },
    {
      command: "create_bin", rpc: "create_bin", allowed: ["admin", "warehouse"],
      input: async role => {
        const name = unique("matrix bin", role);
        return {
          command: { locationId, name },
          rpc: { p_brewery: brewery.id, p_location: locationId, p_name: name },
        };
      },
    },
    {
      command: "upsert_customer", rpc: "upsert_customer", allowed: ["admin", "pricing_manager"],
      input: async role => {
        const name = unique("matrix customer", role);
        return {
          command: { name, type: "retailer", state: "PA", saleChannelId },
          rpc: {
            p_id: null, p_brewery: brewery.id, p_name: name, p_type: "retailer", p_state: "PA",
            p_sale_channel: saleChannelId, p_license_no: null, p_payment_terms: null, p_tax_treatment: null,
          },
        };
      },
    },
    {
      command: "set_customer_sale_channel", rpc: "set_customer_sale_channel", allowed: ["admin", "pricing_manager"],
      input: async () => ({
        command: { customerId, saleChannelId },
        rpc: { p_brewery: brewery.id, p_customer: customerId, p_sale_channel: saleChannelId },
      }),
    },
    {
      command: "set_brand_price_group", rpc: "set_brand_price_group", allowed: ["admin", "pricing_manager"],
      input: async role => {
        const { brandId } = await seedCatalog(brewery.id, { product: unique("assign", role), sku: unique("assign sku", role) });
        const priceGroupId = await seedPriceGroup(brewery.id, unique("assign group", role));
        return {
          command: { brandId, priceGroupId },
          rpc: { p_brewery: brewery.id, p_brand: brandId, p_price_group: priceGroupId },
        };
      },
    },
    {
      command: "upsert_price_group", rpc: "upsert_price_group", allowed: ["admin", "pricing_manager"],
      input: async role => {
        const name = unique("matrix group", role);
        const pos = await nextPosition();
        return {
          command: { name, position: pos },
          rpc: { p_brewery: brewery.id, p_id: null, p_name: name, p_position: pos, p_cost_ceiling_cents: null },
        };
      },
    },
    {
      command: "delete_price_group", rpc: "delete_price_group", allowed: ["admin", "pricing_manager"],
      input: async role => {
        const data = { id: await seedPriceGroup(brewery.id, unique("matrix drop group", role)) };
        return { command: { priceGroupId: data!.id }, rpc: { p_brewery: brewery.id, p_id: data!.id } };
      },
    },
    {
      command: "set_channel_price", rpc: "set_channel_price", allowed: ["admin", "pricing_manager"],
      input: async role => {
        const data = { id: await seedPriceGroup(brewery.id, unique("matrix cell group", role)) };
        return {
          command: { saleChannelId, priceGroupId: data!.id, formatId, unitPriceCents: 1500 },
          rpc: { p_brewery: brewery.id, p_sale_channel: saleChannelId, p_price_group: data!.id, p_format: formatId, p_unit_price_cents: 1500 },
        };
      },
    },
    {
      command: "set_price_group_barcode", rpc: "set_price_group_barcode", allowed: ["admin", "pricing_manager"],
      input: async role => {
        const data = { id: await seedPriceGroup(brewery.id, unique("matrix barcode group", role)) };
        return {
          command: { priceGroupId: data!.id, formatId, upc: "850051366040" },
          rpc: { p_brewery: brewery.id, p_price_group: data!.id, p_format: formatId, p_upc: "850051366040" },
        };
      },
    },
    {
      command: "clear_channel_price", rpc: "clear_channel_price", allowed: ["admin", "pricing_manager"],
      input: async role => {
        const data = { id: await seedPriceGroup(brewery.id, unique("matrix clear group", role)) };
        await admin.from("channel_prices").insert({ brewery_id: brewery.id, sale_channel_id: saleChannelId, price_group_id: data!.id, format_id: formatId, unit_price_cents: 1500 });
        return {
          command: { saleChannelId, priceGroupId: data!.id, formatId },
          rpc: { p_brewery: brewery.id, p_sale_channel: saleChannelId, p_price_group: data!.id, p_format: formatId },
        };
      },
    },
    {
      command: "upsert_sale_channel", rpc: "upsert_sale_channel", allowed: ["admin"],
      input: async role => {
        const name = unique("matrix channel", role);
        return {
          command: { name, taxTreatment: "taxable" },
          rpc: { p_brewery: brewery.id, p_id: null, p_name: name, p_tax_treatment: "taxable" },
        };
      },
    },
    {
      command: "delete_sale_channel", rpc: "delete_sale_channel", allowed: ["admin"],
      input: async role => {
        const name = unique("matrix drop channel", role);
        const { data } = await admin.from("sale_channels").insert({ brewery_id: brewery.id, name }).select("id").single();
        return {
          command: { channelId: data!.id },
          rpc: { p_brewery: brewery.id, p_id: data!.id },
        };
      },
    },
    {
      command: "upsert_ship_to", rpc: "upsert_ship_to", allowed: ["admin", "sales"],
      input: async role => {
        const label = unique("matrix ship-to", role);
        return {
          command: { customerId, label, address1: "1 Matrix Way", city: "Phila", state: "PA", zip: "19107" },
          rpc: {
            p_id: null, p_brewery: brewery.id, p_customer: customerId, p_label: label,
            p_address1: "1 Matrix Way", p_address2: null, p_city: "Phila", p_state: "PA", p_zip: "19107",
          },
        };
      },
    },
    {
      command: "record_movement", rpc: "record_inventory_movement", allowed: ["admin", "warehouse"],
      input: async () => ({
        command: { skuId, locationId, binId, qty: 1, type: "opening_balance" },
        rpc: {
          p_brewery: brewery.id, p_sku: skuId, p_location: locationId, p_bin: binId, p_qty: 1,
          p_type: "opening_balance", p_sale_channel: null, p_dest_state: null, p_note: null,
        },
      }),
    },
    {
      command: "set_taproom_par", rpc: "set_taproom_par", allowed: ["admin", "sales"],
      input: async () => ({
        command: { locationId, skuId, parQty: 3 },
        rpc: { p_brewery: brewery.id, p_location: locationId, p_sku: skuId, p_par_qty: 3 },
      }),
    },
    {
      command: "set_standing_allocation", rpc: "set_standing_allocation", allowed: ["admin", "sales"],
      input: async () => ({
        command: { locationId, skuId, qty: 2 },
        rpc: { p_location: locationId, p_sku: skuId, p_qty: 2 },
      }),
    },
    {
      command: "create_order", rpc: "create_order", allowed: ["admin", "sales"],
      input: async () => ({
        command: { kind: "wholesale", customerId, shipToId, fromLocationId: locationId, lines: [{ skuId, qty: 1 }] },
        rpc: {
          p_brewery: brewery.id, p_kind: "wholesale", p_customer: customerId, p_ship_to: shipToId,
          p_from_location: locationId, p_to_location: null, p_requested: null, p_po: null, p_note: null,
          p_lines: [{ sku_id: skuId, qty: 1 }],
        },
      }),
    },
    {
      command: "update_draft_order", rpc: "update_draft_order", allowed: ["admin", "sales"],
      input: async () => {
        const orderId = await draftOrder();
        return {
          command: { orderId, lines: [{ skuId, qty: 1 }] },
          rpc: { p_order: orderId, p_ship_to: null, p_requested: null, p_po: null, p_note: null, p_lines: [{ sku_id: skuId, qty: 1 }] },
        };
      },
    },
    {
      command: "submit_order", rpc: "submit_order", allowed: ["admin", "sales"],
      input: async () => {
        const orderId = await draftOrder();
        return { command: { orderId }, rpc: { p_order: orderId } };
      },
    },
    {
      command: "confirm_order", rpc: "confirm_order", allowed: ["admin", "sales"],
      input: async () => {
        const orderId = await submittedOrder();
        return { command: { orderId }, rpc: { p_order: orderId } };
      },
    },
    {
      command: "adjust_order_lines", rpc: "adjust_order_lines", allowed: ["admin", "sales"],
      input: async () => {
        const orderId = await confirmedOrder();
        return {
          command: { orderId, expectedLines: orderLineBaseline(orderId), reasonCode: "customer_request", reason: "matrix adjustment", lines: [{ skuId, qty: 1 }] },
          rpc: { p_order: orderId, p_expected_lines: orderLineBaseline(orderId), p_lines: [{ sku_id: skuId, qty: 1 }], p_reason: "matrix adjustment", p_reason_code: "customer_request" },
        };
      },
    },
    {
      command: "set_order_pickup", rpc: "set_order_pickup", allowed: ["admin", "sales"],
      input: async () => {
        const orderId = await submittedOrder();
        return { command: { orderId, pickup: true }, rpc: { p_order: orderId, p_pickup: true } };
      },
    },
    {
      command: "set_order_date_and_po", rpc: "set_order_date_and_po", allowed: ["admin", "sales"],
      input: async () => {
        const orderId = await submittedOrder();
        return { command: { orderId, requestedShipDate: "2030-01-17", poNumber: "matrix PO", shipToId, note: "Delivery instructions" }, rpc: { p_order: orderId, p_requested: "2030-01-17", p_clear_requested: false, p_po: "matrix PO", p_ship_to: shipToId, p_note: "Delivery instructions" } };
      },
    },
    {
      // Warehouse may cancel only a taproom order (#2879, below), so it is refused on this customer's order.
      command: "cancel_order", rpc: "cancel_order", allowed: ["admin", "sales"],
      input: async () => {
        const orderId = await draftOrder();
        return {
          command: { orderId, reason: "matrix cancellation" },
          rpc: { p_order: orderId, p_reason: "matrix cancellation" },
        };
      },
    },
    {
      command: "tap_keg", rpc: "tap_keg", allowed: ["admin", "warehouse", "taproom"],
      input: async () => ({ command: { locationId: taproomId, keg: { label: "Guest", nominalBbl: .5 }, openingFill: 1 },
        rpc: { p_brewery: brewery.id, p_location: taproomId, p_sku: null, p_label: "Guest", p_nominal_bbl: .5, p_tap_number: null, p_opening_fill: 1 } }),
    },
    {
      command: "kick_keg", rpc: "kick_keg", allowed: ["admin", "warehouse", "taproom"],
      input: async () => {
        const opened = await runCommand("tap_keg", { locationId: taproomId, keg: { label: "Guest", nominalBbl: .5 }, openingFill: 1 }, adminCtx) as { id: string };
        return { command: { openIntervalId: opened.id, closeFill: 0, reason: "Empty" },
          rpc: { p_brewery: brewery.id, p_interval: opened.id, p_closing_fill: 0, p_reason: "Empty" } };
      },
    },
    {
      command: "swap_keg", rpc: "swap_keg", allowed: ["admin", "warehouse", "taproom"],
      input: async () => {
        const opened = await runCommand("tap_keg", { locationId: taproomId, keg: { label: "Guest", nominalBbl: .5 }, openingFill: 1 }, adminCtx) as { id: string };
        return { command: { openIntervalId: opened.id, closeFill: 0, reason: "Empty", incomingKeg: { label: "Next guest", nominalBbl: .5 }, incomingOpeningFill: 1 },
          rpc: { p_brewery: brewery.id, p_interval: opened.id, p_closing_fill: 0, p_reason: "Empty", p_sku: null, p_label: "Next guest", p_nominal_bbl: .5, p_tap_number: null, p_opening_fill: 1 } };
      },
    },
    {
      command: "record_taproom_count", rpc: "record_taproom_count", allowed: ["admin", "warehouse", "taproom"],
      input: async () => {
        const loc = await seedLocation(brewery.id, { name: `Count ${crypto.randomUUID()}`, uses: ["taproom"] });
        const snapshot = await runCommand("get_taproom_count_snapshot", { locationId: loc.id }, adminCtx) as { revision: string; counted_on: string };
        return {
          command: { locationId: loc.id, countedOn: snapshot.counted_on, revision: snapshot.revision, lines: [] },
          rpc: { p_brewery: brewery.id, p_location: loc.id, p_counted_on: snapshot.counted_on, p_revision: snapshot.revision, p_lines: [] },
        };
      },
    },
    {
      command: "set_taproom_bin", rpc: "set_taproom_bin", allowed: ["admin"],
      input: async () => ({ command: { locationId: taproomId, binId: null }, rpc: { p_brewery: brewery.id, p_location: taproomId, p_bin: null } }),
    },
    {
      command: "correct_taproom_count", rpc: "correct_taproom_count", allowed: ["admin"],
      input: async () => {
        const loc = await seedLocation(brewery.id, { name: `Correct count ${crypto.randomUUID()}`, uses: ["taproom"] });
        await ins("inventory_movements", { brewery_id: brewery.id, sku_id: skuId, location_id: loc.id,
          bin_id: loc.binId, qty: 2, type: "opening_balance", created_by: adminCtx.userId });
        const snapshot = await runCommand("get_taproom_count_snapshot", { locationId: loc.id }, adminCtx) as { revision: string; counted_on: string; lines: { bin_id: string; sku_id: string; lot_id: null; qty_before: number }[] };
        const saved = await runCommand("record_taproom_count", { locationId: loc.id, countedOn: snapshot.counted_on, revision: snapshot.revision,
          lines: snapshot.lines.map(line => ({ binId: line.bin_id, skuId: line.sku_id, lotId: line.lot_id, qtyCounted: 0 })) }, adminCtx) as { id: string; lines: { id: string }[] };
        return {
          command: { countId: saved.id, corrections: [{ lineId: saved.lines[0].id, qtyCounted: 1 }], reason: "Boundary correction" },
          rpc: { p_brewery: brewery.id, p_count: saved.id, p_corrections: [{ line_id: saved.lines[0].id, qty_counted: 1 }], p_reason: "Boundary correction" },
        };
      },
    },
    {
      command: "record_pick", rpc: "record_pick", allowed: ["admin", "warehouse"],
      input: async () => {
        const orderId = await confirmedOrder();
        const lineId = await orderLine(orderId);
        return {
          command: { orderId, picks: [{ lineId, qty: 1 }] },
          rpc: { p_order: orderId, p_picks: [{ line_id: lineId, qty_picked: 1 }] },
        };
      },
    },
    {
      command: "confirm_restock", rpc: "confirm_restock", allowed: ["admin", "warehouse"],
      input: async () => {
        // lowering a picked line below its count is what sets needs_restock (#811:
        // a no-op adjust no longer flags), so raise to 2 and pick 2 before cutting to 1
        const orderId = await confirmedOrder();
        const db = contexts().admin.db;
        await db.rpc("adjust_order_lines", { p_order: orderId, p_expected_lines: orderLineBaseline(orderId), p_lines: [{ sku_id: skuId, qty: 2 }], p_reason_code: "customer_request", p_reason: "raise", p_request_id: crypto.randomUUID() });
        const lineId = await orderLine(orderId);
        await db.rpc("record_pick", { p_order: orderId, p_picks: [{ line_id: lineId, qty_picked: 2 }], p_request_id: crypto.randomUUID() });
        await db.rpc("adjust_order_lines", { p_order: orderId, p_expected_lines: orderLineBaseline(orderId), p_lines: [{ sku_id: skuId, qty: 1 }], p_reason_code: "customer_request", p_reason: "cut", p_request_id: crypto.randomUUID() });
        return { command: { orderId }, rpc: { p_order: orderId } };
      },
    },
    {
      command: "resolve_short_pick", rpc: "resolve_short_pick", allowed: ["admin", "warehouse"],
      input: async () => {
        const orderId = await confirmedOrder();
        const lineId = await orderLine(orderId);
        return {
          command: { orderId, lineId, qtyPicked: 0.5, reason: "short", resolution: "adjust_down" },
          rpc: { p_order: orderId, p_line: lineId, p_qty_picked: 0.5, p_reason: "short", p_resolution: "adjust_down" },
        };
      },
    },
    {
      command: "save_route", rpc: "save_route", allowed: ["admin", "warehouse"],
      input: async () => {
        const orderId = await confirmedOrder();
        const lineId = await orderLine(orderId);
        const db = contexts().admin.db;
        await db.rpc("record_pick", { p_order: orderId, p_picks: [{ line_id: lineId, qty_picked: 1 }], p_request_id: crypto.randomUUID() });
        await db.rpc("ship_order", { p_order: orderId, p_ship: [{ line_id: lineId, qty_shipped: 1 }], p_carrier: null, p_tracking: null, p_request_id: crypto.randomUUID() });
        const { data: sh } = await admin.from("shipments").select("id").eq("order_id", orderId).single();
        return {
          command: { deliveryDate: "2026-09-09", stops: [{ shipmentId: sh!.id, stopNo: 1 }] },
          rpc: { p_brewery: brewery.id, p_id: null, p_name: null, p_delivery_date: "2026-09-09", p_driver: null, p_vehicle: null, p_note: null, p_stops: [{ shipment_id: sh!.id, stock_transfer_id: null, stop_no: 1 }] },
        };
      },
    },
    {
      command: "depart_route", rpc: "depart_route", allowed: ["admin", "warehouse"],
      input: async role => {
        const orderId = await confirmedOrder();
        const lineId = await orderLine(orderId);
        const db = contexts().admin.db;
        await db.rpc("record_pick", { p_order: orderId, p_picks: [{ line_id: lineId, qty_picked: 1 }], p_request_id: crypto.randomUUID() });
        await db.rpc("ship_order", { p_order: orderId, p_ship: [{ line_id: lineId, qty_shipped: 1 }], p_carrier: null, p_tracking: null, p_request_id: crypto.randomUUID() });
        const { data: sh } = await admin.from("shipments").select("id").eq("order_id", orderId).single();
        const { data: route } = await admin.from("routes").insert({ brewery_id: brewery.id, delivery_date: "2026-09-09", name: "depart", driver_user_id: contexts()[role].userId }).select("id").single();
        await admin.from("deliveries").insert({ brewery_id: brewery.id, route_id: route!.id, shipment_id: sh!.id, stop_no: 1 });
        return { command: { routeId: route!.id }, rpc: { p_route: route!.id } };
      },
    },
    {
      command: "return_route", rpc: "return_route", allowed: ["admin", "warehouse"],
      input: async role => {
        const orderId = await confirmedOrder();
        const lineId = await orderLine(orderId);
        const db = contexts().admin.db;
        await db.rpc("record_pick", { p_order: orderId, p_picks: [{ line_id: lineId, qty_picked: 1 }], p_request_id: crypto.randomUUID() });
        await db.rpc("ship_order", { p_order: orderId, p_ship: [{ line_id: lineId, qty_shipped: 1 }], p_carrier: null, p_tracking: null, p_request_id: crypto.randomUUID() });
        const { data: sh } = await admin.from("shipments").select("id").eq("order_id", orderId).single();
        const { data: route } = await admin.from("routes").insert({ brewery_id: brewery.id, delivery_date: "2026-09-09", name: "return", driver_user_id: contexts()[role].userId, departed_at: new Date().toISOString() }).select("id").single();
        await admin.from("deliveries").insert({ brewery_id: brewery.id, route_id: route!.id, shipment_id: sh!.id, stop_no: 1, delivered_at: new Date().toISOString(), outcome: "delivered" });
        return { command: { routeId: route!.id }, rpc: { p_route: route!.id } };
      },
    },
    {
      command: "leave_delivery_for_later", rpc: "leave_delivery_for_later", allowed: ["admin", "warehouse"],
      input: async role => {
        const orderId = await confirmedOrder();
        const lineId = await orderLine(orderId);
        const db = contexts().admin.db;
        await db.rpc("record_pick", { p_order: orderId, p_picks: [{ line_id: lineId, qty_picked: 1 }], p_request_id: crypto.randomUUID() });
        await db.rpc("ship_order", { p_order: orderId, p_ship: [{ line_id: lineId, qty_shipped: 1 }], p_carrier: null, p_tracking: null, p_request_id: crypto.randomUUID() });
        const { data: sh } = await admin.from("shipments").select("id").eq("order_id", orderId).single();
        const { data: route } = await admin.from("routes").insert({ brewery_id: brewery.id, delivery_date: "2026-09-09", driver_user_id: contexts()[role].userId, departed_at: new Date().toISOString() }).select("id").single();
        const { data: stop } = await admin.from("deliveries").insert({ brewery_id: brewery.id, route_id: route!.id, shipment_id: sh!.id, stop_no: 1 }).select("id").single();
        return { command: { routeId: route!.id, deliveryId: stop!.id }, rpc: { p_route: route!.id, p_delivery: stop!.id } };
      },
    },
    {
      command: "confirm_delivery", rpc: "confirm_delivery", allowed: ["admin", "warehouse"],
      input: async role => {
        const orderId = await confirmedOrder();
        const lineId = await orderLine(orderId);
        const db = contexts().admin.db;
        await db.rpc("record_pick", { p_order: orderId, p_picks: [{ line_id: lineId, qty_picked: 1 }], p_request_id: crypto.randomUUID() });
        await db.rpc("ship_order", { p_order: orderId, p_ship: [{ line_id: lineId, qty_shipped: 1 }], p_carrier: null, p_tracking: null, p_request_id: crypto.randomUUID() });
        const { data: sh } = await admin.from("shipments").select("id").eq("order_id", orderId).single();
        // the assigned driver or an admin runs a route; the member under test is the driver
        const { data: route } = await admin.from("routes").insert({ brewery_id: brewery.id, delivery_date: "2026-09-08", name: "matrix", driver_user_id: contexts()[role].userId, departed_at: new Date().toISOString() }).select("id").single();
        const { data: del } = await admin.from("deliveries").insert({ brewery_id: brewery.id, route_id: route!.id, shipment_id: sh!.id, stop_no: 1 }).select("id").single();
        return { command: { deliveryId: del!.id, signedBy: "Dana" }, rpc: { p_delivery: del!.id, p_signed_by: "Dana" } };
      },
    },
    {
      command: "release_allocation", rpc: "release_allocation", allowed: ["admin", "sales"],
      input: async () => {
        const orderId = await confirmedOrder();
        const lineId = await orderLine(orderId);
        const { data: alloc } = await admin.from("allocations").select("id").eq("ref", lineId).eq("status", "open").single();
        return { command: { allocationId: alloc!.id }, rpc: { p_allocation: alloc!.id } };
      },
    },
    {
      command: "return_shipment", rpc: "return_shipment", allowed: ["admin", "sales"],
      input: async () => {
        const orderId = await confirmedOrder();
        const lineId = await orderLine(orderId);
        const db = contexts().admin.db;
        await db.rpc("record_pick", { p_order: orderId, p_picks: [{ line_id: lineId, qty_picked: 1 }], p_request_id: crypto.randomUUID() });
        const { data } = await db.rpc("ship_order", { p_order: orderId, p_ship: [{ line_id: lineId, qty_shipped: 1 }], p_carrier: null, p_tracking: null, p_request_id: crypto.randomUUID() });
        const invoiceId = (data as { invoice_id: string }).invoice_id;
        const { data: il } = await admin.from("invoice_lines").select("id").eq("invoice_id", invoiceId).single();
        return {
          command: { invoiceId, locationId, reason: "unsold", lines: [{ invoiceLineId: il!.id, qty: 1 }] },
          rpc: { p_invoice: invoiceId, p_location: locationId, p_reason: "unsold", p_lines: [{ invoice_line_id: il!.id, qty: 1 }], p_refused_delivery: null, p_return_empty: false, p_bin: null },
        };
      },
    },
    {
      command: "ship_order", rpc: "ship_order", allowed: ["admin", "warehouse"],
      input: async () => {
        const { orderId, lineId } = await pickedOrder();
        return {
          command: { orderId, ship: [{ lineId, qty: 1 }] },
          rpc: { p_order: orderId, p_ship: [{ line_id: lineId, qty_shipped: 1 }], p_carrier: null, p_tracking: null },
        };
      },
    },
    {
      command: "create_credit_memo", rpc: "create_credit_memo", allowed: ["admin", "sales"],
      input: async () => {
        const { invoiceId, invoiceLineId } = await invoicedOrder();
        return {
          command: { invoiceId, locationId, reason: "matrix credit", lines: [{ invoiceLineId, qty: 1 }] },
          rpc: {
            p_invoice: invoiceId, p_lines: [{ invoice_line_id: invoiceLineId, qty: 1 }],
            p_location: locationId, p_reason: "matrix credit",
          },
        };
      },
    },
    {
      command: "create_replenishment_order", rpc: "create_replenishment_order", allowed: ["admin", "sales", "warehouse"],
      input: async () => ({
        command: { fromLocationId: locationId, toLocationId: taproomId, lines: [{ skuId, qty: 1 }] },
        rpc: { p_from: locationId, p_to: taproomId, p_lines: [{ sku_id: skuId, qty: 1 }] },
      }),
    },
    {
      command: "file_compliance_report", rpc: "file_compliance_report", allowed: ["admin", "sales"],
      input: async role => {
        // one whole calendar month per role (#486): a filed period conflicts on its second filing
        const [month, last] = { admin: ["01", "31"], sales: ["02", "28"], warehouse: ["03", "31"], brewer: ["04", "30"], taproom: ["05", "31"], pricing_manager: ["06", "30"] }[role];
        return {
          command: { jurisdiction: "TTB", periodStart: `2025-${month}-01`, periodEnd: `2025-${month}-${last}` },
          rpc: { p_brewery: brewery.id, p_jurisdiction: "TTB", p_start: `2025-${month}-01`, p_end: `2025-${month}-${last}`, p_note: null },
        };
      },
    },
    {
      command: "upsert_brand_approval", rpc: "upsert_brand_approval", allowed: ["admin", "sales"],
      input: async role => {
        const { data: brand } = await admin.from("skus").select("brand_id").eq("id", skuId).single();
        const ttbId = `2600100100012${staffRoles.indexOf(role)}`;
        return {
          command: { brandId: brand!.brand_id, kind: "cola", ttbId },
          rpc: { p_brewery: brewery.id, p_id: null, p_brand: brand!.brand_id, p_kind: "cola", p_ttb_id: ttbId, p_approved_on: null, p_expires_on: null, p_note: null },
        };
      },
    },
    {
      command: "upsert_state_registration", rpc: "upsert_state_registration", allowed: ["admin", "sales"],
      input: async () => {
        const { data: brand } = await admin.from("skus").select("brand_id").eq("id", skuId).single();
        return {
          command: { brandId: brand!.brand_id, state: "OH" },
          rpc: { p_brewery: brewery.id, p_brand: brand!.brand_id, p_state: "OH", p_registration_no: null, p_approved_on: null, p_expires_on: null },
        };
      },
    },
    {
      command: "upsert_brewery_state_license", rpc: "upsert_brewery_state_license", allowed: ["admin", "sales"],
      input: async () => ({
        command: { state: "PA", kind: "brewery" },
        rpc: { p_brewery: brewery.id, p_state: "PA", p_kind: "brewery", p_license_no: null, p_expires_on: null, p_note: null },
      }),
    },
  ];

  for (const entry of matrix) {
    it(`${entry.command} allows only its registered staff roles through the command registry`, async () => {
      for (const role of entry.allowed) {
        const input = await entry.input(role);
        await expect(runCommand(entry.command, input.command, contexts()[role]), `${entry.command} allows ${role}`)
          .resolves.toBeTruthy();
      }
      for (const role of staffRoles.filter(role => !entry.allowed.includes(role))) {
        const input = await entry.input(role);
        const { error } = await rawDatabase(contexts()[role].db).rpc(entry.rpc, { ...input.rpc, p_request_id: crypto.randomUUID() });
        expect(error?.code, `${entry.command} RPC rejects ${role}`).toBe("42501");
        await expect(runCommand(entry.command, input.command, contexts()[role])).rejects.toMatchObject({ status: 403 });
      }
    });
  }

  it("lets Warehouse open and pick the replenishment order it created (#2524)", async () => {
    const { order_id: orderId } = await runCommand("create_replenishment_order", { fromLocationId: locationId, toLocationId: taproomId, lines: [{ skuId, qty: 1 }] }, warehouseCtx) as { order_id: string };
    const read = async () => await runCommand("get_order", { orderId }, warehouseCtx) as { order: { status: string }; lines: { id: string }[] };
    const created = await read();
    expect(created.order.status).toBe("confirmed");
    await runCommand("record_pick", { orderId, picks: [{ lineId: created.lines[0]!.id, qty: 1 }] }, warehouseCtx);
    expect((await read()).order.status).toBe("picked");
  });

  /** A replenishment order Sales created for 3, the par of a taproom no other test orders for. */
  async function taproomOrder() {
    const bar = await seedLocation(brewery.id, { name: unique("matrix bar", "sales"), uses: ["taproom"] });
    await runCommand("set_taproom_par", { locationId: bar.id, skuId, parQty: 3 }, adminCtx);
    const { order_id: orderId } = await runCommand("create_replenishment_order", { fromLocationId: locationId, toLocationId: bar.id, lines: [{ skuId, qty: 3 }] }, salesCtx) as { order_id: string };
    return { barId: bar.id, orderId, lineId: await orderLine(orderId) };
  }

  it.each(["confirmed", "picked"] as const)("lets Warehouse cancel a %s taproom order Sales created, and Replenishment suggests the beer again (#2879)", async status => {
    const { barId, orderId, lineId } = await taproomOrder();
    const picked = status === "picked";
    if (picked) await runCommand("record_pick", { orderId, picks: [{ lineId, qty: 3 }] }, warehouseCtx);
    const read = async () => {
      const [order, allocation, suggestions] = await Promise.all([
        admin.from("orders").select("status, needs_restock").eq("id", orderId).single().throwOnError(),
        admin.from("allocations").select("status").eq("ref", lineId).single().throwOnError(),
        runCommand("replenishment_suggestions", { locationId: barId }, warehouseCtx) as Promise<{ onOrder: number; suggested: number }[]>,
      ]);
      return { ...order.data, reservation: allocation.data.status, onOrder: suggestions[0]!.onOrder, suggested: suggestions[0]!.suggested };
    };
    expect(await read()).toEqual({ status, needs_restock: false, reservation: "open", onOrder: 3, suggested: 0 });
    await runCommand("cancel_order", { orderId, reason: "Wrong quantity" }, warehouseCtx);
    expect(await read()).toEqual({ status: "cancelled", needs_restock: picked, reservation: "released", onOrder: 0, suggested: 3 });
    if (picked) {
      await runCommand("confirm_restock", { orderId }, warehouseCtx);
      expect((await read()).needs_restock).toBe(false);
    }
  });

  it("refuses a taproom order's cancellation to other roles, to another brewery's Warehouse, and once it has shipped (#2879)", async () => {
    const { orderId, lineId } = await taproomOrder();
    const cancel = (ctx: StaffCtx) => ctx.db.rpc("cancel_order", { p_order: orderId, p_reason: "Not needed", p_request_id: crypto.randomUUID() });
    const elsewhere = await makeStaffCtx((await makeBrewery()).id, "warehouse");
    for (const ctx of [brewerCtx, taproomCtx, pricingCtx, elsewhere]) expect((await cancel(ctx)).error?.code).toBe("42501");
    await runCommand("record_movement", { skuId, locationId, binId, qty: 3, type: "opening_balance" }, warehouseCtx);
    await runCommand("record_pick", { orderId, picks: [{ lineId, qty: 3 }] }, warehouseCtx);
    await runCommand("ship_order", { orderId, ship: [{ lineId, qty: 3 }] }, warehouseCtx);
    expect((await cancel(warehouseCtx)).error?.message).toBe("order is shipped");
  });
});
