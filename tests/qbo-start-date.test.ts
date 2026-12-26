// tests/qbo-start-date.test.ts — the day a brewery starts sending sales to QuickBooks:
// where it comes from, what keeps it, and what start_qbo_push refuses because of it.
import { beforeAll, describe, expect, it } from "vitest";
import { breweryToday, runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";
import { admin, makeBrewery, makeStaffCtx, seedCatalog, seedCustomer, sql } from "./helpers";

const startOn = (breweryId: string) => sql(`select coalesce(start_on::text,'none') from public.qbo_connections where brewery_id='${breweryId}'`)[0];

describe("QuickBooks start date", () => {
  let owner: Ctx;
  beforeAll(async () => { owner = await makeStaffCtx((await makeBrewery()).id, "admin"); });

  async function connect(ctx: Ctx, realm: string) {
    const intent = sql(`insert into private.qbo_oauth_intents(brewery_id,actor_id,state_hash,redirect_uri,provider_intent,requested_scopes,expires_at,consumed_at,exchange_state)
      values('${ctx.breweryId}','${ctx.userId}','${crypto.randomUUID()}','https://mgr.test/oauth','connect',array['com.intuit.quickbooks.accounting'],now()+interval '10 minutes',now(),'exchanging')
      returning id`)[0];
    await admin.rpc("complete_qbo_oauth", {
      p_intent: intent, p_actor: ctx.userId, p_realm_id: realm, p_realm_label: "Books",
      p_access_token: "access", p_refresh_token: "refresh", p_received_at: new Date().toISOString(),
      p_access_seconds: 3600, p_refresh_seconds: 86400, p_hard_seconds: null,
    }).throwOnError();
  }

  it("starts on the brewery's day of the first connection, and a reconnect keeps the Admin's date", async () => {
    // Far enough ahead of UTC that this day often differs from the server's.
    await admin.from("breweries").update({ timezone: "Pacific/Kiritimati" }).eq("id", owner.breweryId).throwOnError();
    const realm = `realm-${crypto.randomUUID()}`;
    await connect(owner, realm);
    expect(startOn(owner.breweryId)).toBe(await breweryToday(owner));

    await runCommand("set_qbo_start_date", { startOn: "2027-01-01" }, owner);
    expect(await runCommand("get_qbo_connection", {}, owner)).toMatchObject({ startOn: "2027-01-01" });
    for (const nextRealm of [realm, `realm-${crypto.randomUUID()}`]) {
      await admin.from("qbo_connections").update({ state: "disconnected" }).eq("brewery_id", owner.breweryId).throwOnError();
      await connect(owner, nextRealm);
      expect(startOn(owner.breweryId)).toBe("2027-01-01");
    }
  });

  it("leaves a connection made before there was a start date without a limit", async () => {
    const ctx = await makeStaffCtx((await makeBrewery()).id, "admin");
    const realm = `realm-${crypto.randomUUID()}`;
    await admin.from("qbo_connections").insert({ brewery_id: ctx.breweryId, realm_id: realm, state: "connected" }).throwOnError();
    await connect(ctx, realm);
    expect(startOn(ctx.breweryId)).toBe("none");
  });

  it("lets only an Admin change it", async () => {
    const sales = await makeStaffCtx(owner.breweryId, "sales");
    await expect(runCommand("set_qbo_start_date", { startOn: "2026-01-01" }, sales)).rejects.toMatchObject({ status: 403 });
    const { error } = await sales.db.rpc("set_qbo_start_date", { p_brewery: owner.breweryId, p_start_on: "2026-01-01", p_request_id: crypto.randomUUID() });
    expect(error?.message).toBe("permission denied");
  });
});

describe("pushing around the QuickBooks start date", () => {
  let sales: Ctx, customerId: string, skuId: string;
  beforeAll(async () => {
    const brewery = await makeBrewery();
    sales = await makeStaffCtx(brewery.id, "sales");
    ({ customerId } = await seedCustomer(brewery.id));
    ({ skuId } = await seedCatalog(brewery.id));
    const realm = `realm-${crypto.randomUUID()}`;
    await admin.from("qbo_connections").insert({
      brewery_id: brewery.id, realm_id: realm, state: "connected", qbo_beer_sales_item_id: "beer", start_on: "2027-01-01",
    }).throwOnError();
    await admin.from("customers").update({ qbo_customer_id: "remote-customer", qbo_realm_id: realm }).eq("id", customerId).throwOnError();
  });

  async function document(issuedOn: string, creditedLineId?: string) {
    const invoice = (await admin.from("invoices").insert({
      brewery_id: sales.breweryId, customer_id: customerId, kind: creditedLineId ? "credit_memo" : "invoice", issued_on: issuedOn,
    }).select("id").single().throwOnError()).data!;
    const line = (await admin.from("invoice_lines").insert({
      brewery_id: sales.breweryId, invoice_id: invoice.id, sku_id: skuId, description: "Beer",
      qty: creditedLineId ? -1 : 2, unit_price_cents: 5000, credited_invoice_line_id: creditedLineId,
    }).select("id").single().throwOnError()).data!;
    return { id: invoice.id, lineId: line.id };
  }
  const start = (invoiceId: string, options: { reason?: string; preview?: boolean } = {}) => sales.db.rpc("start_qbo_push", {
    p_brewery: sales.breweryId, p_invoice: invoiceId, p_new_attempt_reason: (options.reason ?? null) as string,
    p_request_id: crypto.randomUUID(), p_preview: options.preview,
  });
  const refused = "this invoice was issued before the QuickBooks start date, January 1, 2027, so it is not sent to QuickBooks";

  it("refuses an earlier invoice, names the date, and leaves the invoice as it was", async () => {
    const december = await document("2026-12-31");
    for (const preview of [true, false]) expect((await start(december.id, { preview })).error?.message).toBe(refused);
    // not_synced would block a return, so the refusal must not set it.
    expect(sql(`select qbo_sync_status||':'||(select count(*) from public.qbo_pushes p where p.invoice_id=i.id) from public.invoices i where id='${december.id}'`)).toEqual(["pending:0"]);
  });

  it("refuses to resend an earlier invoice QuickBooks rejected", async () => {
    const december = await document("2026-12-31");
    sql(`update public.qbo_connections set start_on=null where brewery_id='${sales.breweryId}'`);
    await start(december.id).throwOnError();
    sql(`update public.qbo_pushes set status='push_failed' where invoice_id='${december.id}'`);
    sql(`update public.invoices set qbo_sync_status='push_failed' where id='${december.id}'`);
    sql(`update public.qbo_connections set start_on='2027-01-01' where brewery_id='${sales.breweryId}'`);
    expect((await start(december.id, { reason: "corrected" })).error?.message).toBe(refused);
  });

  it("sends an invoice issued on the start date", async () => {
    const january = await document("2027-01-01");
    expect((await start(january.id)).data).toMatchObject({ status: "pending", mayPost: true });
  });

  it("refuses a later credit for an earlier sale, and sends one for a sale on the start date", async () => {
    const december = await document("2026-12-31"), january = await document("2027-01-01");
    expect((await start((await document("2027-01-15", december.lineId)).id)).error?.message)
      .toBe("the credited sale was issued before the QuickBooks start date, January 1, 2027, so enter this credit in QuickBooks by hand");
    expect((await start((await document("2027-01-15", january.lineId)).id)).data).toMatchObject({ status: "pending", mayPost: true });
  });

  it("still retries a push that started before the date was set, and still lists it as unsent", async () => {
    const december = await document("2026-12-31");
    sql(`update public.qbo_connections set start_on=null where brewery_id='${sales.breweryId}'`);
    const first = await start(december.id).throwOnError();
    sql(`update public.qbo_connections set start_on='2027-01-01' where brewery_id='${sales.breweryId}'`);
    expect((await start(december.id)).data).toMatchObject({ pushId: (first.data as { pushId: string }).pushId, status: "pending" });
    const list = await runCommand("list_invoices", { status: "unsent" }, sales) as { rows: { id: string }[] };
    expect(list.rows.map(row => row.id)).toContain(december.id);
  });
});
