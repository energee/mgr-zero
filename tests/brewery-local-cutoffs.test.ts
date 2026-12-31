import { beforeAll, describe, expect, it } from "vitest";
import { admin, makeBrewery, makeCustomerUser, makeStaffCtx, priceSku, seedCatalog, seedCustomer, seedLocation, sql } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

let ctx: Ctx;
let today: string;

beforeAll(async () => {
  const brewery = await makeBrewery();
  ctx = await makeStaffCtx(brewery.id);
  // One of these zones differs from UTC at every hour, without changing the server clock.
  const [zone, local, utc] = sql(`select concat_ws('|', zone,
    (now() at time zone zone)::date, (now() at time zone 'UTC')::date)
    from (values ('Pacific/Kiritimati'), ('Pacific/Pago_Pago')) zones(zone)
    where (now() at time zone zone)::date <> (now() at time zone 'UTC')::date limit 1`, true)[0].split("|");
  today = local;
  expect(today).not.toBe(utc);
  expect((await admin.from("breweries").update({ timezone: zone }).eq("id", brewery.id)).error).toBeNull();
});

async function material(name: string, vendorId: string) {
  return await runCommand("upsert_material", {
    name, category: "malt", baseUom: "lb", purchaseUom: "lb", defaultVendorId: vendorId,
  }, ctx) as { id: string };
}

async function plan(materialIds: string[], plannedOn: string) {
  const recipe = await runCommand("create_recipe", { name: `Cutoff ${crypto.randomUUID()}` }, ctx) as { id: string };
  const version = await runCommand("create_recipe_version", {
    recipeId: recipe.id,
    mashSchedule: [{ name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 }],
    brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
    ingredients: materialIds.map(materialId => ({ materialId, perBblQty: 1, stage: "mash" })),
  }, ctx) as { id: string };
  await runCommand("schedule_batch", { recipeVersionId: version.id, plannedOn, plannedBbl: 10 }, ctx);
}

describe("brewery-local purchasing cutoffs", () => {
  it("judges buy-by on the brewery day, including the last day still in reach, when drafting", async () => {
    const vendor = await runCommand("upsert_vendor", { name: "Local cutoff supply", leadTimeDays: 0 }, ctx) as { id: string };
    const onTime = await material("Local cutoff today", vendor.id);
    const late = await material("Local cutoff yesterday", vendor.id);
    const [yesterday] = sql(`select date '${today}' - 1`, true);
    await plan([onTime.id], today);
    await plan([late.id], yesterday);
    const requirements = await runCommand("get_material_requirements", {}, ctx) as { material_id: string; buy_by: string; out_of_reach: boolean }[];
    expect(requirements.find(row => row.material_id === onTime.id)).toMatchObject({ buy_by: today, out_of_reach: false });
    expect(requirements.find(row => row.material_id === late.id)).toMatchObject({ buy_by: yesterday, out_of_reach: true });
    const draft = await runCommand("draft_purchase_order_from_requirements", { materialIds: [onTime.id, late.id] }, ctx) as {
      purchaseOrderIds: string[]; skipped: { materialId: string; reason: string }[];
    };
    expect(draft.skipped).toEqual([{ materialId: late.id, reason: "out_of_reach" }]);
    expect(draft.purchaseOrderIds).toHaveLength(1);
    expect((await admin.from("purchase_order_lines").select("material_id").eq("po_id", draft.purchaseOrderIds[0])).data)
      .toEqual([{ material_id: onTime.id }]);
  });

  it("uses inclusive brewery-local contract dates, not UTC, to resolve Planning's vendor", async () => {
    const fallback = await runCommand("upsert_vendor", { name: "Contract fallback" }, ctx) as { id: string };
    const contracted = await runCommand("upsert_vendor", { name: "Contract local supply" }, ctx) as { id: string };
    const active = await material("Contract active today", fallback.id);
    const expired = await material("Contract ended yesterday", fallback.id);
    const future = await material("Contract starts tomorrow", fallback.id);
    const [yesterday, tomorrow] = sql(`select concat_ws('|', date '${today}' - 1, date '${today}' + 1)`, true)[0].split("|");
    for (const [m, startsOn, endsOn] of [[active, today, today], [expired, null, yesterday], [future, tomorrow, null]] as const) {
      await runCommand("upsert_material_contract", {
        vendorId: contracted.id, materialId: m.id, qtyCommitted: 100,
        ...(startsOn ? { startsOn } : {}), ...(endsOn ? { endsOn } : {}),
      }, ctx);
    }
    await plan([active.id, expired.id, future.id], tomorrow);
    const rows = await runCommand("get_material_requirements", {}, ctx) as { material_id: string; vendor_id: string; contract_id: string | null }[];
    expect(rows.find(row => row.material_id === active.id)).toMatchObject({ vendor_id: contracted.id, contract_id: expect.any(String) });
    for (const m of [expired, future]) expect(rows.find(row => row.material_id === m.id)).toMatchObject({ vendor_id: fallback.id, contract_id: null });
  });

  it("dates a sent PO and an omitted-date same-day receipt alike, preserving replay and zero lead time", async () => {
    const vendor = await runCommand("upsert_vendor", { name: "Same day supply" }, ctx) as { id: string };
    const malt = await material("Same day malt", vendor.id);
    const location = await seedLocation(ctx.breweryId);
    const po = await runCommand("create_purchase_order", { vendorId: vendor.id, lines: [{ materialId: malt.id, qtyOrdered: 1 }] }, ctx) as { id: string };
    const requestId = crypto.randomUUID();
    const input = { poId: po.id, sentVia: "external" };
    const execution = { requestId, correlationId: requestId };
    const sent = await runCommand("send_purchase_order", input, ctx, execution);
    expect(sent).toMatchObject({ ordered_on: today });
    expect(await runCommand("send_purchase_order", input, ctx, execution)).toEqual(sent);
    const detail = await runCommand("get_purchase_order", { poId: po.id }, ctx) as { lines: { id: string }[] };
    await runCommand("receive_purchase_order", {
      poId: po.id, locationId: location.id, binId: location.binId,
      lines: [{ poLineId: detail.lines[0].id, qtyCounted: 1 }],
    }, ctx);
    const [row] = await runCommand("list_vendors_and_contracts", { vendorId: vendor.id }, ctx) as { observed: { n: number; avg_lead_days: number; avg_first_lead_days: number }[] }[];
    expect(row.observed).toMatchObject([{ n: 1, avg_lead_days: 0, avg_first_lead_days: 0 }]);
  });

  it("dates packaging demand from undated orders on the brewery day", async () => {
    const customer = await seedCustomer(ctx.breweryId);
    const catalog = await seedCatalog(ctx.breweryId, { product: "Undated demand" });
    const source = await seedLocation(ctx.breweryId, { name: "Undated demand warehouse" });
    await priceSku(ctx.breweryId, { ...catalog, saleChannelId: customer.saleChannelId, cents: 1000 });
    const order = await runCommand("create_order", {
      kind: "wholesale", ...customer, fromLocationId: source.id, lines: [{ skuId: catalog.skuId, qty: 2 }],
    }, ctx) as { order_id: string };
    await runCommand("submit_order", { orderId: order.order_id }, ctx);
    await runCommand("confirm_order", { orderId: order.order_id }, ctx);
    const { data, error } = await ctx.db.rpc("order_packaging_shortfall_rows");
    expect(error).toBeNull();
    expect(data?.find(row => row.sku_id === catalog.skuId)).toMatchObject({ units: 2, needed_by: today });
  });

  it("judges a state registration on the brewery day when a sample is previewed", async () => {
    const { id: locationId, binId } = await seedLocation(ctx.breweryId, { name: "Registration cutoff warehouse" });
    const chat = await runCommand("create_chat_conversation", {}, ctx) as { id: string };
    const [yesterday, tomorrow] = sql(`select concat_ws('|', date '${today}' - 1, date '${today}' + 1)`, true)[0].split("|");
    const warnings = async (approvedOn: string, expiresOn: string) => {
      const { skuId, brandId } = await seedCatalog(ctx.breweryId, { product: `Registered ${crypto.randomUUID()}` });
      await runCommand("record_movement", { skuId, locationId, binId, qty: 5, type: "opening_balance" }, ctx);
      await admin.from("state_registrations").insert({ brewery_id: ctx.breweryId, brand_id: brandId, state: "PA", approved_on: approvedOn, expires_on: expiresOn }).throwOnError();
      const { preview } = await runCommand("preview_command", {
        name: "record_movement", conversationId: chat.id, input: { skuId, locationId, binId, qty: -1, type: "sample", destState: "PA" },
      }, ctx) as { preview: { warnings: string[] } };
      return preview.warnings;
    };
    expect(await warnings(today, today)).toEqual([]);
    expect(await warnings(yesterday, yesterday)).toEqual([expect.stringContaining("is not registered in PA")]);
    expect(await warnings(tomorrow, tomorrow)).toEqual([expect.stringContaining("is not registered in PA")]);
  });
});

it("keeps the brewery's current week visible on Sunday after UTC has reached Monday", async () => {
  const brewery = await makeBrewery();
  const staff = await makeStaffCtx(brewery.id);
  const catalog = await seedCatalog(brewery.id, { product: "Sunday plan" });
  const customer = await seedCustomer(brewery.id);
  const buyer = await makeCustomerUser(customer.customerId);
  const [monday, sunday] = sql(`select concat_ws('|', date_trunc('week', now())::date - 7,
    date_trunc('week', now())::date - 1)`, true)[0].split("|");
  expect((await admin.from("batches").insert({ brewery_id: brewery.id, intended_brand_id: catalog.brandId,
    planned_on: monday, planned_bbl: 20, created_by: staff.userId })).error).toBeNull();
  // Freeze only this transaction's brewery clock at Sunday; the portal query,
  // membership checks and real batch rows still execute in Postgres. Rollback
  // restores the clock helper without touching another session's definition.
  const rows = sql(`begin;
    create or replace function private.brewery_today(p_brewery uuid) returns date
      language sql stable set search_path = '' as $$ select date '${sunday}' $$;
    select set_config('request.jwt.claim.sub', '${buyer.id}', true) is not null;
    set local role authenticated;
    select planned_week from public.portal_schedule where brewery_id='${brewery.id}';
    rollback;`, true);
  expect(rows).toEqual(["t", monday]);
});
