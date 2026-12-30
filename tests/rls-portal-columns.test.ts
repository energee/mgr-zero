// tests/rls-portal-columns.test.ts — #754: a portal customer reads only buyer
// columns of invoices, invoice_lines, order_events, shipments and deliveries. Staff and
// customers share the `authenticated` table grant, so the customer path is a
// portal_* projection with no customer policy on the base table (the
// portal_brewery pattern, iron rule 3).
import { describe, it, expect, beforeAll } from "vitest";
import { admin, ins, makeBrewery, makeStaffCtx, makeCustomerUser, asUser, seedCustomer, seedLocation, seedCatalog, priceSku } from "./helpers";
import { rawDatabase } from "./raw-database";
import { ctxForBearer } from "../lib/commands/context";
import { createRequestAuthContext } from "../lib/auth/request-context";
import { runCommand } from "../lib/commands/registry";
import "../lib/commands/all";

const HIDDEN_INVOICE_COLUMNS = ["qbo_sync_error", "qbo_sync_token", "qbo_idempotency_key", "written_off_reason", "written_off_by", "local_paid_cents", "local_credit_cents", "invoice_payments", "invoice_payment_voids"];

let customerDb: Awaited<ReturnType<typeof asUser>>;
let staffDb: Awaited<ReturnType<typeof asUser>>;
let invoiceId: string, invoiceLineId: string, orderId: string, shipmentId: string, deliveryId: string, foreignInvoiceId: string;
let ownCustomerId: string, otherCustomerId: string, foreignShipmentId: string;
let custCtx: { db: typeof customerDb; userId: string; breweryId: string; roles: ["customer"]; customerId: string };

beforeAll(async () => {
  const b = await makeBrewery();
  const staff = await makeStaffCtx(b.id, "admin");
  staffDb = staff.db;
  const mine = await seedCustomer(b.id, { name: "Buyer" });
  const other = await seedCustomer(b.id, { name: "Other buyer", saleChannelId: mine.saleChannelId });
  ownCustomerId = mine.customerId;
  otherCustomerId = other.customerId;
  const catalog = await seedCatalog(b.id);
  await priceSku(b.id, { saleChannelId: mine.saleChannelId, brandId: catalog.brandId, formatId: catalog.formatId, cents: 1000 });
  const wh = await seedLocation(b.id);
  const order = await ins("orders", {
    brewery_id: b.id, kind: "wholesale", customer_id: mine.customerId, ship_to_id: mine.shipToId,
    sale_channel_id: mine.saleChannelId, from_location_id: wh.id, created_by: staff.userId, status: "shipped",
  });
  orderId = order.id;
  await ins("order_events", { brewery_id: b.id, order_id: orderId, actor: staff.userId, event: "shipped", payload: { reason: "internal short-pick note" } });
  shipmentId = (await ins("shipments", { brewery_id: b.id, order_id: orderId, created_by: staff.userId, carrier: "Truck", invoice_timing: "on_delivery" })).id;
  const route = await ins("routes", { brewery_id: b.id, delivery_date: "2026-10-08" });
  deliveryId = (await ins("deliveries", { brewery_id: b.id, route_id: route.id, shipment_id: shipmentId, stop_no: 1, note: "driver-only note" })).id;
  invoiceId = (await ins("invoices", { brewery_id: b.id, customer_id: mine.customerId, shipment_id: shipmentId, kind: "invoice" })).id;
  invoiceLineId = (await ins("invoice_lines", { brewery_id: b.id, invoice_id: invoiceId, kind: "adjustment", description: "Delivery fee", qty: 1, unit_price_cents: 500 })).id;
  const { error } = await admin.from("invoices").update({
    qbo_sync_error: "QBO 400: internal stack", written_off_at: new Date().toISOString(), written_off_reason: "bad debt", written_off_by: staff.userId,
  }).eq("id", invoiceId);
  if (error) throw error;
  const foreignOrder = await ins("orders", {
    brewery_id: b.id, kind: "wholesale", customer_id: other.customerId, ship_to_id: other.shipToId,
    sale_channel_id: other.saleChannelId, from_location_id: wh.id, created_by: staff.userId, status: "shipped",
  });
  foreignShipmentId = (await ins("shipments", { brewery_id: b.id, order_id: foreignOrder.id, created_by: staff.userId })).id;
  foreignInvoiceId = (await ins("invoices", { brewery_id: b.id, customer_id: other.customerId, kind: "invoice" })).id;
  const user = await makeCustomerUser(mine.customerId);
  customerDb = await asUser(user.email);
  custCtx = { db: customerDb, userId: user.id, breweryId: b.id, roles: ["customer"], customerId: mine.customerId };
});

describe("portal customers cannot read internal columns (#754)", () => {
  it("returns no base-table rows to a customer, so no column of them leaks", async () => {
    for (const [table, key, id] of [["invoices", "id", invoiceId], ["invoice_lines", "id", invoiceLineId], ["order_events", "order_id", orderId], ["shipments", "id", shipmentId], ["deliveries", "id", deliveryId]] as const) {
      const { data, error } = await rawDatabase(customerDb).from(table).select("*").eq(key, id);
      expect(error, table).toBeNull();
      expect(data, table).toEqual([]);
    }
  });

  it("exposes buyer columns through the portal projections, scoped to the caller", async () => {
    const inv = await customerDb.from("portal_invoices").select("*").eq("id", invoiceId).single();
    expect(inv.error).toBeNull();
    for (const hidden of HIDDEN_INVOICE_COLUMNS) {
      expect(inv.data, hidden).not.toHaveProperty(hidden);
    }
    const foreign = await customerDb.from("portal_invoices").select("id").eq("id", foreignInvoiceId);
    expect(foreign.data).toEqual([]);
    const events = await customerDb.from("portal_order_events").select("*").eq("order_id", orderId);
    expect(events.data!.map((e) => e.event)).toEqual(["shipped"]);
    expect(events.data![0]).not.toHaveProperty("payload");
    expect(events.data![0]).not.toHaveProperty("actor");
    const ship = await customerDb.from("portal_shipments").select("*").eq("id", shipmentId).single();
    expect(ship.data).not.toHaveProperty("created_by");
    // The shipped date (portal-L317): the buyer's own shipment carries it; another customer's stays out.
    expect(ship.data!.shipped_at).toEqual(expect.any(String));
    expect((await customerDb.from("portal_shipments").select("id, shipped_at").eq("id", foreignShipmentId)).data).toEqual([]);
  });

  it("portal commands return no internal columns", async () => {
    const { rows } = await runCommand("portal_invoices", {}, custCtx) as { rows: Record<string, unknown>[] };
    const row = rows.find((r) => r.id === invoiceId)!;
    expect(row).toBeDefined();
    for (const hidden of HIDDEN_INVOICE_COLUMNS) {
      expect(row, hidden).not.toHaveProperty(hidden);
    }
    const detail = await runCommand("portal_order", { orderId }, custCtx) as { events: Record<string, unknown>[]; shipment: { id: string; invoices: { id: string }[] } };
    expect(detail.events.map((e) => e.event)).toEqual(["shipped"]);
    expect(detail.events[0]).not.toHaveProperty("payload");
    expect(detail.events[0]).not.toHaveProperty("actor");
    expect(detail.shipment.id).toBe(shipmentId);
    const orders = await runCommand("portal_orders", { page: 1 }, custCtx) as { rows: { id: string; invoice_timing: string | null }[] };
    expect(orders.rows).toMatchObject([{ id: orderId, invoice_timing: "on_delivery" }]);
    expect(detail.shipment.invoices.map((i) => i.id)).toEqual([invoiceId]);
    const one = await runCommand("portal_invoice", { invoiceId }, custCtx) as { invoice: Record<string, unknown>; lines: Record<string, unknown>[] };
    expect(one.invoice).not.toHaveProperty("invoice_lines");
    expect(one.lines).toEqual([{ id: invoiceLineId, kind: "adjustment", sku_id: null, description: "Delivery fee", qty: 1, unit_price_cents: 500, amount_cents: 500, skus: null }]);
  });

  it("staff still read every column of the base tables", async () => {
    const inv = await staffDb.from("invoices").select("qbo_sync_error, written_off_reason").eq("id", invoiceId).single();
    expect(inv.data).toEqual({ qbo_sync_error: "QBO 400: internal stack", written_off_reason: "bad debt" });
    const ev = await staffDb.from("order_events").select("payload").eq("order_id", orderId).single();
    expect(ev.data!.payload).toEqual({ reason: "internal short-pick note" });
    const del = await staffDb.from("deliveries").select("note").eq("id", deliveryId).single();
    expect(del.data!.note).toBe("driver-only note");
  });
});

// #793 closes the same exposure on customer identity and the price-grid tables.
describe("portal customer identity boundary (#793)", () => {
  it("hides customer and catalog base rows but keeps staff reads", async () => {
    for (const table of ["customers", "brands", "formats", "channel_prices"]) {
      const buyer = await rawDatabase(customerDb).from(table).select("*");
      expect(buyer.error, table).toBeNull();
      expect(buyer.data, table).toEqual([]);
      const staff = await rawDatabase(staffDb).from(table).select("*");
      expect(staff.error, table).toBeNull();
      expect(staff.data?.length, table).toBeGreaterThan(0);
    }
  });

  it("projects only owned customer identity and preserves membership discovery", async () => {
    const rows = await rawDatabase(customerDb).from("portal_customers").select("*");
    expect(rows.error).toBeNull();
    expect(rows.data).toEqual([{ id: ownCustomerId, brewery_id: custCtx.breweryId, name: "Buyer", sale_channel_id: expect.any(String) }]);
    const foreign = await rawDatabase(customerDb).from("portal_customers").select("*").eq("id", otherCustomerId);
    expect(foreign.error).toBeNull();
    expect(foreign.data).toEqual([]);
    const request = createRequestAuthContext(async () => customerDb);
    expect(await request.getCustomerMemberships()).toEqual([{
      customerId: ownCustomerId, customerName: "Buyer", breweryId: custCtx.breweryId, breweryName: expect.any(String), timeZone: expect.any(String), breweryPhone: null,
    }]);
    expect(await request.getCustomerMembership(custCtx.breweryId, otherCustomerId)).toBeNull();
    expect(await ctxForBearer(customerDb, custCtx.userId, custCtx.breweryId, ownCustomerId)).toMatchObject({ roles: ["customer"], customerId: ownCustomerId });
    await expect(ctxForBearer(customerDb, custCtx.userId, custCtx.breweryId, otherCustomerId)).rejects.toMatchObject({ code: "not_member" });
  });

  it("lists a buyer's accounts by name, so the default account does not move", async () => {
    const buyer = await makeCustomerUser((await seedCustomer(custCtx.breweryId, { name: "Zed Bar" })).customerId);
    for (const name of ["Mid Bar", "Ace Bar"]) {
      const { customerId } = await seedCustomer(custCtx.breweryId, { name });
      await admin.from("customer_users").insert({ customer_id: customerId, user_id: buyer.id }).throwOnError();
    }
    const db = await asUser(buyer.email);
    const accounts = await createRequestAuthContext(async () => db).getCustomerMemberships();
    expect(accounts.map(account => account.customerName)).toEqual(["Ace Bar", "Mid Bar", "Zed Bar"]);
  });

  it("keeps account identity and the buyer's catalog usable without base-table reads", async () => {
    expect(await runCommand("get_portal_account", {}, custCtx)).toMatchObject({ customer: { id: ownCustomerId, name: "Buyer" } });
    expect(await runCommand("portal_catalog", {}, custCtx)).toEqual([expect.objectContaining({ unitPriceCents: 1000 })]);
  });
});
