import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
const { after } = vi.hoisted(() => ({ after: vi.fn() }));
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after }));
import "@/lib/commands/all";
import { runCommand } from "@/lib/commands/registry";
import { docNo } from "@/lib/mgr/doc-no";
import { orderLineBaseline, admin, allowFractionalOrders, asUser, makeBrewery, makeCustomerUser, makeStaffCtx, priceSku, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";

import { rawDatabase } from "./raw-database";
import * as jobs from "@/lib/email/jobs";
import { runOrderEmailBatch } from "@/lib/email/jobs";
import * as transport from "@/lib/email/transport";
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

let staff: Awaited<ReturnType<typeof makeStaffCtx>>;
let buyer: Awaited<ReturnType<typeof makeCustomerUser>>;
let customer: Awaited<ReturnType<typeof seedCustomer>>;
let skuId: string, locationId: string;
beforeAll(async () => {
  const brewery = await makeBrewery();
  staff = await makeStaffCtx(brewery.id, "sales");
  customer = await seedCustomer(brewery.id);
  buyer = await makeCustomerUser(customer.customerId);
  const catalog = await seedCatalog(brewery.id);
  skuId = catalog.skuId;
  locationId = (await seedLocation(brewery.id)).id;
  await priceSku(brewery.id, { ...catalog, saleChannelId: customer.saleChannelId, cents: 2400 });
});
async function submittedOrder({ qty = 2, requested = "2026-10-01" as string | null } = {}) {
  const created = await staff.db.rpc("create_order", { p_brewery: staff.breweryId, p_kind: "wholesale", p_customer: customer.customerId, p_ship_to: customer.shipToId, p_from_location: locationId, p_to_location: null, p_requested: requested, p_po: null, p_note: null, p_lines: [{ sku_id: skuId, qty }], p_request_id: crypto.randomUUID() });
  expect(created.error).toBeNull();
  const id = (created.data as { order_id: string }).order_id;
  expect((await staff.db.rpc("submit_order", { p_order: id, p_request_id: crypto.randomUUID() })).error).toBeNull();
  return id;
}

describe("buyer confirmation outbox", () => {
  it("atomically snapshots linked buyers once with committed confirmation", async () => {
    const id = await submittedOrder();
    const payload = { p_order: id, p_request_id: crypto.randomUUID() };
    expect((await staff.db.rpc("confirm_order", payload)).error).toBeNull();
    expect((await staff.db.rpc("confirm_order", payload)).error).toBeNull();
    const rows = sql(`select jsonb_build_object('recipient',recipient,'state',state,'payload',payload)::text from private.order_email_deliveries where order_id='${id}'`, true).map(row => JSON.parse(row));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ recipient: buyer.email, state: "pending", payload: { to: buyer.email } });
    expect(rows[0].payload.text).toContain("IPA case");
  });

  it("names the order, quantities and ship date as the portal does", async () => {
    const email = async (id: string) => {
      expect((await staff.db.rpc("confirm_order", { p_order: id, p_request_id: crypto.randomUUID() })).error).toBeNull();
      return JSON.parse(sql(`select payload::text from private.order_email_deliveries where order_id='${id}'`, true)[0]) as { subject: string; text: string };
    };
    const id = await submittedOrder({ requested: "2026-12-09" });
    const name = docNo("ORD", (await admin.from("orders").select("order_no").eq("id", id).single()).data!.order_no, "Order");
    const { subject, text } = await email(id);
    expect(subject).toContain(`: ${name} confirmed for `);
    expect(text).toContain(`Your order ${name} for `);
    expect(text).toContain("\nRequested ship date: Dec 9, 2026\n");
    expect(text).toContain("\n2 × IPA case");
    expect(text).not.toContain("2.00");

    // A fraction, no ship date, and a number past the four padded digits.
    allowFractionalOrders(staff.breweryId);
    const large = await submittedOrder({ qty: 2.5, requested: null });
    sql(`update public.orders set order_no=12345 where id='${large}'`);
    const other = await email(large);
    expect(other.subject).toContain(": ORD-12345 confirmed for ");
    expect(other.text).toContain("\n2.5 × IPA case");
    expect(other.text).not.toContain("Requested ship date");
  });
});


async function confirmed() {
  const id = await submittedOrder();
  expect((await staff.db.rpc("confirm_order", { p_order: id, p_request_id: crypto.randomUUID() })).error).toBeNull();
  sql(`update private.order_email_deliveries set state='blocked' where brewery_id='${staff.breweryId}' and order_id<>'${id}';
    update private.order_email_deliveries set created_at='1970-01-01' where order_id='${id}'`);
  return { orderId: id, deliveryId: sql(`select id from private.order_email_deliveries where order_id='${id}'`, true)[0] };
}
type Lease = { id: string; lease_token: string; payload: { from: string; to: string; subject: string; text: string } };
async function lease(id: string, from = "MGR <orders@example.test>") {
  const result = await rawDatabase(admin).rpc("lease_order_emails", { p_from: from });
  expect(result.error).toBeNull();
  return (result.data as Lease[]).find(row => row.id === id);
}

it("re-confirming through an adjust after pick enqueues no second email and does not fail (#811)", async () => {
  const id = await submittedOrder();
  expect((await staff.db.rpc("confirm_order", { p_order: id, p_request_id: crypto.randomUUID() })).error).toBeNull();
  const line = (await admin.from("order_lines").select("id").eq("order_id", id).single()).data!;
  const warehouse = await makeStaffCtx(staff.breweryId, "warehouse");
  expect((await warehouse.db.rpc("record_pick", { p_order: id, p_picks: [{ line_id: line.id, qty_picked: 2 }], p_request_id: crypto.randomUUID() })).error).toBeNull();
  const adjusted = await staff.db.rpc("adjust_order_lines", { p_order: id, p_expected_lines: orderLineBaseline(id), p_lines: [{ sku_id: skuId, qty: 5 }], p_reason_code: "customer_request", p_reason: "customer raised", p_request_id: crypto.randomUUID() });
  expect(adjusted.error).toBeNull();
  expect((await admin.from("orders").select("status").eq("id", id).single()).data?.status).toBe("confirmed");
  expect(sql(`select count(*) from private.order_email_deliveries where order_id='${id}'`, true)).toEqual(["1"]);
});

it("rolls back the outbox with confirmation", async () => {
  const id = await submittedOrder();
  sql(`begin; set local role authenticated; set local request.jwt.claim.sub='${staff.userId}';
    select public.confirm_order('${id}','${crypto.randomUUID()}'); rollback;`);
  expect(sql(`select count(*) from private.order_email_deliveries where order_id='${id}'`, true)).toEqual(["0"]);
  expect((await admin.from("orders").select("status").eq("id", id).single()).data?.status).toBe("submitted");
});

it("freezes sender and recipient across uncertain retries, then prevents duplicate completion", async () => {
  const { deliveryId } = await confirmed();
  const first = (await lease(deliveryId))!;
  expect(first.payload.to).toBe(buyer.email);
  expect((await rawDatabase(admin).rpc("finish_order_email", { p_delivery: deliveryId, p_lease: first.lease_token, p_provider_id: null, p_error: "provider_uncertain" })).data).toBe(true);
  sql(`update private.order_email_deliveries set next_attempt_at=now() where id='${deliveryId}'`);
  const replay = (await lease(deliveryId, "Changed <changed@example.test>"))!;
  expect(replay.payload).toEqual(first.payload);
  expect(replay.lease_token).not.toBe(first.lease_token);
  expect((await rawDatabase(admin).rpc("finish_order_email", { p_delivery: deliveryId, p_lease: first.lease_token, p_provider_id: "stale", p_error: null })).data).toBe(false);
  const completion = { p_delivery: deliveryId, p_lease: replay.lease_token, p_provider_id: "provider-42", p_error: null };
  expect((await rawDatabase(admin).rpc("finish_order_email", completion)).data).toBe(true);
  expect((await rawDatabase(admin).rpc("finish_order_email", completion)).data).toBe(false);
  expect(await lease(deliveryId)).toBeUndefined();
});

it("backs off uncertain sends exponentially, caps at one hour, and never extends the dedupe window", async () => {
  const { deliveryId } = await confirmed();
  for (const minutes of [5, 10, 20, 40, 60, 60]) {
    const attempt = (await lease(deliveryId))!;
    expect((await rawDatabase(admin).rpc("finish_order_email", {
      p_delivery: deliveryId, p_lease: attempt.lease_token, p_provider_id: null, p_error: "provider_uncertain",
    })).data).toBe(true);
    const [delay] = sql(`select round(extract(epoch from (next_attempt_at-clock_timestamp()))/60)::text
      from private.order_email_deliveries where id='${deliveryId}'`, true);
    expect(Number(delay)).toBe(minutes);
    expect(await lease(deliveryId)).toBeUndefined();
    sql(`update private.order_email_deliveries set next_attempt_at=now() where id='${deliveryId}'`);
  }
  const last = (await lease(deliveryId))!;
  sql(`update private.order_email_deliveries set first_attempt_at=now()-interval '22 hours 50 minutes' where id='${deliveryId}'`);
  expect((await rawDatabase(admin).rpc("finish_order_email", {
    p_delivery: deliveryId, p_lease: last.lease_token, p_provider_id: null, p_error: "provider_uncertain",
  })).data).toBe(true);
  expect(sql(`select (next_attempt_at=first_attempt_at+interval '23 hours')::text
    from private.order_email_deliveries where id='${deliveryId}'`, true)).toEqual(["true"]);
});

it("blocks uncertainty beyond the provider dedupe window", async () => {
  const { deliveryId } = await confirmed();
  await lease(deliveryId);
  sql(`update private.order_email_deliveries set first_attempt_at=now()-interval '24 hours', lease_expires_at=now()-interval '1 minute' where id='${deliveryId}'`);
  expect(await lease(deliveryId)).toBeUndefined();
  expect(sql(`select state||':'||last_error from private.order_email_deliveries where id='${deliveryId}'`, true)).toEqual(["blocked:retry_window_expired"]);
});

it("keeps a customer name with a line break on one subject line", async () => {
  const name = (await admin.from("customers").select("name").eq("id", customer.customerId).single()).data!.name;
  await admin.from("customers").update({ name: "Demo Bar\n(Main St)" }).eq("id", customer.customerId).throwOnError();
  try {
    const { deliveryId } = await confirmed();
    const [subject] = sql(`select to_jsonb(payload->>'subject') from private.order_email_deliveries where id='${deliveryId}'`, true);
    expect(JSON.parse(subject)).toMatch(/confirmed for Demo Bar \(Main St\)$/);
  } finally {
    await admin.from("customers").update({ name }).eq("id", customer.customerId).throwOnError();
  }
});

it("names the account, the brewery's phone and the order, and never rewrites an attempted email", async () => {
  const text = (id: string) => sql(`select to_jsonb(payload->>'text') from private.order_email_deliveries where id='${id}'`, true).map(row => JSON.parse(row) as string)[0];
  const link = async (origin: string) => expect((await rawDatabase(admin).rpc("link_order_emails", { p_origin: origin })).error).toBeNull();
  const names = (await admin.from("customers").select("name, breweries(name)").eq("id", customer.customerId).single()).data!;
  const { deliveryId } = await confirmed();
  const [subject] = sql(`select payload->>'subject' from private.order_email_deliveries where id='${deliveryId}'`, true);
  expect(subject).toMatch(new RegExp(`confirmed for ${names.name}$`));
  expect(text(deliveryId)).toContain(` for ${names.name} with ${names.breweries.name} is confirmed.`);
  // No phone saved and one account: neither line is there.
  expect(text(deliveryId)).not.toMatch(/Questions about this order|more than one customer account/);

  const second = await seedCustomer(staff.breweryId, { name: "Second account" });
  sql(`update public.breweries set customer_phone='555-0100' where id='${staff.breweryId}';
    insert into public.customer_users(customer_id,user_id) values('${second.customerId}','${buyer.id}')`);
  try {
    const next = await confirmed();
    expect(text(next.deliveryId)).toContain(`Questions about this order? Call ${names.breweries.name} at 555-0100.`);
    expect(text(next.deliveryId)).toContain(`To see this order, open Me and switch to ${names.name}.`);
    await link("https://mgr.test");
    await link("https://changed.test");
    expect(text(next.deliveryId)).toMatch(new RegExp(`\\nOpen the order: https://mgr\\.test/portal/orders/${next.orderId}$`));
    const first = (await lease(next.deliveryId))!;
    expect(first.payload.text).toBe(text(next.deliveryId));
    expect(first.payload).not.toHaveProperty("portal_path");
  } finally {
    sql(`update public.breweries set customer_phone=null where id='${staff.breweryId}'; delete from public.customer_users where customer_id='${second.customerId}'`);
  }

  // Sent once without the link: every retry must send exactly those words.
  const attempted = await confirmed();
  const before = (await lease(attempted.deliveryId))!.payload.text;
  sql(`update private.order_email_deliveries set state='pending' where id='${attempted.deliveryId}'`);
  await link("https://mgr.test");
  expect(text(attempted.deliveryId)).toBe(before);
  expect((await rawDatabase(staff.db).rpc("link_order_emails", { p_origin: "https://mgr.test" })).error?.code).toBe("42501");
});

it("counts mail an outage holds or lost, never a bad address, and clears by itself", async () => {
  const count = async () => {
    const result = await rawDatabase(admin).rpc("count_undelivered_order_emails");
    expect(result.error).toBeNull();
    return result.data as number;
  };
  const { deliveryId } = await confirmed();
  // The queue is shared by every brewery on the test stack, so compare with what is already there.
  const before = await count();
  const added = async (state: string, error: string | null, firstAttempt: string, nextAttempt = "0 hours") => {
    sql(`update private.order_email_deliveries set state='${state}',last_error=${error ? `'${error}'` : "null"},
      first_attempt_at=now()-interval '${firstAttempt}',next_attempt_at=now()-interval '${nextAttempt}',lease_token=null,lease_expires_at=null where id='${deliveryId}'`);
    return await count() - before;
  };
  expect(await added("pending", "provider_uncertain", "10 minutes")).toBe(0);
  expect(await added("pending", "provider_uncertain", "2 hours")).toBe(1);
  expect(await added("accepted", null, "2 hours")).toBe(0);
  // The run that gives up returns no email to send, and still counts it for a day,
  // even when no run had reached the email for days.
  for (const firstAttempt of ["23 hours 5 minutes", "5 days"]) {
    expect(await added("pending", "provider_uncertain", firstAttempt, "22 hours")).toBe(1);
    expect(await lease(deliveryId)).toBeUndefined();
    expect(await count() - before).toBe(1);
  }
  expect(await added("blocked", "retry_window_expired", "5 days", "23 hours")).toBe(1);
  expect(await added("blocked", "retry_window_expired", "5 days", "25 hours")).toBe(0);
  expect(await added("blocked", "provider_rejected", "2 hours")).toBe(0);
  expect(await added("blocked", "no_recipient", "2 hours")).toBe(0);
  expect((await rawDatabase(staff.db).rpc("count_undelivered_order_emails")).error?.code).toBe("42501");
});

it.each(["first attempt", "retry"])("suppresses a cancelled order before its %s", async attempt => {
  const { orderId, deliveryId } = await confirmed();
  if (attempt === "retry") {
    const first = (await lease(deliveryId))!;
    const result = await rawDatabase(admin).rpc("finish_order_email", {
      p_delivery: deliveryId, p_lease: first.lease_token, p_provider_id: null, p_error: "provider_uncertain",
    });
    expect(result.data).toBe(true);
    sql(`update private.order_email_deliveries set next_attempt_at=now() where id='${deliveryId}'`);
  }
  await runCommand("cancel_order", { orderId, reason: "Customer changed their mind" }, staff);
  expect(await lease(deliveryId)).toBeUndefined();
  expect(sql(`select state||':'||last_error from private.order_email_deliveries where id='${deliveryId}'`, true))
    .toEqual(["suppressed:order_cancelled"]);
});

it.each(["confirmed", "picked", "shipped"])("keeps a %s order's confirmation eligible", async status => {
  const { orderId, deliveryId } = await confirmed();
  const [sent] = sql(`begin;
    update public.orders set status='${status}' where id='${orderId}';
    select public.lease_order_emails('orders@example.test') @> '[{"id":"${deliveryId}"}]'::jsonb;
    rollback;`, true);
  expect(sent).toBe("t");
});

it("leases confirmations before older weekly mail and keeps each kind oldest first", async () => {
  const first = await confirmed();
  const second = await confirmed();
  // The worker is global. Isolate the due set and roll back both leases.
  const batches = sql(`begin;
    lock table private.order_email_deliveries in share row exclusive mode;
    update private.order_email_deliveries set next_attempt_at='infinity' where state in ('pending','sending');
    update private.order_email_deliveries set state='pending', next_attempt_at=now(),
      created_at=case when id='${first.deliveryId}' then now()-interval '1 minute' else now() end
      where id in ('${first.deliveryId}','${second.deliveryId}');
    insert into private.order_email_deliveries (brewery_id, customer_id, user_id, recipient, digest_week, created_at, payload)
      select brewery_id, customer_id, user_id, recipient, date '2025-01-06' + 7*i,
        now()-interval '1 day'+i*interval '1 minute', jsonb_build_object('week',i)
      from private.order_email_deliveries cross join generate_series(1,18) i where id='${first.deliveryId}';
    select public.lease_order_emails('orders@example.test');
    select public.lease_order_emails('orders@example.test');
    rollback;`, true).map(row => JSON.parse(row) as { id: string; payload: { week?: number } }[]);
  expect(batches[0].slice(0, 2).map(row => row.id)).toEqual([first.deliveryId, second.deliveryId]);
  expect(batches[0].slice(2).map(row => row.payload.week)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(batches[1].map(row => row.payload.week)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17, 18]);
});

it("rechecks buyer access and never retargets a changed email", async () => {
  const { deliveryId } = await confirmed();
  await admin.from("customer_users").delete().eq("customer_id", customer.customerId).eq("user_id", buyer.id);
  expect(await lease(deliveryId)).toBeUndefined();
  expect(sql(`select state||':'||last_error from private.order_email_deliveries where id='${deliveryId}'`, true)).toEqual(["suppressed:recipient_changed"]);
  await admin.from("customer_users").insert({ customer_id: customer.customerId, user_id: buyer.id });
  const next = await confirmed();
  const changed = await admin.auth.admin.updateUserById(buyer.id, { email: `changed-${crypto.randomUUID()}@test.local` });
  expect(changed.error).toBeNull();
  expect(await lease(next.deliveryId)).toBeUndefined();
  expect((await admin.auth.admin.updateUserById(buyer.id, { email: buyer.email })).error).toBeNull();
});

it("keeps missing recipients visible and enforces service and tenant boundaries", async () => {
  await admin.from("customer_users").delete().eq("customer_id", customer.customerId).eq("user_id", buyer.id);
  const { orderId, deliveryId } = await confirmed();
  const own = await rawDatabase(staff.db).rpc("get_order_email_status", { p_brewery: staff.breweryId, p_order: orderId });
  expect(own.error).toBeNull();
  expect(own.data).toMatchObject([{ state: "blocked", last_error: "no_recipient" }]);
  expect(await lease(deliveryId)).toBeUndefined();
  const outsider = await makeStaffCtx((await makeBrewery()).id);
  expect((await rawDatabase(outsider.db).rpc("get_order_email_status", { p_brewery: staff.breweryId, p_order: orderId })).error).not.toBeNull();
  expect((await rawDatabase(staff.db).rpc("get_order_email_status", { p_brewery: outsider.breweryId, p_order: orderId })).error).not.toBeNull();
  const buyerDb = await asUser(buyer.email);
  expect((await rawDatabase(buyerDb).rpc("get_order_email_status", { p_brewery: staff.breweryId, p_order: orderId })).error).not.toBeNull();
  expect((await rawDatabase(staff.db).rpc("lease_order_emails", { p_from: "orders@example.test" })).error?.code).toBe("42501");
  expect((await rawDatabase(staff.db).rpc("finish_order_email", { p_delivery: deliveryId, p_lease: crypto.randomUUID(), p_provider_id: "fake", p_error: null })).error?.code).toBe("42501");
});


it("recovers a provider-accepted lost response through the durable runner once", async () => {
  expect((await admin.from("customer_users").insert({ customer_id: customer.customerId, user_id: buyer.id })).error).toBeNull();
  const { deliveryId } = await confirmed();
  vi.stubEnv("RESEND_API_KEY", "mock-only");
  vi.stubEnv("APP_URL", "https://mgr.test");
  vi.stubEnv("ORDER_EMAIL_FROM", "MGR <orders@example.test>");
  const accepted = new Map<string, transport.OrderEmail>();
  const send = vi.spyOn(transport, "sendOrderEmail").mockImplementation(async (id, message) => {
    if (!accepted.has(id)) { accepted.set(id, message); throw new TypeError("accepted but response lost"); }
    expect(message).toEqual(accepted.get(id));
    return `provider-${id}`;
  });
  await runOrderEmailBatch();
  expect(sql(`select state from private.order_email_deliveries where id='${deliveryId}'`, true)).toEqual(["pending"]);
  sql(`update private.order_email_deliveries set next_attempt_at=now() where id='${deliveryId}'`);
  vi.stubEnv("ORDER_EMAIL_FROM", "Changed <changed@example.test>");
  await runOrderEmailBatch();
  expect(sql(`select state||':'||provider_id from private.order_email_deliveries where id='${deliveryId}'`, true)).toEqual([`accepted:provider-${deliveryId}`]);
  await runOrderEmailBatch();
  expect(send.mock.calls.filter(([id]) => id === deliveryId)).toHaveLength(2);
  expect(accepted.get(deliveryId)?.from).toBe("MGR <orders@example.test>");
  expect(accepted.get(deliveryId)?.text).toContain("Open the order: https://mgr.test/portal/orders/");
});

// The worker itself is covered above; here only that confirming runs it once the response is out.
it("runs the email worker right after confirm_order instead of waiting for the scheduled job", async () => {
  const worker = vi.spyOn(jobs, "runOrderEmailBatch").mockResolvedValue({ accepted: 1, retry: 0, blocked: 0 });
  const id = await submittedOrder();
  after.mockClear();
  await runCommand("confirm_order", { orderId: id }, staff);
  expect(after).toHaveBeenCalledOnce();
  expect(worker).not.toHaveBeenCalled();
  await after.mock.calls[0][0]();
  expect(worker).toHaveBeenCalledOnce();
});
