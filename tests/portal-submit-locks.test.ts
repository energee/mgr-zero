// tests/portal-submit-locks.test.ts — issue #2798: a buyer placing an order while another
// session writes a record the order uses. Neither may end in "deadlock detected", and the
// brewery lock must still keep out what the reviewed quote depends on.
// Each race makes the overlap certain: a third session holds one row that portal_submit_quote
// locks, so placing pauses there with its earlier locks held. The rival then runs, and the
// row is let go once the rival has finished or waits.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  admin, asUser, closePgSessions, makeBrewery, makeCustomerUser, makeStaffCtx, orderLineBaseline, pgSession, priceSku,
  seedCatalog, seedCustomer, seedLocation, sql, staffSession,
} from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Session = Awaited<ReturnType<typeof pgSession>>;
type Line = { sku_id: string; qty: number; release_id?: string };
const uuid = () => crypto.randomUUID();

async function seed() {
  const { id: breweryId } = await makeBrewery();
  const staff = await makeStaffCtx(breweryId, "admin");
  const warehouse = await seedLocation(breweryId);
  const taproom = await seedLocation(breweryId, { name: "Taproom", uses: ["taproom"] });
  const customer = await seedCustomer(breweryId);
  await runCommand("set_portal_fulfillment_source", { locationId: warehouse.id }, staff);
  const kegs: string[] = [];
  for (const product of ["Pilsner", "Porter", "Stout"]) {
    const { skuId, brandId, formatId } = await seedCatalog(breweryId, { product, sku: `${product} keg`, packageType: "keg", bblPerUnit: 0.5 });
    await priceSku(breweryId, { saleChannelId: customer.saleChannelId, brandId, formatId, cents: 9000 });
    kegs.push(skuId);
  }
  // portal_submit_quote locks SKUs by id.
  return { breweryId, staff, warehouse, taproom, customer, kegs: kegs.sort(), buyer: await makeCustomerUser(customer.customerId) };
}
let s: Awaited<ReturnType<typeof seed>>;
beforeEach(async () => { s = await seed(); });
afterEach(closePgSessions);

/** Reviews an order as a buyer, and returns the statement that places it. */
async function reviewed(lines: Line[], { orderId = null as string | null, account = s.customer, buyer = s.buyer, requested = null as string | null } = {}) {
  const { data, error } = await (await asUser(buyer.email)).rpc("portal_quote_order", {
    p_brewery: s.breweryId, p_customer: account.customerId, p_ship_to: account.shipToId, p_requested: requested, p_po: null, p_note: null,
    p_lines: lines, p_request_id: uuid(),
  });
  if (error) throw error;
  return { text: "select public.portal_submit_quote($1,$2,$3,$4,$5,$6)", values: [s.breweryId, account.customerId, (data as { quoteId: string }).quoteId, orderId, uuid(), orderId ? JSON.stringify(orderLineBaseline(orderId)) : null] };
}
const createOrder = async (lines: { skuId: string; qty: number }[]) => (await runCommand("create_order", {
  kind: "wholesale", customerId: s.customer.customerId, shipToId: s.customer.shipToId, fromLocationId: s.warehouse.id, lines,
}, s.staff) as { order_id: string }).order_id;
const statusOf = async (orderId: string) => (await admin.from("orders").select("status").eq("id", orderId).single().throwOnError()).data!.status;

type Statement = { text: string; values: unknown[] };
/** Runs one statement and ends its transaction, as a request does. The outcome is "saved" or the refusal. */
async function start(session: Session, statement: Statement, observer: Session) {
  const pid = (await session.query("select pg_backend_pid() pid")).rows[0].pid as number;
  let settled = false;
  const outcome = session.query(statement).then(
    async () => { await session.query("commit"); return "saved"; },
    async (e: Error) => { await session.query("rollback"); return e.message; },
  ).finally(() => { settled = true; });
  /** Resolves when the statement has either finished or is stopped at a lock; true when it is stopped. */
  const waits = async () => {
    let waiting = false;
    await expect.poll(async () => {
      waiting = (await observer.query("select wait_event_type from pg_stat_activity where pid=$1", [pid])).rows[0]?.wait_event_type === "Lock";
      return settled || waiting;
    }, { timeout: 5000 }).toBe(true);
    return waiting && !settled;
  };
  return { outcome, waits };
}

/** Pauses `placing` at the row that `pause` locks, runs `rival` against it, then lets both finish. */
async function race(pause: Statement, placing: Statement, rival: Statement, rivalSession?: Session, placingUser = s.buyer.id) {
  const holder = await pgSession(), observer = await pgSession();
  await holder.query("begin");
  await holder.query(pause);
  const place = await start(await staffSession(placingUser), placing, observer);
  expect(await place.waits(), "placing pauses").toBe(true);
  const other = await start(rivalSession ?? await staffSession(s.staff.userId), rival, observer);
  const rivalWaited = await other.waits();
  await holder.query("commit");
  return { placed: await place.outcome, rival: await other.outcome, rivalWaited };
}
/** The reverse of race: `rival` pauses first, then the competing request starts. */
async function raceBehind(pause: Statement, rival: Statement, placing: Statement, rivalSession?: Session, placingUser = s.buyer.id) {
  const holder = await pgSession(), observer = await pgSession();
  await holder.query("begin");
  await holder.query(pause);
  const other = await start(rivalSession ?? await staffSession(s.staff.userId), rival, observer);
  expect(await other.waits(), "the rival pauses").toBe(true);
  const place = await start(await staffSession(placingUser), placing, observer);
  await place.waits();
  await holder.query("commit");
  return { placed: await place.outcome, rival: await other.outcome };
}
const atSource = (): Statement => ({ text: "select 1 from public.locations where id=$1 for update", values: [s.warehouse.id] });
const atCustomer = (): Statement => ({ text: "select 1 from public.customers where id=$1 for update", values: [s.customer.customerId] });
const atPrices = (): Statement => ({ text: "select 1 from public.channel_prices where brewery_id=$1 for update", values: [s.breweryId] });

async function caseAndPacks() {
  // portal_submit_quote locks formats by id: the pack, then the one it pauses at, then the case.
  const [pack, between, box] = [uuid(), uuid(), uuid()].sort();
  sql(`insert into public.formats(id,brewery_id,name,basis,package_type,bbl_per_unit) values
      ('${pack}','${s.breweryId}','4-pack','packaged','can',0.01),
      ('${between}','${s.breweryId}','Single','packaged','can',0.003),
      ('${box}','${s.breweryId}','Case','packaged','can',null);
    insert into public.format_components(brewery_id,parent_format_id,child_format_id,qty) values('${s.breweryId}','${box}','${pack}',6)`);
  const lines: Line[] = [];
  for (const [product, format] of [["Lager", "4-pack"], ["Saison", "Single"], ["Gose", "Case"]]) {
    const { skuId, brandId, formatId } = await seedCatalog(s.breweryId, { product, sku: `${product} ${format}`, format });
    await priceSku(s.breweryId, { saleChannelId: s.customer.saleChannelId, brandId, formatId, cents: 1000 });
    lines.push({ sku_id: skuId, qty: 1 });
  }
  const { skuId } = await seedCatalog(s.breweryId, { product: "Kolsch", sku: "Kolsch case", format: "Case" });
  const pause = { text: "select 1 from public.formats where id=$1 for update", values: [between] };
  return { pause, lines, skuId };
}

describe("a buyer places an order (#2798)", { concurrent: false }, () => {
  describe("while staff approve an Ask MGR stock movement (#2929)", () => {
    async function approval({ depletion = false, skuId = s.kegs[0], location = s.warehouse }: {
      depletion?: boolean; skuId?: string; location?: typeof s.warehouse;
    } = {}): Promise<Statement> {
      const { id: conversationId } = await runCommand("create_chat_conversation", {}, s.staff) as { id: string };
      const selection = { skuId, locationId: location.id, binId: location.binId };
      const saleChannelId = depletion ? s.customer.saleChannelId : null;
      const input = depletion ? { ...selection, type: "depletion", qty: -1, saleChannelId } : { ...selection, type: "adjustment", qty: 1 };
      const { preview } = await runCommand("preview_command", { name: "record_movement", input, conversationId }, s.staff) as { preview: { previewToken: string } };
      return {
        text: "select public.record_inventory_movement($1,$2,$3,$4,$5,$6,$7,null,null,$8,null,'chat',$9,$10)",
        values: [s.breweryId, selection.skuId, selection.locationId, selection.binId, input.qty, input.type, saleChannelId, uuid(), conversationId, preview.previewToken],
      };
    }

    it("waits behind checkout at the source, and both retries leave just one write", async () => {
      const place = await reviewed([{ sku_id: s.kegs[0], qty: 1 }]);
      const approve = await approval();
      // Stop checkout after the source, but let a competing share lock through.
      const sku = { text: "select 1 from public.skus where id=$1 for share", values: [s.kegs[0]] };
      expect(await race(sku, place, approve)).toEqual({ placed: "saved", rival: "saved", rivalWaited: true });
      await (await staffSession(s.staff.userId, false)).query(approve);
      await (await staffSession(s.buyer.id, false)).query(place);
      expect(sql(`select qty::int from public.inventory_movements where brewery_id='${s.breweryId}'`)).toEqual(["1"]);
      expect(sql(`select status from public.orders where brewery_id='${s.breweryId}'`)).toEqual(["submitted"]);
    });

    it("lets checkout follow a depletion that locks its sale channel before the source", async () => {
      await runCommand("record_movement", { skuId: s.kegs[0], locationId: s.warehouse.id, binId: s.warehouse.binId, qty: 3, type: "opening_balance" }, s.staff);
      const bin = { text: "select 1 from public.bins where id=$1 for update", values: [s.warehouse.binId] };
      expect(await raceBehind(bin, await approval({ depletion: true }), await reviewed([{ sku_id: s.kegs[0], qty: 1 }])))
        .toEqual({ placed: "saved", rival: "saved" });
    });

    it("waits before locking a case at the taproom when checkout holds the pack at the warehouse", async () => {
      const { pause, lines, skuId } = await caseAndPacks();
      const move = await approval({ skuId, location: s.taproom });
      expect(await race(pause, await reviewed(lines), move)).toEqual({ placed: "saved", rival: "saved", rivalWaited: true });
    });

    it("requires a new preview when the source changes while approval waits", async () => {
      const rename = { text: "update public.locations set name='New warehouse' where id=$1", values: [s.warehouse.id] };
      const result = await raceBehind(rename, await approval(), await reviewed([{ sku_id: s.kegs[0], qty: 1 }]));
      expect(result.rival).toBe("preview changed; preview again");
      expect(result.placed).toBe("order details changed; review the current quote again");
      expect(sql(`select id from public.inventory_movements where brewery_id='${s.breweryId}'`)).toEqual([]);
    });
  });
  it("while a taproom taps a keg of the same beer: both finish, and the tap does not wait", async () => {
    const result = await race(atSource(), await reviewed([{ sku_id: s.kegs[0], qty: 1 }]),
      { text: "select public.tap_keg($1,$2,$3,null,null,'1',1,$4)", values: [s.breweryId, s.taproom.id, s.kegs[0], uuid()] });
    expect(result).toEqual({ placed: "saved", rival: "saved", rivalWaited: false });
    expect((await admin.from("tap_intervals").select("sku_id").eq("location_id", s.taproom.id)).data).toEqual([{ sku_id: s.kegs[0] }]);
  });

  it("while staff send the same beers to the taproom, listed in another sequence: both finish", async () => {
    const [first, middle, last] = s.kegs;
    const elsewhere = await seedLocation(s.breweryId, { name: "Second warehouse" });
    const placing = await reviewed([{ sku_id: first, qty: 1 }, { sku_id: last, qty: 1 }]);
    // Staff have the last beer and pause at the middle one, before the first.
    const result = await raceBehind({ text: "select 1 from public.skus where id=$1 for update", values: [middle] }, {
      text: "select public.create_order($1,'taproom_transfer',null,null,$2,$3,null,null,null,$4,$5)",
      values: [s.breweryId, elsewhere.id, s.taproom.id,
        JSON.stringify([last, middle, first].map(sku_id => ({ sku_id, qty: 1 }))), uuid()],
    }, placing);
    expect(result).toEqual({ placed: "saved", rival: "saved" });
  });

  describe("while staff edit the package (#2927)", () => {
    const edit = (fromStock: boolean): Statement => ({
      text: "select public.update_sku($1,$2,true,null,$3,p_batch_share => 0.6,p_portal_from_stock => $4,p_keep_upc => true)",
      values: [s.breweryId, s.kegs[0], uuid(), fromStock],
    });

    it("waits for checkout before editing the share, and neither retry writes again", async () => {
      const place = await reviewed([{ sku_id: s.kegs[0], qty: 1 }]);
      const change = edit(true);
      expect(await race(atSource(), place, change)).toEqual({ placed: "saved", rival: "saved", rivalWaited: true });

      await runCommand("update_sku", { skuId: s.kegs[0], active: true, batchShare: 0.4 }, s.staff);
      const retry = await (await staffSession(s.staff.userId, false)).query(change);
      expect(retry.rows[0].update_sku.batch_share).toBe(0.6);
      expect((await admin.from("skus").select("batch_share").eq("id", s.kegs[0]).single().throwOnError()).data.batch_share).toBe(0.4);
      await (await staffSession(s.buyer.id, false)).query(place);
      expect(sql(`select status from public.orders where brewery_id='${s.breweryId}'`)).toEqual(["submitted"]);
    });

    it("rechecks a withdrawn offer when the editor goes first", async () => {
      // Key share stops update_sku at the SKU but lets checkout's no-key-update through.
      const sku = { text: "select 1 from public.skus where id=$1 for key share", values: [s.kegs[0]] };
      const result = await raceBehind(sku, edit(false), await reviewed([{ sku_id: s.kegs[0], qty: 1 }]));
      expect(result).toEqual({ rival: "saved", placed: expect.stringMatching(/not orderable from stock/) });
      expect(sql(`select id from public.orders where brewery_id='${s.breweryId}'`)).toEqual([]);
    });
  });


  // A sale in Square is matched to a beer one at a time, in the sequence it arrives.
  describe("while Square sales are matched to beers", () => {
    const soldAt = "2030-01-01T12:00:00Z", merchant = `merchant-${uuid()}`;
    let connectionId: string;
    beforeEach(async () => {
      connectionId = sql(`insert into public.pos_connections(brewery_id,merchant_id,state,credential_version,access_expires_at)
        values('${s.breweryId}','${merchant}-${s.breweryId}','connected',1,now()+interval '1 day') returning id`)[0];
    });
    const mapVariation = (variation: string, skuId: string | null) => sql(`
      insert into public.pos_catalog_variations(brewery_id,connection_id,external_item_id,external_variation_id,source_version)
        values('${s.breweryId}','${connectionId}','${variation}','${variation}',1);
      ${skuId ? `insert into public.pos_item_mappings(brewery_id,connection_id,external_item_id,external_variation_id,sku_id)
        values('${s.breweryId}','${connectionId}','${variation}','${variation}','${skuId}')` : ""}`);
    const mapLocation = (locationId: string | null) => sql(`insert into public.pos_locations(brewery_id,connection_id,external_location_id,location_id)
      values('${s.breweryId}','${connectionId}','L1',${locationId ? `'${locationId}'` : "null"})`);
    const storeSale = (variation: string, order = "O1") => sql(`insert into public.pos_sales(brewery_id,connection_id,external_order_id,external_line_id,external_item_id,external_variation_id,external_location_id,sold_at,qty)
      values('${s.breweryId}','${connectionId}','${order}','1','${variation}','${variation}','L1','${soldAt}',1)`);
    const atMapping = (variation: string): Statement => ({ text: "select 1 from public.pos_item_mappings where connection_id=$1 and external_variation_id=$2 for update", values: [connectionId, variation] });
    const matched = async () => (await admin.from("pos_sale_expectations").select("sku_id").eq("brewery_id", s.breweryId).throwOnError()).data!.map(e => e.sku_id).sort();

    it("a page of sales with the same beers in another sequence: both finish", async () => {
      const [first, , last] = s.kegs;
      mapVariation("V1", last); mapVariation("V2", first); mapLocation(s.taproom.id);
      const requestId = uuid();
      sql(`insert into private.integration_tokens(brewery_id,provider,connection_id,access_token,refresh_token,credential_version)
          values('${s.breweryId}','square','${connectionId}','access','refresh',1);
        insert into private.command_requests(actor_id,brewery_id,request_id,command_name,payload_hash)
          values('${s.staff.userId}','${s.breweryId}','${requestId}','sync_square_sales','\\x00');
        insert into private.square_sales_syncs(actor_id,request_id,brewery_id,connection_id,merchant_id,credential_version,starts_at,ends_at,coverage_starts_at,external_location_ids,locations_captured)
          values('${s.staff.userId}','${requestId}','${s.breweryId}','${connectionId}','${merchant}-${s.breweryId}',1,now()-interval '1 day',now(),now()-interval '1 day',array['L1'],true)`);
      const order = { externalOrderId: "O1", sourceVersion: 1, externalLocationId: "L1", soldAt, orderUpdatedAt: soldAt };
      const facts = ["V1", "V2"].map(variation => ({ ...order, externalLineId: variation, externalVariationId: variation,
        factKind: "sale", factStatus: "accepted", qty: 1, sourceQuantity: "1", sourceHash: variation }));
      const syncing = await pgSession();
      await syncing.query("begin");
      const result = await raceBehind(atMapping("V2"), {
        text: "select public.record_square_sales_page($1,$2,$3,$4,1,array['L1'],null,'next',$5,$6)",
        values: [s.breweryId, connectionId, s.staff.userId, requestId, JSON.stringify([order]), JSON.stringify(facts)],
      }, await reviewed([{ sku_id: first, qty: 1 }, { sku_id: last, qty: 1 }]), syncing);
      expect(result).toEqual({ placed: "saved", rival: "saved" });
      expect(await matched()).toEqual([first, last]);
    });

    it("staff connect a Square location that already has sales: both finish", async () => {
      const [first, , last] = s.kegs;
      mapVariation("V1", last); mapVariation("V2", first); mapLocation(null);
      storeSale("V1", "O1"); storeSale("V2", "O2"); // the last beer is read first by row or by index
      const result = await raceBehind(atMapping("V2"),
        { text: "select public.set_pos_location_mapping($1,'L1',$2,$3)", values: [s.breweryId, s.taproom.id, uuid()] },
        await reviewed([{ sku_id: first, qty: 1 }, { sku_id: last, qty: 1 }]));
      expect(result).toEqual({ placed: "saved", rival: "saved" });
      expect(await matched()).toEqual([first, last]);
    });

    it("staff connect a Square item sold by the case, and the buyer orders cases and the packs inside them: both finish", async () => {
      const { pause, lines, skuId } = await caseAndPacks();
      mapVariation("case", null); mapLocation(s.taproom.id); storeSale("case");
      const result = await race(pause, await reviewed(lines),
        { text: "select public.set_pos_item_mapping($1,'case','case',$2,null,false,$3)", values: [s.breweryId, skuId, uuid()] });
      expect(result).toMatchObject({ placed: "saved", rival: "saved" });
      expect(await matched()).toEqual([skuId]);
    });
  });

  it("while staff save a recipe that two of the ordered, unbrewed batches use: both finish", async () => {
    // The order locks batches by id: a recipe batch, then the one it pauses at, then the other
    // recipe batch, which is stored first and so is the first one the recipe save reaches.
    const [low, between, high] = [uuid(), uuid(), uuid()].sort();
    const recipe = (await runCommand("create_recipe", { name: "Pale" }, s.staff) as { id: string }).id;
    const other = (await runCommand("create_recipe", { name: "Dark" }, s.staff) as { id: string }).id;
    sql(`insert into public.recipe_versions(brewery_id,recipe_id,version,created_by) values
        ('${s.breweryId}','${recipe}',1,'${s.staff.userId}'),('${s.breweryId}','${other}',1,'${s.staff.userId}')`);
    const lines: Line[] = [];
    for (const [i, batch] of [high, between, low].entries()) {
      sql(`insert into public.batches(id,brewery_id,intended_brand_id,recipe_version_id,planned_on,planned_bbl,created_by)
          select '${batch}','${s.breweryId}',k.brand_id,v.id,'2030-01-01',10,'${s.staff.userId}' from public.skus k, public.recipe_versions v
          where k.id='${s.kegs[i]}' and v.recipe_id='${batch === between ? other : recipe}';
        insert into public.releases(brewery_id,batch_id,sku_id,qty,ships_from,released_by)
          values('${s.breweryId}','${batch}','${s.kegs[i]}',5,'2030-01-15','${s.staff.userId}')`);
      lines.push({ sku_id: s.kegs[i], qty: 1, release_id: sql(`select id from public.releases where batch_id='${batch}'`)[0] });
    }
    const material = (await admin.from("materials").insert({ brewery_id: s.breweryId, name: "Pale malt", category: "malt", base_uom: "lb", purchase_uom: "lb", purchase_uom_factor: 1 }).select("id").single().throwOnError()).data!.id;
    const result = await race({ text: "select 1 from public.batches where id=$1 for update", values: [between] },
      await reviewed(lines, { requested: "2030-02-01" }), {
        text: "select public.create_recipe_version($1,$2,$3,'[]','{}',75,75,60,null,null,$4,$5)",
        values: [s.breweryId, recipe, JSON.stringify([{ name: "Mash", kind: "infusion", tempF: 152, minutes: 60 }]),
          JSON.stringify([{ material_id: material, per_bbl_qty: 50, stage: "mash" }]), uuid()],
      });
    expect(result).toEqual({ placed: "saved", rival: "saved", rivalWaited: true });
    expect(sql(`select b.id from public.batches b join public.recipe_versions v on v.id=b.recipe_version_id where v.recipe_id='${recipe}' and v.version=2 order by b.id`))
      .toEqual([low, high]);
  });

  describe("from a saved draft", () => {
    let orderId: string;
    beforeEach(async () => { orderId = await createOrder([{ skuId: s.kegs[0], qty: 2 }]); });
    const cancel = (): Statement => ({ text: "select public.cancel_order($1,$2,$3)", values: [orderId, "Customer called", uuid()] });

    it("while staff cancel it: the cancellation follows the placed order", async () => {
      const result = await race(atSource(), await reviewed([{ sku_id: s.kegs[0], qty: 2 }], { orderId }), cancel());
      expect(result).toEqual({ placed: "saved", rival: "saved", rivalWaited: true });
      expect(await statusOf(orderId)).toBe("cancelled");
      expect((await admin.from("order_events").select("event").eq("order_id", orderId).in("event", ["submitted", "cancelled"]).order("created_at")).data!.map(e => e.event))
        .toEqual(["submitted", "cancelled"]);
    });

    it("just after staff cancel it: the buyer reads that it is cancelled", async () => {
      const placing = await reviewed([{ sku_id: s.kegs[0], qty: 2 }], { orderId });
      const staff = await staffSession(s.staff.userId);
      await staff.query(cancel());
      const place = await start(await staffSession(s.buyer.id), placing, await pgSession());
      expect(await place.waits()).toBe(true);
      await staff.query("commit");
      expect(await place.outcome).toBe("order is cancelled");
    });

    it("while staff save it: the save reads that it is submitted", async () => {
      const result = await race(atPrices(), await reviewed([{ sku_id: s.kegs[0], qty: 2 }], { orderId }), {
        text: "select public.update_draft_order($1,$2,null,null,null,$3,$4)",
        values: [orderId, s.customer.shipToId, JSON.stringify([{ sku_id: s.kegs[0], qty: 5 }]), uuid()],
      });
      expect(result).toEqual({ placed: "saved", rival: "order is submitted", rivalWaited: true });
      expect((await admin.from("order_lines").select("qty_ordered").eq("order_id", orderId)).data).toEqual([{ qty_ordered: 2 }]);
    });

    // A delete checks which orders name the record, so it must be able to read the draft.
    it("while staff delete its customer: the order is placed, and staff read that the customer is in use", async () => {
      const result = await raceBehind({ text: "select 1 from public.ship_tos where id=$1 for update", values: [s.customer.shipToId] },
        { text: "select public.delete_customer($1,$2,$3)", values: [s.breweryId, s.customer.customerId, uuid()] },
        await reviewed([{ sku_id: s.kegs[0], qty: 2 }], { orderId }));
      expect(result).toEqual({ placed: "saved", rival: expect.stringMatching(/^Customer is in use\./) });
    });

    it("while staff delete its ship-to: the order is placed, and staff read that the ship-to is on an order", async () => {
      const dock = (await admin.from("ship_tos").insert({ brewery_id: s.breweryId, customer_id: s.customer.customerId, label: "Dock", address1: "2 Main St",
        city: "Town", state: "PA", zip: "19100" }).select("id").single().throwOnError()).data!.id;
      sql(`update public.orders set ship_to_id='${dock}' where id='${orderId}'`);
      const result = await race(atCustomer(), await reviewed([{ sku_id: s.kegs[0], qty: 2 }], { orderId, account: { ...s.customer, shipToId: dock } }),
        { text: "select public.delete_ship_to($1,$2,$3)", values: [s.breweryId, dock, uuid()] });
      expect(result).toEqual({ placed: "saved", rival: expect.stringMatching(/^This ship-to is on an order/), rivalWaited: false });
    });

    it("while a coworker discards it: the discard reads that it is submitted", async () => {
      const coworker = await makeCustomerUser(s.customer.customerId);
      const result = await race(atCustomer(), await reviewed([{ sku_id: s.kegs[0], qty: 2 }], { orderId }),
        { text: "select public.portal_discard_draft($1,$2,$3,$4)", values: [s.breweryId, s.customer.customerId, orderId, uuid()] },
        await staffSession(coworker.id));
      expect(result).toEqual({ placed: "saved", rival: "order is submitted", rivalWaited: true });
      expect(await statusOf(orderId)).toBe("submitted");
    });
  });
});

describe("the brewery lock still protects the reviewed quote (#2798)", { concurrent: false }, () => {
  it("a second buyer waits, and cannot buy the last of the same release", async () => {
    await runCommand("record_movement", { skuId: s.kegs[0], locationId: s.warehouse.id, binId: s.warehouse.binId, qty: 1, type: "opening_balance" }, s.staff);
    await runCommand("release_sku", { lines: [{ skuId: s.kegs[0], qty: 1 }] }, s.staff);
    const releaseId = sql(`select id from public.releases where brewery_id = '${s.breweryId}'`)[0];
    const lines = [{ sku_id: s.kegs[0], qty: 1, release_id: releaseId }];
    const account = await seedCustomer(s.breweryId, { name: "Second account", saleChannelId: s.customer.saleChannelId });
    const buyer = await makeCustomerUser(account.customerId);
    const result = await race(atSource(), await reviewed(lines, { requested: "2030-02-01" }),
      await reviewed(lines, { account, buyer, requested: "2030-02-01" }), await staffSession(buyer.id));
    expect(result).toEqual({ placed: "saved", rival: expect.stringMatching(/^Only 0(\.0+)? of .* left in this release$/), rivalWaited: true });
    expect((await admin.from("orders").select("customer_id,status").eq("brewery_id", s.breweryId)).data)
      .toEqual([{ customer_id: s.customer.customerId, status: "submitted" }]);
  });

  it("changing where portal orders ship from waits", async () => {
    const elsewhere = await seedLocation(s.breweryId, { name: "Second warehouse" });
    const result = await race(atSource(), await reviewed([{ sku_id: s.kegs[0], qty: 1 }]),
      { text: "select public.set_portal_fulfillment_source($1,$2,$3)", values: [s.breweryId, elsewhere.id, uuid()] });
    expect(result).toEqual({ placed: "saved", rival: "saved", rivalWaited: true });
  });

  describe("while staff link the customer to QuickBooks (#2928)", () => {
    const link = (): Statement => ({ text: "select public.set_qbo_customer_mapping($1,$2,'customer-1',$3)",
      values: [s.breweryId, s.customer.customerId, uuid()] });
    const mapping = async () => (await admin.from("customers").select("qbo_customer_id,qbo_realm_id")
      .eq("id", s.customer.customerId).single().throwOnError()).data;
    beforeEach(async () => {
      await admin.from("qbo_connections").insert({ brewery_id: s.breweryId, realm_id: s.breweryId, state: "connected" }).throwOnError();
    });

    it("waits behind checkout before locking the connection; retries preserve a newer link", async () => {
      const place = await reviewed([{ sku_id: s.kegs[0], qty: 1 }]);
      const change = link();
      const brewery = { text: "select 1 from public.breweries where id=$1 for no key update", values: [s.breweryId] };
      expect(await race(brewery, place, change)).toEqual({ placed: "saved", rival: "saved", rivalWaited: true });
      expect(await mapping()).toEqual({ qbo_customer_id: "customer-1", qbo_realm_id: s.breweryId });

      const staff = await staffSession(s.staff.userId, false);
      await staff.query("select public.set_qbo_customer_mapping($1,$2,'customer-2',$3)", [s.breweryId, s.customer.customerId, uuid()]);
      expect((await staff.query(change)).rows[0].set_qbo_customer_mapping.qboCustomerId).toBe("customer-1");
      expect((await mapping()).qbo_customer_id).toBe("customer-2");
      await (await staffSession(s.buyer.id, false)).query(place);
      expect(sql(`select status from public.orders where brewery_id='${s.breweryId}'`)).toEqual(["submitted"]);
    });

    it("links to the current realm and makes the buyer review a changed quote when staff go first", async () => {
      const realm = uuid();
      const switchCompany = { text: "update public.qbo_connections set realm_id=$1 where brewery_id=$2", values: [realm, s.breweryId] };
      const result = await raceBehind(switchCompany, link(), await reviewed([{ sku_id: s.kegs[0], qty: 1 }]));
      expect(result).toEqual({ placed: "order details changed; review the current quote again", rival: "saved" });
      expect(await mapping()).toEqual({ qbo_customer_id: "customer-1", qbo_realm_id: realm });
    });

    it("lets a link follow a company switch that is still clearing the old customer links", async () => {
      const realm = uuid();
      const { statement, connecting } = await connectCompany(realm);
      // SHARE blocks the trigger's UPDATE, not the row locks taken by either request.
      const pause = { text: "lock table public.customers in share mode", values: [] };
      expect(await raceBehind(pause, statement, link(), connecting, s.staff.userId))
        .toEqual({ rival: "saved", placed: "saved" });
      expect(await mapping()).toEqual({ qbo_customer_id: "customer-1", qbo_realm_id: realm });
    });

    it("refuses to link a disconnected company", async () => {
      await admin.from("qbo_connections").update({ state: "disconnected" }).eq("brewery_id", s.breweryId).throwOnError();
      await expect((await staffSession(s.staff.userId)).query(link())).rejects.toThrow("QuickBooks connection required");
      expect(await mapping()).toEqual({ qbo_customer_id: null, qbo_realm_id: null });
    });
  });

  async function connectCompany(realm: string) {
    const intent = sql(`insert into private.qbo_oauth_intents(brewery_id,actor_id,state_hash,redirect_uri,provider_intent,requested_scopes,expires_at,consumed_at,exchange_state)
      values('${s.breweryId}','${s.staff.userId}','${uuid()}','https://example.test/qbo/callback','connect',array['com.intuit.quickbooks.accounting'],now()+interval '10 minutes',now(),'exchanging')
      returning id`)[0];
    const connecting = await pgSession();
    await connecting.query("begin");
    const statement = { text: "select public.complete_qbo_oauth($1,$2,$3,'Demo','access','refresh',now(),3600,86400,null)", values: [intent, s.staff.userId, realm] };
    return { statement, connecting };
  }

  it("the first QuickBooks connection waits", async () => {
    const { statement, connecting } = await connectCompany(`realm-${uuid()}`);
    const result = await race(atSource(), await reviewed([{ sku_id: s.kegs[0], qty: 1 }]), statement, connecting);
    expect(result).toEqual({ placed: "saved", rival: "saved", rivalWaited: true });
  });
});
