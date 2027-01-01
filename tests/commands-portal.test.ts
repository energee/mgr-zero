import { assert } from "vitest";
// tests/commands-portal.test.ts — portal (customer role) command registry wiring:
// scoping to the caller's own customer, availability badges never leak raw ATP,
// and staff-only commands reject a customer ctx.
import { describe, it, expect, beforeAll } from "vitest";
import { admin, allowFractionalOrders, ins, makeBrewery, makeStaffCtx, makeCustomerUser, asUser, seedCatalog, seedLocation, seedCustomer, pgSession, priceSku, sql, orderLineBaseline } from "./helpers";
import { runCommand } from "../lib/commands/registry";
import { breweryDate } from "../lib/date-format";
import "../lib/commands/all";

let b: { id: string }, adminCtx: Awaited<ReturnType<typeof makeStaffCtx>>;
let customerId: string, shipToId: string, saleChannelId: string, skuId: string, warehouseId: string, warehouseBinId: string;
let customerEmail: string;
let custCtx: { db: Awaited<ReturnType<typeof asUser>>; userId: string; breweryId: string; roles: ["customer"]; customerId: string };

beforeAll(async () => {
  b = await makeBrewery();
  allowFractionalOrders(b.id);
  adminCtx = await makeStaffCtx(b.id, "admin");
  ({ id: warehouseId, binId: warehouseBinId } = await seedLocation(b.id));
  const cat = await seedCatalog(b.id);
  skuId = cat.skuId;
  ({ customerId, shipToId, saleChannelId } = await seedCustomer(b.id));
  await priceSku(b.id, { saleChannelId, brandId: cat.brandId, formatId: cat.formatId, cents: 3600 });
  // Put stock on hand so the "in" badge tier is reachable.
  const { data: loc } = await admin.from("locations").select("id").eq("id", warehouseId).single();
  await ins("inventory_movements", {
    brewery_id: b.id, sku_id: skuId, location_id: loc!.id, bin_id: warehouseBinId, qty: 100, bbl: 100 * 0.0645,
    type: "production_in", created_by: adminCtx.userId,
  });
  const custUser = await makeCustomerUser(customerId);
  customerEmail = custUser.email;
  const db = await asUser(custUser.email);
  custCtx = { db, userId: custUser.id, breweryId: b.id, roles: ["customer"], customerId };
});

/** The test brewery's today, in its own time zone. */
const breweryToday = async () => breweryDate((await admin.from("breweries").select("timezone").eq("id", b.id).single()).data!.timezone);

describe("portal commands", () => {
  it("rejects fractional packaged quantities at the command and direct RPC boundaries", async () => {
    const configured = await seedLocation(b.id, { name: "Whole units WH" });
    await runCommand("set_portal_fulfillment_source", { locationId: configured.id }, adminCtx);
    await expect(runCommand("portal_create_order", {
      shipToId, lines: [{ skuId, qty: 0.5 }],
    }, custCtx)).rejects.toThrow();

    const direct = await custCtx.db.rpc("portal_create_order", {
      p_brewery: b.id,
      p_customer: customerId,
      p_ship_to: shipToId,
      p_po: null,
      p_note: null,
      p_lines: [{ sku_id: skuId, qty: 0.5 }],
      p_request_id: crypto.randomUUID(),
      p_requested: null,
    });
    expect(direct.error?.message).toMatch(/whole packaged units/);

    const made = await runCommand("portal_create_order", {
      shipToId, lines: [{ skuId, qty: 1 }],
    }, custCtx) as { order_id: string };
    const update = await custCtx.db.rpc("update_draft_order", {
      p_order: made.order_id,
      p_ship_to: null,
      p_requested: null,
      p_po: null,
      p_note: null,
      p_lines: [{ sku_id: skuId, qty: 1.5 }],
      p_request_id: crypto.randomUUID(),
      p_clear_requested: false,
      p_expected_brewery: b.id,
      p_expected_customer: customerId,
    });
    expect(update.error?.message).toMatch(/whole packaged units/);
    const omittedScope = await custCtx.db.rpc("update_draft_order", {
      p_order: made.order_id,
      p_ship_to: null,
      p_requested: null,
      p_po: null,
      p_note: null,
      p_lines: [{ sku_id: skuId, qty: 1.5 }],
      p_request_id: crypto.randomUUID(),
      p_clear_requested: false,
    });
    expect(omittedScope.error?.message).toMatch(/whole packaged units/);
    const persisted = await admin.from("order_lines").select("qty_ordered").eq("order_id", made.order_id);
    expect(persisted.data).toEqual([{ qty_ordered: 1 }]);
  });

  it("keeps staff fractional edits for a user who also belongs to the order customer", async () => {
    const dualCtx = await makeStaffCtx(b.id, "sales");
    await admin.from("customer_users").insert({ customer_id: customerId, user_id: dualCtx.userId });
    const made = await runCommand("create_order", {
      kind: "wholesale",
      customerId,
      shipToId,
      fromLocationId: warehouseId,
      lines: [{ skuId, qty: 1.25 }],
    }, dualCtx) as { order_id: string };

    const requestId = crypto.randomUUID();
    const portalAttempt = await dualCtx.db.rpc("update_draft_order", {
      p_order: made.order_id,
      p_ship_to: shipToId,
      p_requested: null,
      p_po: null,
      p_note: null,
      p_lines: [{ sku_id: skuId, qty: 1.5 }],
      p_request_id: requestId,
      p_clear_requested: false,
      p_expected_brewery: b.id,
      p_expected_customer: customerId,
    });
    expect(portalAttempt.error?.message).toMatch(/whole packaged units/);

    const execution = { requestId, correlationId: crypto.randomUUID() };
    const input = { orderId: made.order_id, shipToId, lines: [{ skuId, qty: 2.5 }] };
    const changed = await runCommand("update_draft_order", input, dualCtx, execution);
    expect(await runCommand("update_draft_order", input, dualCtx, execution)).toEqual(changed);
    const persisted = await admin.from("order_lines").select("qty_ordered").eq("order_id", made.order_id);
    expect(persisted.data).toEqual([{ qty_ordered: 2.5 }]);
    const events = await admin.from("order_events").select("event").eq("order_id", made.order_id).eq("event", "updated");
    expect(events.data).toHaveLength(1);
  });

  it("derives trusted order fields from the configured fulfillment source and the authenticated customer", async () => {
    const configured = await seedLocation(b.id, { name: "Configured WH" });
    await runCommand("set_portal_fulfillment_source", { locationId: configured.id }, adminCtx);
    const created = await runCommand("portal_create_order", {
      shipToId, poNumber: "PO-1", note: "dock after 9", lines: [{ skuId, qty: 3 }],
    }, custCtx) as { order_id: string };
    const { data: order } = await admin.from("orders")
      .select("brewery_id, customer_id, ship_to_id, from_location_id, sale_channel_id, created_by, kind, status, po_number, note")
      .eq("id", created.order_id).single();
    const { data: line } = await admin.from("order_lines").select("unit_price_cents").eq("order_id", created.order_id).single();
    const { data: event } = await admin.from("order_events").select("actor, event").eq("order_id", created.order_id).eq("event", "created").single();
    expect(order).toMatchObject({
      brewery_id: b.id, customer_id: customerId, ship_to_id: shipToId, from_location_id: configured.id,
      created_by: custCtx.userId, kind: "wholesale", status: "draft", po_number: "PO-1", note: "dock after 9",
    });
    expect(order!.sale_channel_id).not.toBeNull();
    expect(line!.unit_price_cents).toBe(3600);
    expect(event).toEqual({ actor: custCtx.userId, event: "created" });

    await runCommand("portal_update_draft_order", { orderId: created.order_id, expectedLines: orderLineBaseline(created.order_id), poNumber: "PO-2", note: "revised", lines: [{ skuId, qty: 4 }], }, custCtx);
    const { data: updated } = await admin.from("orders").select("po_number, note, status").eq("id", created.order_id).single();
    expect(updated).toEqual({ po_number: "PO-2", note: "revised", status: "draft" });

    // Omitted PO/note leave the saved values alone; an empty string clears them
    // (the cart sends the fields verbatim on update for exactly this reason).
    await runCommand("portal_update_draft_order", { orderId: created.order_id, expectedLines: orderLineBaseline(created.order_id), lines: [{ skuId, qty: 5 }] }, custCtx);
    const { data: kept } = await admin.from("orders").select("po_number, note").eq("id", created.order_id).single();
    expect(kept).toEqual({ po_number: "PO-2", note: "revised" });
    await runCommand("portal_update_draft_order", { orderId: created.order_id, expectedLines: orderLineBaseline(created.order_id), poNumber: "", note: "", lines: [{ skuId, qty: 5 }] }, custCtx);
    const { data: cleared } = await admin.from("orders").select("po_number, note").eq("id", created.order_id).single();
    expect(cleared).toEqual({ po_number: "", note: "" });

    // The legacy submit path places the saved draft without replacing its lines.
    await runCommand("portal_submit_order", { orderId: created.order_id }, custCtx);
    const { data: after } = await admin.from("orders").select("status").eq("id", created.order_id).single();
    expect(after!.status).toBe("submitted");
    const { data: submittedLines } = await admin.from("order_lines").select("sku_id, qty_ordered").eq("order_id", created.order_id);
    expect(submittedLines).toEqual([{ sku_id: skuId, qty_ordered: 5 }]);
  });

  it("persists, preserves when omitted, and explicitly clears the requested date", async () => {
    const made = await runCommand("portal_create_order", { shipToId, requestedShipDate: "2026-10-01", lines: [{ skuId, qty: 2 }] }, custCtx) as { order_id: string };
    const read = async () => (await runCommand("portal_order", { orderId: made.order_id }, custCtx) as { order: { requested_ship_date: string | null } }).order.requested_ship_date;
    expect(await read()).toBe("2026-10-01");
    await runCommand("portal_update_draft_order", { orderId: made.order_id, expectedLines: orderLineBaseline(made.order_id), lines: [{ skuId, qty: 3 }] }, custCtx);
    expect(await read()).toBe("2026-10-01");
    await runCommand("portal_update_draft_order", { orderId: made.order_id, expectedLines: orderLineBaseline(made.order_id), requestedShipDate: "2026-10-02", lines: [{ skuId, qty: 3 }] }, custCtx);
    expect(await read()).toBe("2026-10-02");
    const oldCaller = await adminCtx.db.rpc("update_draft_order", { p_order: made.order_id, p_ship_to: null, p_requested: null, p_po: null, p_note: null, p_lines: [{ sku_id: skuId, qty: 3 }], p_request_id: crypto.randomUUID() });
    expect(oldCaller.error).toBeNull();
    expect(await read()).toBe("2026-10-02");
    await runCommand("portal_update_draft_order", { orderId: made.order_id, expectedLines: orderLineBaseline(made.order_id), requestedShipDate: null, lines: [{ skuId, qty: 3 }] }, custCtx);
    expect(await read()).toBeNull();
  });

  it("injects committed response loss, reloads, and replays exact create/submit identities with one SQL effect", async () => {
    const marker = `LOSS-${crypto.randomUUID().slice(0, 8)}`;
    const input = { shipToId, poNumber: marker, lines: [{ skuId, qty: 2 }] };
    const create = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const loseResponseAfterCommit = async (name: string, value: Record<string, unknown>, execution: typeof create) => {
      await runCommand(name, value, custCtx, execution);
      throw new Error("injected transport loss after commit");
    };
    await expect(loseResponseAfterCommit("portal_create_order", input, create))
      .rejects.toThrow("injected transport loss after commit");

    const reloadedCtx = { ...custCtx, db: await asUser(customerEmail) };
    const recovered = await runCommand("portal_create_order", input, reloadedCtx, create) as { order_id: string };
    const submit = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    await expect(loseResponseAfterCommit("portal_submit_order", { orderId: recovered.order_id }, submit))
      .rejects.toThrow("injected transport loss after commit");
    expect(await runCommand("portal_submit_order", { orderId: recovered.order_id }, reloadedCtx, submit))
      .toEqual({ order_id: recovered.order_id });

    expect(sql(`select id::text from public.orders where po_number='${marker}'`)).toEqual([recovered.order_id]);
    expect(sql(`select request_id::text from private.command_requests
      where request_id in ('${create.requestId}','${submit.requestId}') order by request_id`))
      .toEqual([create.requestId, submit.requestId].sort());
    const events = await admin.from("order_events").select("event").eq("order_id", recovered.order_id);
    expect(events.data?.map(e => e.event).sort()).toEqual(["created", "submitted"]);
  });

  it("recovers a definitive submit failure by editing, reviewing, and retrying the exact saved draft", async () => {
    const alternate = await ins("ship_tos", {
      brewery_id: b.id,
      customer_id: customerId,
      label: "alternate",
      address1: "2 Main St",
      city: "Town",
      state: "PA",
      zip: "19101",
    });
    const made = await runCommand("portal_create_order", {
      shipToId,
      poNumber: "BEFORE",
      note: "before",
      lines: [{ skuId, qty: 1 }],
    }, custCtx) as { order_id: string };

    await expect(runCommand("portal_submit_order", {
      orderId: made.order_id,
      expectedIdentity: { actorId: crypto.randomUUID(), customerId },
    }, custCtx)).rejects.toThrow(/account changed/);
    expect((await admin.from("orders").select("status").eq("id", made.order_id).single()).data?.status).toBe("draft");

    const reviewed = {
      shipToId: alternate.id,
      poNumber: "AFTER",
      note: "edited after definitive failure",
      requestedShipDate: "2099-10-03",
      lines: [{ skuId, qty: 4 }],
    };
    await runCommand("portal_update_draft_order", { orderId: made.order_id, expectedLines: orderLineBaseline(made.order_id), ...reviewed }, custCtx);
    const quote = await runCommand("portal_quote_order", reviewed, custCtx) as { quoteId: string; lines: { skuId: string; qty: number }[] };
    expect(quote.lines).toMatchObject([{ skuId, qty: 4 }]);
    await runCommand("portal_submit_quote", { quoteId: quote.quoteId, orderId: made.order_id, expectedLines: orderLineBaseline(made.order_id) }, custCtx);

    expect((await admin.from("orders")
      .select("status,ship_to_id,po_number,note,requested_ship_date")
      .eq("id", made.order_id).single()).data).toEqual({
        status: "submitted",
        ship_to_id: alternate.id,
        po_number: "AFTER",
        note: "edited after definitive failure",
        requested_ship_date: "2099-10-03",
      });
    expect((await admin.from("order_lines").select("sku_id,qty_ordered").eq("order_id", made.order_id)).data)
      .toEqual([{ sku_id: skuId, qty_ordered: 4 }]);
  });

  it("refuses other-customer and cross-tenant draft reads and writes", async () => {
    for (const brewery of [b, await makeBrewery()]) {
      const other = await seedCustomer(brewery.id, { name: `Other-${crypto.randomUUID()}` });
      const location = await seedLocation(brewery.id, { name: `Foreign WH-${crypto.randomUUID()}` });
      const { data: order, error } = await admin.from("orders").insert({ sale_channel_id: other.saleChannelId, from_location_id: location.id, brewery_id: brewery.id, kind: "wholesale", customer_id: other.customerId, ship_to_id: other.shipToId, created_by: adminCtx.userId }).select("id").single();
      expect(error).toBeNull();
      await expect(runCommand("portal_order", { orderId: order!.id }, custCtx)).rejects.toMatchObject({ code: "not_found" });
      await expect(runCommand("portal_update_draft_order", { orderId: order!.id, expectedLines: orderLineBaseline(order!.id), lines: [{ skuId, qty: 1 }] }, custCtx)).rejects.toThrow();
      await expect(runCommand("portal_submit_order", { orderId: order!.id }, custCtx)).rejects.toThrow();
    }
  });

  it("binds an uncertain request to the original actor at verified dispatch", async () => {
    const secondUser = await makeCustomerUser(customerId);
    const second = { ...custCtx, db: await asUser(secondUser.email), userId: secondUser.id };
    const input = { shipToId, lines: [{ skuId, qty: 1 }], expectedIdentity: { actorId: custCtx.userId, customerId } };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const made = await runCommand("portal_create_order", input, custCtx, execution) as { order_id: string }; // response lost
    await expect(runCommand("portal_create_order", input, second, execution)).rejects.toThrow(/account changed/);
    const replay = await runCommand("portal_create_order", input, custCtx, execution);
    expect(replay).toEqual(made);
    const madeByB = await admin.from("orders").select("id").eq("created_by", second.userId);
    expect(madeByB.data).toEqual([]);
    // Same request ID under B is still unclaimed after the rejection.
    const other = await runCommand("portal_create_order", { ...input, expectedIdentity: { actorId: second.userId, customerId } }, second, execution) as { order_id: string };
    expect(other.order_id).not.toBe(made.order_id);
    for (const name of ["portal_update_draft_order", "portal_submit_order"]) {
      await expect(runCommand(name, { ...input, orderId: made.order_id }, second)).rejects.toThrow(/account changed/);
    }
  });

  it("exposes only the configured customer-facing fulfillment source", async () => {
    const account = await runCommand("get_portal_account", {}, custCtx) as { fulfillmentSource: { id: string; name: string } | null };
    expect(account.fulfillmentSource).toMatchObject({ name: "Configured WH" });
    assert(account.fulfillmentSource);
    const previous = account.fulfillmentSource.id;
    await admin.from("breweries").update({ portal_fulfillment_location_id: null }).eq("id", b.id);
    try { expect((await runCommand("get_portal_account", {}, custCtx) as { fulfillmentSource: { id: string; name: string } | null }).fulfillmentSource).toBeNull(); }
    finally { await admin.from("breweries").update({ portal_fulfillment_location_id: previous }).eq("id", b.id); }
  });

  it.each([
    { name: "buyer", staffRoles: [] },
    { name: "staff buyer", staffRoles: ["admin" as const] },
  ])("requires warehouse use on the saved source for a $name without changing exact retries", async ({ staffRoles }) => {
    const brewery = await makeBrewery();
    const staff = await makeStaffCtx(brewery.id, "admin");
    const customer = await seedCustomer(brewery.id);
    const user = await makeCustomerUser(customer.customerId);
    if (staffRoles.length) {
      await admin.from("brewery_users").insert({ brewery_id: brewery.id, user_id: user.id, roles: staffRoles }).throwOnError();
    }
    const buyer = {
      db: await asUser(user.email), userId: user.id, breweryId: brewery.id,
      roles: ["customer" as const], customerId: customer.customerId,
    };
    await seedLocation(brewery.id, { name: "A different warehouse" });
    const source = await seedLocation(brewery.id, { name: "Z saved source" });
    await runCommand("set_portal_fulfillment_source", { locationId: source.id }, staff);
    const catalog = await seedCatalog(brewery.id);
    await priceSku(brewery.id, {
      saleChannelId: customer.saleChannelId, brandId: catalog.brandId, formatId: catalog.formatId, cents: 3600,
    });
    const input = { shipToId: customer.shipToId, lines: [{ skuId: catalog.skuId, qty: 1 }] };
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const draft = await runCommand("portal_create_order", input, buyer, execution);
    expect(await runCommand("get_portal_account", {}, buyer))
      .toMatchObject({ fulfillmentSource: { id: source.id, name: source.name } });

    await runCommand("update_location", {
      locationId: source.id, name: source.name, uses: ["taproom", "storage"],
    }, staff);
    expect(await runCommand("get_portal_account", {}, buyer)).toMatchObject({ fulfillmentSource: null });
    await expect(runCommand("portal_quote_order", input, buyer))
      .rejects.toThrow(/portal fulfillment source is not configured/);
    expect(await runCommand("portal_create_order", input, buyer, execution)).toEqual(draft);
    const saved = await admin.from("breweries").select("portal_fulfillment_location_id").eq("id", brewery.id).single().throwOnError();
    expect(saved.data).toEqual({ portal_fulfillment_location_id: source.id });

    await runCommand("update_location", {
      locationId: source.id, name: source.name, uses: ["taproom", "warehouse", "storage"],
    }, staff);
    expect(await runCommand("get_portal_account", {}, buyer))
      .toMatchObject({ fulfillmentSource: { id: source.id, name: source.name } });
    expect(await runCommand("portal_quote_order", input, buyer))
      .toMatchObject({ source: { id: source.id, name: source.name } });
  });

  it("serves staff who are also customers the configured source and only active SKUs (#420)", async () => {
    // Staff RLS sees every location and every SKU, so the portal cannot lean on RLS to narrow either.
    const staff = await makeStaffCtx(b.id, "admin");
    await admin.from("customer_users").insert({ customer_id: customerId, user_id: staff.userId });
    const dual = { ...staff, roles: ["customer" as const], customerId };
    const source = await seedLocation(b.id, { name: "Dual source WH" });
    await runCommand("set_portal_fulfillment_source", { locationId: source.id }, adminCtx);
    const account = await runCommand("get_portal_account", {}, dual) as { fulfillmentSource: { id: string } | null };
    expect(account.fulfillmentSource).toMatchObject({ id: source.id });

    const retired = await seedCatalog(b.id, { product: "Retired", sku: "Retired" });
    await priceSku(b.id, { saleChannelId, brandId: retired.brandId, formatId: retired.formatId, cents: 3600 });
    await admin.from("skus").update({ active: false }).eq("id", retired.skuId);
    const rows = await runCommand("portal_catalog", {}, dual) as { skuId: string }[];
    expect(rows.map((r) => r.skuId)).toContain(skuId);
    expect(rows.map((r) => r.skuId)).not.toContain(retired.skuId);
  });

  it("checks the active customer and brewery inside update/submit even when the actor owns both accounts", async () => {
    for (const brewery of [b, await makeBrewery()]) {
      const target = await seedCustomer(brewery.id, { name: `Owned-${crypto.randomUUID()}` });
      await admin.from("customer_users").insert({ customer_id: target.customerId, user_id: custCtx.userId });
      const targetCtx = { ...custCtx, breweryId: brewery.id, customerId: target.customerId };
      const catalog = await seedCatalog(brewery.id, { product: `Target-${crypto.randomUUID()}`, format: `Target format-${crypto.randomUUID()}` });
      await priceSku(brewery.id, { saleChannelId: target.saleChannelId, brandId: catalog.brandId, formatId: catalog.formatId, cents: 2000 });
      const wh = await seedLocation(brewery.id, { name: `Target WH-${crypto.randomUUID()}` });
      await admin.from("breweries").update({ portal_fulfillment_location_id: wh.id }).eq("id", brewery.id);
      const made = await runCommand("portal_create_order", { shipToId: target.shipToId, lines: [{ skuId: catalog.skuId, qty: 1 }] }, targetCtx) as { order_id: string };
      const update = { orderId: made.order_id, expectedLines: orderLineBaseline(made.order_id), lines: [{ skuId: catalog.skuId, qty: 2 }] };
      const updateExecution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
      const wrongIdentity = { actorId: custCtx.userId, customerId };
      await expect(runCommand("portal_update_draft_order", { ...update, expectedIdentity: wrongIdentity }, custCtx, updateExecution)).rejects.toThrow(/permission denied/);
      const unchanged = await admin.from("order_lines").select("qty_ordered").eq("order_id", made.order_id);
      expect(unchanged.data).toEqual([{ qty_ordered: 1 }]);
      // Reuse the refused ID under the proper scope: rejection must not claim it.
      const changed = await runCommand("portal_update_draft_order", update, targetCtx, updateExecution);
      expect(await runCommand("portal_update_draft_order", update, targetCtx, updateExecution)).toEqual(changed);
      const submitExecution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
      await expect(runCommand("portal_submit_order", { orderId: made.order_id, expectedIdentity: wrongIdentity }, custCtx, submitExecution)).rejects.toThrow(/permission denied/);
      expect((await admin.from("orders").select("status").eq("id", made.order_id).single()).data?.status).toBe("draft");
      const submitted = await runCommand("portal_submit_order", { orderId: made.order_id }, targetCtx, submitExecution);
      expect(await runCommand("portal_submit_order", { orderId: made.order_id }, targetCtx, submitExecution)).toEqual(submitted);
      // A prior update still replays after the order is no longer a draft.
      expect(await runCommand("portal_update_draft_order", update, targetCtx, updateExecution)).toEqual(changed);
      const events = await admin.from("order_events").select("event").eq("order_id", made.order_id);
      expect(events.data?.map(e => e.event).sort()).toEqual(["created", "submitted", "updated"]);
    }
  });

  it("rejects a ship-to that belongs to another customer", async () => {
    const other = await seedCustomer(b.id, { name: "Foreign Bar", saleChannelId });
    await expect(runCommand("portal_create_order", { shipToId: other.shipToId, lines: [{ skuId, qty: 1 }] }, custCtx))
      .rejects.toThrow(/ship-to not found/);
  });

  it("rejects a sku that is not priced on the caller's sale channel or is inactive", async () => {
    const unpriced = await seedCatalog(b.id, { product: "Unpriced", sku: "keg", packageType: "keg", bblPerUnit: 0.5 });
    await expect(runCommand("portal_create_order", { shipToId, lines: [{ skuId: unpriced.skuId, qty: 1 }] }, custCtx))
      .rejects.toThrow(/not active and priced/);
    await admin.from("skus").update({ active: false }).eq("id", skuId);
    await expect(runCommand("portal_create_order", { shipToId, lines: [{ skuId, qty: 1 }] }, custCtx))
      .rejects.toThrow(/not active and priced/);
    await admin.from("skus").update({ active: true }).eq("id", skuId);
  });

  it("update_draft_order enforces the portal invariants at the RPC, not only in zod", async () => {
    // PR #29 review: the DB is the write boundary. A customer calling the RPC
    // directly must not be able to leave a zero-line draft or price an inactive sku.
    const created = await runCommand("portal_create_order", { shipToId, lines: [{ skuId, qty: 1 }] }, custCtx) as { order_id: string };
    const empty = await custCtx.db.rpc("update_draft_order", {
      p_order: created.order_id, p_ship_to: null, p_requested: null, p_po: null, p_note: null,
      p_lines: [], p_request_id: crypto.randomUUID(), p_expected_lines: orderLineBaseline(created.order_id),
    });
    expect(empty.error?.message).toMatch(/at least one line/);
    const { data: lines } = await admin.from("order_lines").select("id").eq("order_id", created.order_id);
    expect(lines).toHaveLength(1);

    await admin.from("skus").update({ active: false }).eq("id", skuId);
    const inactive = await custCtx.db.rpc("update_draft_order", {
      p_order: created.order_id, p_ship_to: null, p_requested: null, p_po: null, p_note: null,
      p_lines: [{ sku_id: skuId, qty: 2 }], p_request_id: crypto.randomUUID(), p_expected_lines: orderLineBaseline(created.order_id),
    });
    await admin.from("skus").update({ active: true }).eq("id", skuId);
    expect(inactive.error?.message).toMatch(/not active and priced/);
  });

  it("ignores any client-supplied price: the line price is always the grid price", async () => {
    const created = await runCommand("portal_create_order", {
      shipToId, lines: [{ skuId, qty: 1, unitPriceCents: 1 } as unknown as { skuId: string; qty: number }],
    }, custCtx) as { order_id: string };
    const { data: line } = await admin.from("order_lines").select("unit_price_cents").eq("order_id", created.order_id).single();
    expect(line!.unit_price_cents).toBe(3600);
  });

  it("fails closed when the brewery has no portal fulfillment source", async () => {
    const { data: b2 } = await admin.from("breweries").select("portal_fulfillment_location_id").eq("id", b.id).single();
    await admin.from("breweries").update({ portal_fulfillment_location_id: null }).eq("id", b.id);
    await expect(runCommand("portal_create_order", { shipToId, lines: [{ skuId, qty: 1 }] }, custCtx))
      .rejects.toThrow(/fulfillment source is not configured/);
    await admin.from("breweries").update({ portal_fulfillment_location_id: b2!.portal_fulfillment_location_id }).eq("id", b.id);
  });

  it("portal_catalog returns priced skus with a coarse badge and never raw ATP quantities", async () => {
    const rows = await runCommand("portal_catalog", {}, custCtx) as Record<string, unknown>[];
    expect(rows.length).toBeGreaterThan(0);
    const row = rows.find(r => r.skuId === skuId)!;
    expect(row.unitPriceCents).toBe(3600);
    expect(["in", "low", "out"]).toContain(row.badge);
    expect(Object.keys(row)).not.toContain("qty");
  });

  // #755: the badge aggregates must read only the caller's brewery ledger and
  // allocations. A whole-table aggregate reads at least the foreign rows. Seq
  // scans are off so the count reflects the query's filter, not the planner's
  // table-size guess.
  it("portal_availability reads only the caller's brewery movements and allocations", async () => {
    const other = await makeBrewery();
    const foreign = await seedCatalog(other.id, { sku: "Busy SKU" });
    const foreignLoc = await seedLocation(other.id);
    const foreignRows = 200;
    // Rows read = heap rows from seq scans + index entries returned by any of the
    // table's indexes (an index-only scan never shows up in idx_tup_fetch).
    const reads = (table: string) => `select pg_stat_get_xact_tuples_returned(i.indrelid)
        + sum(pg_stat_get_xact_tuples_returned(i.indexrelid)) as n
      from pg_index i where i.indrelid = 'public.${table}'::regclass group by i.indrelid`;
    const read = sql(`begin;
      insert into public.inventory_movements (brewery_id, sku_id, location_id, bin_id, qty, bbl, type, created_by)
      select '${other.id}', '${foreign.skuId}', '${foreignLoc.id}', '${foreignLoc.binId}', 1, 0.0645, 'production_in', '${adminCtx.userId}'
      from generate_series(1, ${foreignRows});
      -- one open standing allocation per (location, sku), so spread them over new SKUs
      -- (a SKU is one brand x format, so each needs its own brand)
      with br as (
        insert into public.brands (brewery_id, name)
        select '${other.id}', 'Busy ' || g from generate_series(1, ${foreignRows}) g returning id, name
      ), s as (
        insert into public.skus (brewery_id, brand_id, format_id, name)
        select '${other.id}', br.id, '${foreign.formatId}', br.name from br
        returning id)
      insert into public.allocations (brewery_id, sku_id, qty, source, ref)
      select '${other.id}', s.id, 1, 'taproom_standing', '${foreignLoc.id}' from s;
      select m.n as moves_before, a.n as allocs_before from (${reads("inventory_movements")}) m, (${reads("allocations")}) a \\gset
      set local enable_seqscan = off;
      select set_config('request.jwt.claims', json_build_object('sub', '${custCtx.userId}', 'role', 'authenticated')::text, true);
      set local role authenticated;
      select count(*) from public.portal_availability('${customerId}');
      reset role;
      select (n - :moves_before)::text from (${reads("inventory_movements")}) r;
      select (n - :allocs_before)::text from (${reads("allocations")}) r;
      rollback;`, true).slice(-2).map(Number);
    expect(read[0]).toBeLessThan(foreignRows);
    expect(read[1]).toBeLessThan(foreignRows);
  });

  it("portal_availability leaves out our own kegs on tap", async () => {
    const keg = await seedCatalog(b.id, { product: "Badge keg", sku: "Badge keg", packageType: "keg", bblPerUnit: .5 });
    await priceSku(b.id, { saleChannelId, brandId: keg.brandId, formatId: keg.formatId, cents: 9900 });
    const badge = `select badge from public.portal_availability('${customerId}') where sku_id = '${keg.skuId}'`;
    const asBuyer = `select set_config('request.jwt.claims', json_build_object('sub', '${custCtx.userId}', 'role', 'authenticated')::text, true); set local role authenticated;`;
    const rows = sql(`begin;
      insert into public.inventory_movements (brewery_id, sku_id, location_id, bin_id, qty, bbl, type, created_by)
      values ('${b.id}', '${keg.skuId}', '${warehouseId}', '${warehouseBinId}', 1, .5, 'production_in', '${adminCtx.userId}');
      ${asBuyer} ${badge}; reset role;
      insert into public.tap_intervals (brewery_id, location_id, sku_id, nominal_bbl, opening_fill, not_in_inventory, opened_by)
      values ('${b.id}', '${warehouseId}', '${keg.skuId}', .5, 1, false, '${adminCtx.userId}');
      ${asBuyer} ${badge};
      rollback;`, true).filter(row => ["in", "low", "out"].includes(row));
    expect(rows).toEqual(["low", "out"]);
  });

  // #755 rewrote the aggregate; pin the badge contract it must keep: on hand
  // minus open allocations, allocation-only SKUs included, and no rows for a
  // customer the caller does not belong to.
  it("portal_availability badges on-hand minus open allocations for the caller only", async () => {
    const own = await seedCatalog(b.id, { product: "Badge", sku: "Badge" });
    const low = await seedCatalog(b.id, { product: "Badge low", sku: "Badge low" });
    const allocOnly = await seedCatalog(b.id, { product: "Badge alloc only", sku: "Badge alloc only" });
    for (const catalog of [own, low, allocOnly]) {
      await priceSku(b.id, { saleChannelId, brandId: catalog.brandId, formatId: catalog.formatId, cents: 3600 });
    }
    const outsider = await seedCustomer((await makeBrewery()).id);
    const rows = sql(`begin;
      insert into public.inventory_movements (brewery_id, sku_id, location_id, bin_id, qty, bbl, type, created_by)
      select '${b.id}', id, '${warehouseId}', '${warehouseBinId}', q, q * 0.0645, 'production_in', '${adminCtx.userId}'
      from (values ('${own.skuId}'::uuid, 30), ('${low.skuId}'::uuid, 25)) v(id, q);
      insert into public.allocations (brewery_id, sku_id, qty, source, ref)
      select '${b.id}', id, q, 'taproom_standing', '${warehouseId}'
      from (values ('${low.skuId}'::uuid, 10), ('${allocOnly.skuId}'::uuid, 5)) v(id, q);
      select set_config('request.jwt.claims', json_build_object('sub', '${custCtx.userId}', 'role', 'authenticated')::text, true);
      set local role authenticated;
      select s.name || ':' || a.badge from public.portal_availability('${customerId}') a
        join (values ('${own.skuId}'::uuid, 'Badge'), ('${low.skuId}'::uuid, 'Badge low'), ('${allocOnly.skuId}'::uuid, 'Badge alloc only')) s(id, name)
        on s.id = a.sku_id order by s.name;
      select 'outsider:' || count(*) from public.portal_availability('${outsider.customerId}');
      rollback;`, true).slice(1); // first line is set_config's echo
    expect(rows).toEqual(["Badge:in", "Badge alloc only:out", "Badge low:low", "outsider:0"]);
  });

  it("portal_catalog uses only the selected customer's brewery and sale channel", async () => {
    const { data: otherChannel } = await admin.from("sale_channels").select("id").eq("brewery_id", b.id).eq("name", "DTC").single();
    const sameBrewery = await seedCustomer(b.id, { name: "DTC account", saleChannelId: otherChannel!.id });
    await admin.from("customer_users").insert({ customer_id: sameBrewery.customerId, user_id: custCtx.userId });
    const selectedCatalog = await admin.from("skus").select("brand_id, format_id").eq("id", skuId).single();
    await priceSku(b.id, { saleChannelId: otherChannel!.id, brandId: selectedCatalog.data!.brand_id, formatId: selectedCatalog.data!.format_id, cents: 9900 });

    const otherBrewery = await makeBrewery();
    const foreignCatalog = await seedCatalog(otherBrewery.id, { sku: "Foreign SKU" });
    const foreignCustomer = await seedCustomer(otherBrewery.id);
    await admin.from("customer_users").insert({ customer_id: foreignCustomer.customerId, user_id: custCtx.userId });
    await priceSku(otherBrewery.id, { saleChannelId: foreignCustomer.saleChannelId, brandId: foreignCatalog.brandId, formatId: foreignCatalog.formatId, cents: 7700 });

    const rows = await runCommand("portal_catalog", {}, custCtx) as { skuId: string; unitPriceCents: number }[];
    expect(rows.filter(row => row.skuId === skuId)).toEqual([{ skuId, name: "IPA case", product: "IPA", brandAlias: null, formatName: expect.any(String), unitPriceCents: 3600, badge: expect.any(String), releases: [], packageType: "can", kegSize: null, unitsPerCase: null, palletFit: null, palletFitMixed: null, bblPerUnit: 0.0645, packagingLb: 0, heightIn: null }]);
    expect(rows.some(row => row.skuId === foreignCatalog.skuId)).toBe(false);
  });

  it("portal_orders lists only the caller's own orders; portal_invoices only their invoices", async () => {
    const otherCustomer = await seedCustomer(b.id, { name: "Other Bar", saleChannelId });
    const { error } = await admin.from("orders").insert({ brewery_id: b.id, kind: "wholesale", customer_id: otherCustomer.customerId, ship_to_id: otherCustomer.shipToId, from_location_id: warehouseId, sale_channel_id: otherCustomer.saleChannelId, created_by: adminCtx.userId });
    expect(error).toBeNull();

    const { rows: orders } = await runCommand("portal_orders", {}, custCtx) as { rows: { customer_id: string }[] };
    expect(orders.length).toBeGreaterThan(0);
    expect(orders.every(o => o.customer_id === customerId)).toBe(true);

    const { data: inv } = await admin.from("invoices").insert({ brewery_id: b.id, customer_id: customerId, kind: "invoice" }).select().single();
    await admin.from("invoices").insert({ brewery_id: b.id, customer_id: otherCustomer.customerId, kind: "invoice" });

    const { rows: invoices } = await runCommand("portal_invoices", {}, custCtx) as { rows: { id: string; customer_id: string }[] };
    expect(invoices.some(i => i.id === inv!.id)).toBe(true);
    expect(invoices.every(i => i.customer_id === customerId)).toBe(true);
  });

  it("staff-only commands reject a customer ctx", async () => {
    await expect(runCommand("list_orders", {}, custCtx)).rejects.toThrow(/permission denied/);
  });

  it("replays an identical portal order without re-running it", async () => {
    const input = {
      shipToId,
      poNumber: `replay-${crypto.randomUUID()}`,
      lines: [{ skuId, qty: 1 }],
    };
    const execution = {
      requestId: crypto.randomUUID(),
      correlationId: crypto.randomUUID(),
    };
    const first = await runCommand("portal_create_order", input, custCtx, execution) as { order_id: string };

    await admin.from("locations").insert({
      id: "00000000-0000-4000-8000-000000000000",
      brewery_id: b.id,
      name: "Earlier warehouse",
      uses: ["warehouse"],
    });
    const replay = await runCommand("portal_create_order", input, custCtx, execution);

    expect(replay).toEqual(first);
    const orders = await admin.from("orders").select("id").eq("id", first.order_id);
    expect(orders.data).toHaveLength(1);
  });

  it("uses the configured warehouse rather than an arbitrary warehouse", async () => {
    const created = await runCommand("portal_create_order", {
      shipToId, lines: [{ skuId, qty: 1 }],
    }, custCtx) as { order_id: string };
    const { data: brewery } = await admin.from("breweries").select("portal_fulfillment_location_id").eq("id", b.id).single();
    const { data: order } = await admin.from("orders").select("from_location_id").eq("id", created.order_id).single();
    expect(brewery!.portal_fulfillment_location_id).not.toBe(warehouseId);
    expect(order!.from_location_id).toBe(brewery!.portal_fulfillment_location_id);
  });
});

describe("one-way keg fee on the portal quote", () => {
  it("quotes the channel fee per one-way keg, counts it before tax, and stamps it on the submitted line", async () => {
    const wh = await seedLocation(b.id, { name: "One-way WH" });
    await runCommand("set_portal_fulfillment_source", { locationId: wh.id }, adminCtx);
    const keg = await seedCatalog(b.id, { product: "Export Pils", sku: "Export Pils one-way sixtel", packageType: "keg", bblPerUnit: 0.1667, format: "One-way sixtel" });
    await priceSku(b.id, { saleChannelId, brandId: keg.brandId, formatId: keg.formatId, cents: 9000 });
    const setFee = (oneWayKegFeeCents: number) => runCommand("upsert_sale_channel", { id: saleChannelId, name: "Wholesale", taxTreatment: "taxable", oneWayKegFeeCents }, adminCtx);
    await setFee(1000);
    const quote = await runCommand("portal_quote_order", { shipToId, lines: [{ skuId: keg.skuId, qty: 3 }, { skuId, qty: 1 }] }, custCtx) as {
      quoteId: string; subtotalCents: number; oneWayFeeCents: number; amountBeforeTaxCents: number;
      oneWayFees: { name: string; qty: number; unitPriceCents: number; amountCents: number }[];
    };
    expect(quote.oneWayFees).toEqual([{ name: "Export Pils one-way sixtel", qty: 3, unitPriceCents: 1000, amountCents: 3000 }]);
    expect(quote.oneWayFeeCents).toBe(3000);
    expect(quote.amountBeforeTaxCents).toBe(quote.subtotalCents + 3000);
    const placed = await runCommand("portal_submit_quote", { quoteId: quote.quoteId }, custCtx) as { order_id: string };
    expect((await admin.from("order_lines").select("one_way_fee_cents").eq("order_id", placed.order_id).eq("sku_id", keg.skuId).single()).data)
      .toEqual({ one_way_fee_cents: 1000 });
    await setFee(0);
  });

  it("refuses a quote whose channel fee changes while the submit waits on the channel row", async () => {
    const wh = await seedLocation(b.id, { name: "Race WH" });
    await runCommand("set_portal_fulfillment_source", { locationId: wh.id }, adminCtx);
    const keg = await seedCatalog(b.id, { product: "Race Pils", sku: "Race Pils one-way sixtel", packageType: "keg", bblPerUnit: 0.1667, format: "Race sixtel" });
    await priceSku(b.id, { saleChannelId, brandId: keg.brandId, formatId: keg.formatId, cents: 9000 });
    await admin.from("sale_channels").update({ one_way_keg_fee_cents: 1000 }).eq("id", saleChannelId).throwOnError();
    const quote = await runCommand("portal_quote_order", { shipToId, lines: [{ skuId: keg.skuId, qty: 1 }] }, custCtx) as { quoteId: string };
    // An admin's fee save holds the channel row; the submit must wait for it and then see the new fee.
    const holder = await pgSession();
    try {
      await holder.query("begin");
      await holder.query("update public.sale_channels set one_way_keg_fee_cents = 2500 where id = $1", [saleChannelId]);
      const submitted = runCommand("portal_submit_quote", { quoteId: quote.quoteId }, custCtx);
      await new Promise(resolve => setTimeout(resolve, 1000));
      await holder.query("commit");
      await expect(submitted).rejects.toThrow(/order details changed/);
    } finally {
      await holder.query("rollback").catch(() => {});
      await admin.from("sale_channels").update({ one_way_keg_fee_cents: 0 }).eq("id", saleChannelId).throwOnError();
    }
  });
});

describe("account and invoice reads", () => {
  it.each([
    { name: "local-only", qbo_total_cents: null, qbo_tax_cents: null, total: -48400 },
    { name: "untaxed", qbo_total_cents: 48400, qbo_tax_cents: 0, total: -48400 },
    { name: "taxed", qbo_total_cents: 51792, qbo_tax_cents: 3392, total: -51792 },
    { name: "zero", qbo_total_cents: 0, qbo_tax_cents: 0, total: 0 },
  ])("preserves provider facts and returns the signed $name credit total to staff and buyers", async ({ name, qbo_total_cents, qbo_tax_cents, total }) => {
    const { customerId } = await seedCustomer(b.id, { name: `Credit buyer ${name}`, saleChannelId });
    const user = await makeCustomerUser(customerId);
    const buyerCtx = { ...custCtx, customerId, userId: user.id, db: await asUser(user.email) };
    const pool = await ins("keg_pools", { brewery_id: b.id, name: `Refund ${name}`, kind: "owned" });
    const invoice = await ins<{ id: string }>("invoices", {
      brewery_id: b.id, customer_id: customerId, kind: "credit_memo", qbo_total_cents, qbo_tax_cents,
    });
    await admin.from("invoice_lines").insert([
      { brewery_id: b.id, invoice_id: invoice.id, kind: "sku", sku_id: skuId, qty: -1, unit_price_cents: 42400, description: "Returned beer" },
      { brewery_id: b.id, invoice_id: invoice.id, kind: "keg_deposit_refund", keg_pool_id: pool.id, keg_size: "half_bbl", qty: -2, unit_price_cents: 3000, description: "Keg deposit refund" },
    ]).throwOnError();
    const staff = await runCommand("list_invoices", { customerId }, adminCtx) as {
      rows: { id: string; total_cents: number; subtotal_cents: number; qbo_total_cents: number | null }[];
    };
    expect(staff.rows.find(row => row.id === invoice.id)).toMatchObject({ total_cents: total, subtotal_cents: -48400, qbo_total_cents });
    const staffDetail = await runCommand("get_invoice", { invoiceId: invoice.id }, adminCtx) as {
      invoice: { qbo_total_cents: number | null; qbo_tax_cents: number | null }; lines: { amount_cents: number }[];
    };
    expect(staffDetail.invoice).toMatchObject({ qbo_total_cents, qbo_tax_cents });
    expect(staffDetail.lines.reduce((sum, line) => sum + line.amount_cents, 0)).toBe(-48400);
    const buyer = await runCommand("portal_invoice", { invoiceId: invoice.id }, buyerCtx) as {
      invoice: { total_cents: number; qbo_total_cents: number | null; qbo_tax_cents: number | null }; lines: { amount_cents: number }[];
    };
    expect(buyer.invoice).toMatchObject({ total_cents: total, qbo_total_cents, qbo_tax_cents });
    expect(buyer.lines.reduce((sum, line) => sum + line.amount_cents, 0)).toBe(-48400);
    const buyerList = await runCommand("portal_invoices", {}, buyerCtx) as {
      rows: { id: string; qbo_total_cents: number | null; qbo_tax_cents: number | null }[];
    };
    // The list exposes provider facts and frozen lines, not a precomputed total.
    expect(buyerList.rows.find(row => row.id === invoice.id)).toMatchObject({ qbo_total_cents, qbo_tax_cents });
  });

  it("portal_invoice carries the brewery's customer-facing phone so the buyer knows who to call", async () => {
    await runCommand("update_brewery", { name: "Demo", timezone: "America/New_York", customerPhone: "(610) 555-0142", readingDueHours: 24 }, adminCtx);
    const { data: inv } = await admin.from("invoices").insert({ brewery_id: b.id, customer_id: customerId, kind: "invoice" }).select("id").single();
    const got = await runCommand("portal_invoice", { invoiceId: inv!.id }, custCtx) as { brewery: { name: string; customer_phone: string | null } };
    expect(got.brewery.customer_phone).toBe("(610) 555-0142");
  });

  it("gives the invoice address to staff who can open an invoice, and to no buyer, Taproom or other brewery", async () => {
    const address = "12 Harbor Street\nPittsburgh, PA 15201";
    await runCommand("update_brewery", { name: "Demo", timezone: "America/New_York", invoiceAddress: address }, adminCtx);
    const { data: inv } = await admin.from("invoices").insert({ brewery_id: b.id, customer_id: customerId, kind: "invoice" }).select("id").single();
    const input = { invoiceId: inv!.id };
    for (const role of ["admin", "sales", "warehouse"] as const) {
      const got = await runCommand("get_invoice", input, await makeStaffCtx(b.id, role)) as { invoice: { breweries: object } };
      expect(got.invoice.breweries, role).toEqual({ name: "Demo", invoice_address: address });
    }
    const taproom = await makeStaffCtx(b.id, "taproom"), outsider = await makeStaffCtx((await makeBrewery()).id);
    for (const ctx of [taproom, outsider]) await expect(runCommand("get_invoice", input, ctx)).rejects.toThrow();
    for (const { db } of [taproom, outsider, custCtx]) {
      expect(await db.from("breweries").select("invoice_address").eq("id", b.id)).toMatchObject({ error: null, data: [] });
    }
    expect((await custCtx.db.from("portal_brewery").select("invoice_address" as "name")).error?.code).toBe("42703");
    expect(JSON.stringify(await runCommand("portal_invoice", input, custCtx))).not.toContain("Harbor Street");
  });

  it("get_portal_account returns the caller's customer, ship-tos, membership and deposits only", async () => {
    const acct = await runCommand("get_portal_account", {}, custCtx) as {
      customer: { id: string; name: string }; shipTos: { id: string; label: string; city: string; state: string }[];
      membership: { userId: string }; deposits: { kegSize: string | null; kegsOnDeposit: number; depositCents: number }[];
    };
    expect(acct.customer.id).toBe(customerId);
    expect(acct.shipTos.map((s) => s.id)).toContain(shipToId);
    expect(acct.membership.userId).toBe(custCtx.userId);
    expect(acct.deposits).toEqual([]);
    expect((acct as { today?: string }).today).toBe(await breweryToday());
  });

  it("refuses a requested date before the brewery's today, at quote and at submit", async () => {
    const configured = await seedLocation(b.id, { name: "Past date WH" });
    await runCommand("set_portal_fulfillment_source", { locationId: configured.id }, adminCtx);
    const today = await breweryToday();
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    await expect(runCommand("portal_quote_order", { shipToId, requestedShipDate: yesterday, lines: [{ skuId, qty: 1 }] }, custCtx))
      .rejects.toThrow(/today or later/);
    // A draft may keep a date that has since passed, but it cannot be submitted with it.
    const draft = await runCommand("portal_create_order", { shipToId, requestedShipDate: yesterday, lines: [{ skuId, qty: 1 }] }, custCtx) as { order_id: string };
    await expect(runCommand("portal_submit_order", { orderId: draft.order_id }, custCtx)).rejects.toThrow(/today or later/);
    expect((await admin.from("orders").select("status").eq("id", draft.order_id).single()).data?.status).toBe("draft");
    const quote = await runCommand("portal_quote_order", { shipToId, requestedShipDate: today, lines: [{ skuId, qty: 1 }] }, custCtx) as { quoteId: string };
    expect(quote.quoteId).toBeTruthy();
    // Staff may still date an order in the past.
    const staffOrder = await runCommand("create_order", { kind: "wholesale", customerId, shipToId, fromLocationId: configured.id, requestedShipDate: yesterday, lines: [{ skuId, qty: 1 }] }, adminCtx) as { order_id: string };
    await runCommand("submit_order", { orderId: staffOrder.order_id }, adminCtx);
  });

  it("portal_invoice returns the caller's own invoice with lines, and not_found for another customer's", async () => {
    const { data: inv } = await admin.from("invoices").insert({ brewery_id: b.id, customer_id: customerId, kind: "invoice" }).select().single();
    await admin.from("invoice_lines").insert({ brewery_id: b.id, invoice_id: inv!.id, kind: "sku", sku_id: skuId, qty: 2, unit_price_cents: 3600, description: "IPA case" });
    await admin.from("invoices").update({
      qbo_remote_state: "live", qbo_total_cents: 10500, qbo_tax_cents: 500,
      qbo_balance_cents: 10500, qbo_accountant_drift: true,
    }).eq("id", inv!.id);
    const other = await seedCustomer(b.id, { name: "Not mine", saleChannelId });
    const { data: foreign } = await admin.from("invoices").insert({ brewery_id: b.id, customer_id: other.customerId, kind: "invoice" }).select().single();
    const one = await runCommand("portal_invoice", { invoiceId: inv!.id }, custCtx) as {
      invoice: { id: string; total_cents: number; qbo_tax_cents: number; qbo_balance_cents: number; qbo_accountant_drift: boolean };
      lines: { qty: number }[];
    };
    expect(one.invoice.id).toBe(inv!.id);
    expect(one.invoice).toMatchObject({ total_cents: 10500, qbo_tax_cents: 500, qbo_balance_cents: 10500, qbo_accountant_drift: true });
    expect(one.lines.map((l) => Number(l.qty))).toEqual([2]);
    // The list carries the accountant-edit flag too, so it can say Review as the invoice page does.
    const { rows } = await runCommand("portal_invoices", {}, custCtx) as { rows: { id: string; qbo_accountant_drift: boolean }[] };
    expect(rows.find((row) => row.id === inv!.id)?.qbo_accountant_drift).toBe(true);
    await expect(runCommand("portal_invoice", { invoiceId: foreign!.id }, custCtx)).rejects.toMatchObject({ code: "not_found" });
  });
});
