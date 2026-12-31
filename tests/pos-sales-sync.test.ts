import { squareSearchSchema } from "./provider-payloads";
import { rawDatabase } from "./raw-database";
import { describe, expect, it, vi } from "vitest";
import { runCommand } from "@/lib/commands/registry";
import { SquareClient, syncSquareCatalog, syncSquareSales } from "@/lib/pos";
import { beginSquareSalesSync, type SquareSalesSyncStart } from "@/lib/supabase/integration-tokens";
import "@/lib/commands/all";
import { admin, channelId, ins, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedPour, sql } from "./helpers";

const config = {
  applicationId: "app",
  applicationSecret: "secret",
  redirectUri: "https://mgr.test/api/integrations/square/oauth",
  environment: "sandbox" as const,
};

type Order = Record<string, unknown>;

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function squareFetch(merchantId: string, pages: (body: Record<string, unknown>) => Response | Promise<Response>, locations = [
  { id: "L1", name: "Taproom", status: "ACTIVE", merchant_id: merchantId },
  { id: "L2", name: "Beer garden", status: "ACTIVE", merchant_id: merchantId },
]) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/v2/locations")) return response({ locations });
    if (url.endsWith("/v2/orders/search")) return pages(JSON.parse(String(init?.body)) as Record<string, unknown>);
    throw new Error(`unexpected Square request ${url}`);
  });
}

function saleOrder(input: {
  id: string; location?: string; version?: number; updatedAt: string; createdAt?: string;
  lines?: Record<string, unknown>[]; returns?: Record<string, unknown>[];
}): Order {
  return {
    id: input.id,
    location_id: input.location ?? "L1",
    version: input.version ?? 1,
    state: "COMPLETED",
    created_at: input.createdAt ?? input.updatedAt,
    updated_at: input.updatedAt,
    line_items: input.lines ?? [],
    returns: input.returns ?? [],
  };
}

const line = (uid: string, variation: string, quantity: string, amount = 1600, extra: Record<string, unknown> = {}) => ({
  uid,
  catalog_object_id: variation,
  catalog_version: 11,
  quantity,
  item_type: "ITEM",
  total_money: { amount, currency: "USD" },
  ...extra,
});

const returned = (uid: string, sourceLine: string | null, quantity: string, extra: Record<string, unknown> = {}) => ({
  uid,
  ...(sourceLine ? { source_line_item_uid: sourceLine } : {}),
  catalog_object_id: "V1",
  catalog_version: 11,
  quantity,
  item_type: "ITEM",
  total_money: { amount: 1600, currency: "USD" },
  ...extra,
});

async function fixture(options: { squareCatalog?: boolean } = {}) {
  const brewery = await makeBrewery();
  const ctx = await makeStaffCtx(brewery.id, "admin");
  const merchantId = `merchant-${crypto.randomUUID()}`;
  const connection = await admin.from("pos_connections").insert({
    brewery_id: brewery.id, merchant_id: merchantId, state: "connected", credential_version: 1,
    access_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  }).select("id").single();
  expect(connection.error).toBeNull();
  sql(`insert into private.integration_tokens(brewery_id,provider,connection_id,access_token,refresh_token,credential_version)
    values('${brewery.id}','square','${connection.data!.id}','access','refresh',1)`);
  const one = await seedLocation(brewery.id, { name: "Taproom", uses: ["taproom"] });
  const two = await seedLocation(brewery.id, { name: "Beer garden", uses: ["taproom"] });
  const catalog = await seedCatalog(brewery.id, { product: "Hazy", packageType: "keg", bblPerUnit: .5 });
  const pour = { id: await seedPour(brewery.id, { brandId: catalog.brandId, name: "Pint", ounces: 16 }) };
  expect((await admin.from("pos_locations").insert([
    { brewery_id: brewery.id, connection_id: connection.data!.id, external_location_id: "L1", location_id: one.id },
    { brewery_id: brewery.id, connection_id: connection.data!.id, external_location_id: "L2", location_id: two.id },
  ])).error).toBeNull();
  if (options.squareCatalog !== false) {
    expect((await admin.from("pos_catalog_variations").insert({
      brewery_id: brewery.id, connection_id: connection.data!.id, external_item_id: "I1", external_variation_id: "V1",
      external_item_name: "Hazy", external_variation_name: "Pint", source_version: 11, available: false,
    })).error).toBeNull();
    expect((await admin.from("pos_item_mappings").insert({
      brewery_id: brewery.id, connection_id: connection.data!.id, external_item_id: "I1", external_variation_id: "V1",
      format_id: pour.id,
    })).error).toBeNull();
  }
  return { brewery, ctx, merchantId, connectionId: connection.data!.id as string, locations: [one, two], catalog, pour };
}

function currentExpected(breweryId: string) {
  return Number(sql(`select coalesce(sum(e.expected_bbl),0)::text from private.pos_current_sales s
    join public.pos_sale_expectations e on e.sale_id=s.id where s.brewery_id='${breweryId}' and s.contributes`)[0]);
}

describe("Square durable sales sync", () => {
  it("uses the brewery and sold-time index without ranking the full sales history", async () => {
    const f = await fixture({ squareCatalog: false });
    sql(`insert into public.pos_sales(brewery_id,connection_id,external_order_id,external_line_id,source_version,
        fact_kind,fact_status,sold_at,qty,source_quantity)
      select '${f.brewery.id}','${f.connectionId}','PLAN-'||n,'line',1,'sale','accepted',
        '2025-01-01'::timestamptz + n * interval '1 hour',1,'1'
      from generate_series(1,4000) n;
      insert into private.square_order_snapshots(brewery_id,connection_id,merchant_id,external_order_id,source_version,snapshot_hash)
      select brewery_id,connection_id,'${f.merchantId}',external_order_id,source_version,'plan'
      from public.pos_sales where connection_id='${f.connectionId}';
      analyze public.pos_sales;
      analyze private.square_order_snapshots`);
    const plan = sql(`explain (format json) select * from private.pos_current_sales
      where brewery_id='${f.brewery.id}' and sold_at >= '2025-06-01'::timestamptz
        and sold_at < '2025-06-08'::timestamptz`).join("\n");
    expect(plan).toContain("pos_sales_sold_idx");
    expect(plan).not.toContain("WindowAgg");
  });

  it("keeps fallback revisions current and never revives a line newer than its last order snapshot", async () => {
    const f = await fixture({ squareCatalog: false });
    sql(`insert into public.pos_sales(brewery_id,connection_id,external_order_id,external_line_id,source_version,
        fact_kind,fact_status,sold_at,qty,source_quantity)
      select '${f.brewery.id}','${f.connectionId}',orders.id,'line',v,'sale','accepted','2026-09-10',v,v::text
      from (values ('NO-SNAPSHOT'),('STALE-SNAPSHOT')) orders(id) cross join generate_series(1,2) v;
      insert into private.square_order_snapshots(brewery_id,connection_id,merchant_id,external_order_id,source_version,snapshot_hash)
      values('${f.brewery.id}','${f.connectionId}','${f.merchantId}','STALE-SNAPSHOT',1,'old')`);
    expect(sql(`select external_order_id||':'||source_version||':'||qty::integer||':'||contributes
      from private.pos_current_sales where brewery_id='${f.brewery.id}' order by external_order_id`))
      .toEqual(["NO-SNAPSHOT:2:2:true"]);
  });

  it("keeps one physical count effect while a delayed sale and linked refund change expected only", async () => {
    const f = await fixture();
    const today = sql("select (now() at time zone 'America/New_York')::date")[0];
    const at = (days: number) => new Date(`${today}T16:00:00Z`).getTime() + days * 86_400_000;
    const priorAt = new Date(at(-14)).toISOString();
    const countedAt = new Date(at(-7)).toISOString();
    const prior = await ins("taproom_counts", {
      brewery_id: f.brewery.id, location_id: f.locations[0].id, counted_on: priorAt.slice(0, 10),
      observed_at: priorAt, created_at: priorAt, counted_by: f.ctx.userId,
    });
    const counted = await ins("taproom_counts", {
      brewery_id: f.brewery.id, location_id: f.locations[0].id, counted_on: countedAt.slice(0, 10),
      observed_at: countedAt, created_at: countedAt, counted_by: f.ctx.userId, prior_count_id: prior.id,
    });
    const movement = await ins("inventory_movements", {
      brewery_id: f.brewery.id, location_id: f.locations[0].id, bin_id: f.locations[0].binId,
      sku_id: f.catalog.skuId, qty: -2, type: "depletion", sale_channel_id: await channelId(f.brewery.id, "Taproom"),
      tax_treatment: "taxable", created_by: f.ctx.userId, ref: counted.id, created_at: countedAt,
    });
    await ins("taproom_count_lines", {
      brewery_id: f.brewery.id, count_id: counted.id, location_id: f.locations[0].id, bin_id: f.locations[0].binId,
      sku_id: f.catalog.skuId, qty_before: 10, qty_counted: 8, movement_id: movement.id,
    });

    const soldAt = new Date(at(-10)).toISOString();
    const saleUpdated = new Date(Date.now() - 120_000).toISOString();
    const sale = saleOrder({ id: "COUNT-OVERLAP-SALE", updatedAt: saleUpdated, createdAt: soldAt, lines: [line("beer", "V1", "2")] });
    await syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config,
      squareFetch(f.merchantId, () => response({ orders: [sale] }))));
    const afterSale = await runCommand("get_taproom_variance", { locationId: f.locations[0].id, weeks: 4 }, f.ctx) as {
      periods: { count_id: string; expected_bbl: number; actual_bbl: number }[];
    };
    expect(afterSale.periods.find((period) => period.count_id === counted.id)).toMatchObject({ expected_bbl: 32 / 3968, actual_bbl: 1 });

    const refund = saleOrder({ id: "COUNT-OVERLAP-REFUND", updatedAt: new Date(Date.now() - 60_000).toISOString(), createdAt: soldAt, returns: [
      { uid: "refund", source_order_id: "COUNT-OVERLAP-SALE", return_line_items: [returned("beer-refund", "beer", "1")] },
    ] });
    const refundRequest = crypto.randomUUID();
    const refundResult = await syncSquareSales(f.ctx, refundRequest, new SquareClient(config,
      squareFetch(f.merchantId, () => response({ orders: [refund] }))));
    const retryFetch = squareFetch(f.merchantId, () => { throw new Error("completed overlap replay contacted Square"); });
    await expect(syncSquareSales(f.ctx, refundRequest, new SquareClient(config, retryFetch))).resolves.toEqual(refundResult);
    expect(retryFetch).not.toHaveBeenCalled();

    const afterRefund = await runCommand("get_taproom_variance", { locationId: f.locations[0].id, weeks: 4 }, f.ctx) as {
      periods: { count_id: string; expected_bbl: number; actual_bbl: number }[];
    };
    expect(afterRefund.periods.find((period) => period.count_id === counted.id)).toMatchObject({ expected_bbl: 16 / 3968, actual_bbl: 1 });
    expect(sql(`select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}'`)).toEqual(["1"]);
    expect(sql(`select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}' and ref='${counted.id}'`)).toEqual(["1"]);
  });

  it("rejects a disjoint same-version order snapshot atomically and replays an exact removal tombstone", async () => {
    const f = await fixture();
    const updated1 = new Date(Date.now() - 120_000).toISOString();
    const v1 = saleOrder({ id: "SNAPSHOT", version: 1, updatedAt: updated1, lines: [line("A", "V1", "1")] });
    await syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config,
      squareFetch(f.merchantId, () => response({ orders: [v1] }))));
    const before = sql(`select (select count(*) from public.pos_sales where brewery_id='${f.brewery.id}')||':'||
      (select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}')||':'||
      (select sales_synced_through::text from public.pos_connections where id='${f.connectionId}')`)[0];

    const driftRequest = crypto.randomUUID();
    const disjointV1 = saleOrder({ id: "SNAPSHOT", version: 1, updatedAt: updated1, lines: [line("B", "V1", "3")] });
    await expect(syncSquareSales(f.ctx, driftRequest, new SquareClient(config,
      squareFetch(f.merchantId, () => response({ orders: [disjointV1] }))))).rejects.toMatchObject({ status: 409 });
    expect(sql(`select (select count(*) from public.pos_sales where brewery_id='${f.brewery.id}')||':'||
      (select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}')||':'||
      (select sales_synced_through::text from public.pos_connections where id='${f.connectionId}')`)).toEqual([before]);
    expect(sql(`select pages||':'||coalesce(cursor,'none')||':'||status from private.square_sales_syncs
      where request_id='${driftRequest}'`)).toEqual(["0:none:in_progress"]);

    const updated2 = new Date(Date.now() - 60_000).toISOString();
    const removedV2 = saleOrder({ id: "SNAPSHOT", version: 2, updatedAt: updated2, lines: [] });
    await syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config,
      squareFetch(f.merchantId, () => response({ orders: [removedV2] }))));
    await syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config,
      squareFetch(f.merchantId, () => response({ orders: [removedV2] }))));
    expect(sql(`select source_version::text||':'||external_line_id||':'||fact_status from public.pos_sales
      where brewery_id='${f.brewery.id}' and external_order_id='SNAPSHOT' order by source_version`))
      .toEqual(["1:A:accepted", "2:A:removed"]);
    expect(currentExpected(f.brewery.id)).toBe(0);
    expect(sql(`select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
  });

  it("keeps a sale before catalog visible and reconciles it through a later deleted variation mapping", async () => {
    const f = await fixture({ squareCatalog: false });
    const order = saleOrder({ id: "BEFORE-CATALOG", updatedAt: new Date(Date.now() - 60_000).toISOString(),
      lines: [line("early", "V1", "1")] });
    await syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config,
      squareFetch(f.merchantId, () => response({ orders: [order] }))));
    const identityBefore = sql(`select source_hash||':'||external_order_id||':'||external_line_id||':'||source_version::text
      from public.pos_sales where brewery_id='${f.brewery.id}'`)[0];
    const queue = await f.ctx.db.from("pos_unmapped_items").select("brewery_id,external_item_id,external_variation_id")
      .eq("brewery_id", f.brewery.id);
    expect(queue.error).toBeNull();
    expect(queue.data).toEqual([{ brewery_id: f.brewery.id, external_item_id: null, external_variation_id: "V1" }]);
    const foreign = await makeBrewery();
    const foreignCtx = await makeStaffCtx(foreign.id, "admin");
    const foreignQueue = await foreignCtx.db.from("pos_unmapped_items").select("brewery_id").eq("brewery_id", f.brewery.id);
    expect(foreignQueue.error).toBeNull();
    expect(foreignQueue.data).toEqual([]);
    const privateRead = await rawDatabase(f.ctx.db).schema("private").from("square_order_snapshots").select("external_order_id");
    expect(privateRead.error).not.toBeNull();

    const catalogFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/v2/locations")) return response({ locations: [
        { id: "L1", name: "Taproom", status: "ACTIVE", merchant_id: f.merchantId },
        { id: "L2", name: "Beer garden", status: "ACTIVE", merchant_id: f.merchantId },
      ] });
      if (url.endsWith("/v2/catalog/search")) return response({ objects: [{ id: "I1", type: "ITEM", version: 12,
        item_data: { name: "Hazy", variations: [{ id: "V1", type: "ITEM_VARIATION", version: 12, is_deleted: true,
          item_variation_data: { item_id: "I1", name: "Pint" } }] } }] });
      throw new Error(`unexpected Square request ${url}`);
    });
    await syncSquareCatalog(f.ctx, crypto.randomUUID(), new SquareClient(config, catalogFetch));
    expect(sql(`select available::text from public.pos_catalog_variations where connection_id='${f.connectionId}'
      and external_variation_id='V1'`)).toEqual(["false"]);
    const mapped = await f.ctx.db.rpc("set_pos_item_mapping", { p_brewery: f.brewery.id, p_external_item: "I1",
      p_external_variation: "V1", p_sku: null, p_format: f.pour.id, p_ignored: false, p_request_id: crypto.randomUUID() });
    expect(mapped.error).toBeNull();
    expect(sql(`select source_hash||':'||external_order_id||':'||external_line_id||':'||source_version::text
      from public.pos_sales where brewery_id='${f.brewery.id}'`)).toEqual([identityBefore]);
    expect(sql(`select (external_item_id is null)::text from public.pos_sales where brewery_id='${f.brewery.id}'`)).toEqual(["true"]);
    expect(currentExpected(f.brewery.id)).toBeCloseTo(16 / 3968, 10);
    expect(sql(`select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
  });

  it("keeps the sales watermark monotonic when a later request completes before an older one", async () => {
    const f = await fixture();
    let enterA!: () => void, releaseA!: () => void;
    const enteredA = new Promise<void>((resolve) => { enterA = resolve; });
    const releasedA = new Promise<void>((resolve) => { releaseA = resolve; });
    const requestA = crypto.randomUUID(), requestB = crypto.randomUUID();
    const a = syncSquareSales(f.ctx, requestA, new SquareClient(config, squareFetch(f.merchantId, async () => {
      enterA(); await releasedA; return response({ orders: [] });
    })));
    await enteredA;
    await new Promise((resolve) => setTimeout(resolve, 10));
    let afterB = "";
    try {
      await syncSquareSales(f.ctx, requestB, new SquareClient(config,
        squareFetch(f.merchantId, () => response({ orders: [] }))));
      afterB = sql(`select sales_synced_through::text from public.pos_connections where id='${f.connectionId}'`)[0];
    } finally {
      releaseA();
    }
    await a;
    const [aEnd, bEnd] = sql(`select ends_at::text from private.square_sales_syncs where request_id='${requestA}';
      select ends_at::text from private.square_sales_syncs where request_id='${requestB}'`);
    expect(Date.parse(bEnd)).toBeGreaterThan(Date.parse(aEnd));
    expect(sql(`select sales_synced_through::text from public.pos_connections where id='${f.connectionId}'`)).toEqual([afterB]);
    expect(sql(`select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}'`)).toEqual(["4"]);
    expect(sql(`select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
  });

  it("keeps an empty newer order version current when a delayed older line finishes afterward", async () => {
    const f = await fixture();
    const updated1 = new Date(Date.now() - 120_000).toISOString();
    const updated2 = new Date(Date.now() - 60_000).toISOString();
    let enterA!: () => void, releaseA!: () => void;
    const enteredA = new Promise<void>((resolve) => { enterA = resolve; });
    const releasedA = new Promise<void>((resolve) => { releaseA = resolve; });
    const older = saleOrder({ id: "EMPTY-NEWER", version: 1, updatedAt: updated1, lines: [line("old", "V1", "4")] });
    const newer = saleOrder({ id: "EMPTY-NEWER", version: 2, updatedAt: updated2, lines: [] });
    const a = syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config, squareFetch(f.merchantId, async () => {
      enterA(); await releasedA; return response({ orders: [older] });
    })));
    await enteredA;
    try {
      await syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config,
        squareFetch(f.merchantId, () => response({ orders: [newer] }))));
    } finally {
      releaseA();
    }
    await a;
    expect(sql(`select source_version::text from private.square_order_snapshots where brewery_id='${f.brewery.id}'
      and external_order_id='EMPTY-NEWER' order by source_version`)).toEqual(["1", "2"]);
    expect(sql(`select source_version::text||':'||external_line_id||':'||fact_status from public.pos_sales
      where brewery_id='${f.brewery.id}' and external_order_id='EMPTY-NEWER'`)).toEqual(["1:old:accepted"]);
    expect(sql(`select external_line_id from private.pos_current_sales where brewery_id='${f.brewery.id}'
      and external_order_id='EMPTY-NEWER'`)).toEqual([]);
    const listing = await runCommand("list_pos_sales", {}, f.ctx) as { sales: Array<{ id: string; externalOrderId: string; current: boolean }> };
    const historical = listing.sales.find((sale) => sale.externalOrderId === "EMPTY-NEWER");
    expect(historical).toMatchObject({ current: false });
    const detail = await runCommand("get_pos_sale", { saleId: historical!.id }, f.ctx) as {
      sale: { current: boolean }; revisions: Array<{ current: boolean }>;
    };
    expect(detail.sale.current).toBe(false);
    expect(detail.revisions).toEqual([expect.objectContaining({ current: false })]);
    expect(currentExpected(f.brewery.id)).toBe(0);
    expect(sql(`select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
  });

  it("deduplicates pages and retries while preserving sales, linked returns, exchanges, unsupported facts, and zero inventory writes", async () => {
    const f = await fixture();
    const now = new Date(), late = new Date(now.getTime() - 10 * 86_400_000).toISOString();
    const updated = new Date(now.getTime() - 60_000).toISOString();
    const orders = [
      saleOrder({ id: "O1", updatedAt: updated, lines: [line("same", "V1", "2", 3200)] }),
      saleOrder({ id: "O2", location: "L2", updatedAt: updated, lines: [line("same", "V1", "1")] }),
      saleOrder({ id: "EX", updatedAt: updated, lines: [line("new", "V1", "1")], returns: [
        { uid: "RET", source_order_id: "O1", return_line_items: [returned("r1", "same", "1")] },
      ] }),
      saleOrder({ id: "CUSTOM", updatedAt: updated, returns: [
        { uid: "CUSTOM-RET", source_order_id: "O1", return_line_items: [
          { uid: "custom", quantity: "1", item_type: "CUSTOM_AMOUNT", total_money: { amount: 500, currency: "USD" } },
        ] },
      ] }),
      saleOrder({ id: "UNLINKED", updatedAt: updated, returns: [
        { uid: "UNLINKED-RET", return_line_items: [returned("unlinked", null, "1")] },
      ] }),
      saleOrder({ id: "MEASURED", updatedAt: updated, lines: [line("measured", "V1", "1.25", 2000, {
        quantity_unit: { measurement_unit: { weight_unit: "GENERIC_POUND" }, precision: 2 },
      })] }),
      saleOrder({ id: "PRECISE", updatedAt: updated, lines: [line("precise", "V1", "1.00001")] }),
      saleOrder({ id: "LATE", updatedAt: updated, createdAt: late, lines: [line("late", "V1", "1")] }),
      saleOrder({ id: "OVER", updatedAt: updated, returns: [
        { uid: "OVER-RET", source_order_id: "O1", return_line_items: [returned("over", "same", "2")] },
      ] }),
    ];
    const seenBodies: Record<string, unknown>[] = [];
    const fetcher = squareFetch(f.merchantId, (body) => {
      seenBodies.push(body);
      return body.cursor ? response({ orders: orders.slice(2) }) : response({ orders: orders.slice(0, 4), cursor: "page-2" });
    });
    const requestId = crypto.randomUUID();
    const before = sql(`select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}'`)[0];
    const first = await syncSquareSales(f.ctx, requestId, new SquareClient(config, fetcher));
    const after = sql(`select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}'`)[0];

    expect(first).toMatchObject({ complete: true, acceptedFacts: 5, unsupportedFacts: 5, pages: 2, locations: 2 });
    expect(after).toBe(before);
    expect(seenBodies).toHaveLength(2);
    for (const body of seenBodies) {
      expect(body).toMatchObject({
        location_ids: ["L1", "L2"],
        query: { filter: { date_time_filter: { updated_at: { start_at: expect.any(String), end_at: expect.any(String) } } },
          sort: { sort_field: "UPDATED_AT", sort_order: "ASC" } },
        return_entries: false,
      });
    }
    expect((seenBodies[1] as { cursor?: string }).cursor).toBe("page-2");
    expect(squareSearchSchema.parse(seenBodies[0]).query.filter.date_time_filter.updated_at)
      .toEqual(squareSearchSchema.parse(seenBodies[1]).query.filter.date_time_filter.updated_at);

    expect(sql(`select external_order_id||':'||external_line_id from public.pos_sales
      where brewery_id='${f.brewery.id}' and external_line_id='same' order by external_order_id`)).toEqual(["O1:same", "O2:same"]);
    expect(sql(`select external_order_id||':'||fact_status||':'||coalesce(unsupported_reason,'') from public.pos_sales
      where brewery_id='${f.brewery.id}' and fact_status='unsupported' order by external_order_id`)).toEqual([
        "CUSTOM:unsupported:custom_amount", "MEASURED:unsupported:measured_quantity",
        "OVER:unsupported:return_quantity_exceeds_source", "PRECISE:unsupported:unsupported_count_quantity",
        "UNLINKED:unsupported:unlinked_return",
      ]);
    expect(sql(`select source_quantity from public.pos_sales where brewery_id='${f.brewery.id}' and external_order_id in ('MEASURED','PRECISE') order by external_order_id`))
      .toEqual(["1.25", "1.00001"]);
    expect(currentExpected(f.brewery.id)).toBeCloseTo(4 * 16 / 3968, 10);

    const retry = squareFetch(f.merchantId, () => { throw new Error("completed replay contacted Square"); });
    await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, retry))).resolves.toEqual(first);
    expect(retry).not.toHaveBeenCalled();
    expect(sql(`select count(*) from public.pos_sales where brewery_id='${f.brewery.id}'`)).toEqual(["10"]);
    expect(sql(`select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}'`)).toEqual([before]);
  });

  it("appends revised quantities and removals without letting a duplicate or late older revision become current", async () => {
    const f = await fixture();
    const updated1 = new Date(Date.now() - 120_000).toISOString();
    const updated2 = new Date(Date.now() - 60_000).toISOString();
    const v1 = saleOrder({ id: "REV", version: 1, updatedAt: updated1, lines: [line("keep", "V1", "1"), line("remove", "V1", "2")] });
    await syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config, squareFetch(f.merchantId, () => response({ orders: [v1] }))));
    expect(currentExpected(f.brewery.id)).toBeCloseTo(3 * 16 / 3968, 10);

    const v2 = saleOrder({ id: "REV", version: 2, updatedAt: updated2, lines: [line("keep", "V1", "2")] });
    await syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config, squareFetch(f.merchantId, () => response({ orders: [v2] }))));
    expect(sql(`select source_version::text||':'||external_line_id||':'||fact_status from public.pos_sales
      where brewery_id='${f.brewery.id}' and external_order_id='REV' order by source_version,external_line_id`)).toEqual([
        "1:keep:accepted", "1:remove:accepted", "2:keep:accepted", "2:remove:removed",
    ]);
    expect(currentExpected(f.brewery.id)).toBeCloseTo(2 * 16 / 3968, 10);
    expect(Number(sql(`select sum(e.expected_bbl)::text from public.pos_sale_expectations e
      join public.pos_sales s on s.id=e.sale_id where s.brewery_id='${f.brewery.id}' and s.external_order_id='REV'`)[0]))
      .toBeCloseTo(5 * 16 / 3968, 10);

    await syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config, squareFetch(f.merchantId, () => response({ orders: [v1] }))));
    expect(currentExpected(f.brewery.id)).toBeCloseTo(2 * 16 / 3968, 10);
    expect(sql(`select count(*) from public.pos_sales where brewery_id='${f.brewery.id}' and external_order_id='REV'`)).toEqual(["4"]);
    expect(sql(`select external_line_id from private.pos_current_sales where brewery_id='${f.brewery.id}' and external_order_id='REV' order by 1`))
      .toEqual(["keep", "remove"]);
  });

  it("imports an order without a version, and lets any real version outrank it", async () => {
    const f = await fixture();
    const at = (secondsAgo: number) => new Date(Date.now() - secondsAgo * 1000).toISOString();
    const createdAt = at(300);
    const order = (updatedAt: string, qty: string, version?: number) =>
      ({ ...saleOrder({ id: "REGISTER", createdAt, updatedAt, lines: [line("beer", "V1", qty)] }), version });
    const sync = (value: Order) => syncSquareSales(f.ctx, crypto.randomUUID(),
      new SquareClient(config, squareFetch(f.merchantId, () => response({ orders: [value] }))));
    const facts = () => sql(`select count(*) from public.pos_sales where brewery_id='${f.brewery.id}' and external_order_id='REGISTER'`);
    const expectQuantity = (qty: number) => expect(currentExpected(f.brewery.id)).toBeCloseTo(qty * 16 / 3968, 10);

    const first = order(at(240), "1");
    await sync(first);
    expectQuantity(1);
    const listing = await runCommand("list_pos_sales", {}, f.ctx) as { sales: { sourceVersion: string | null; current: boolean }[] };
    expect(listing.sales).toEqual([expect.objectContaining({ sourceVersion: null, current: true })]);

    const second = order(at(180), "2");
    await sync(second);
    expectQuantity(2);
    expect(facts()).toEqual(["2"]);

    for (const seen of [second, first]) await sync(seen);
    expectQuantity(2);
    expect(facts()).toEqual(["2"]);

    await sync(order(at(120), "3", 1));
    expectQuantity(3);
    await sync(order(at(60), "4"));
    expectQuantity(3);
  });

  it("resumes from the last saved update time and records coverage only after all locations and pages complete", async () => {
    const f = await fixture();
    const locations = Array.from({ length: 11 }, (_, index) => ({ id: `L${index + 1}`, name: `Location ${index + 1}`,
      status: "ACTIVE", merchant_id: f.merchantId }));
    expect((await admin.from("pos_locations").update({ location_id: null }).eq("connection_id", f.connectionId)
      .eq("external_location_id", "L2")).error).toBeNull();
    const updated = new Date(Date.now() - 60_000).toISOString();
    const pageOne = saleOrder({ id: "PAGE1", updatedAt: updated.replace("Z", "456Z"), lines: [line("one", "V1", "1")] });
    const sameTime = saleOrder({ id: "SAME-TIME", updatedAt: updated, lines: [line("same", "V1", "1")] });
    const older = saleOrder({ id: "OLDER-GROUP", location: locations.map((location) => location.id).sort()[10],
      updatedAt: new Date(Date.parse(updated) - 86_400_000).toISOString(), lines: [line("older", "V1", "1")] });
    const requestId = crypto.randomUUID();
    let firstWindow: { start_at?: string; end_at?: string } | undefined;
    const failing = squareFetch(f.merchantId, (body) => {
      firstWindow ??= squareSearchSchema.parse(body).query.filter.date_time_filter.updated_at;
      return body.cursor ? response({ errors: [{ category: "API_ERROR" }] }, 503) : response({ orders: [pageOne], cursor: "resume-here" });
    }, locations);
    await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, failing))).rejects.toThrow("Square is unavailable");
    expect(sql(`select count(*) from public.pos_sales where brewery_id='${f.brewery.id}'`)).toEqual(["1"]);
    expect(sql(`select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
    expect(sql(`select cursor from private.square_sales_syncs where brewery_id='${f.brewery.id}' and request_id='${requestId}'`)).toEqual(["resume-here"]);

    const otherBrewery = await makeBrewery();
    expect((await admin.from("brewery_users").insert({
      brewery_id: otherBrewery.id, user_id: f.ctx.userId, roles: ["admin"],
    })).error).toBeNull();
    const changedRequest = squareFetch(f.merchantId, () => { throw new Error("changed retry contacted Square"); });
    await expect(syncSquareSales({ ...f.ctx, breweryId: otherBrewery.id }, requestId, new SquareClient(config, changedRequest)))
      .rejects.toMatchObject({ status: 409 });
    expect(changedRequest).not.toHaveBeenCalled();

    const resumedBodies: Record<string, unknown>[] = [];
    const resumed = squareFetch(f.merchantId, (body) => {
      resumedBodies.push(body);
      if (resumedBodies.length === 1) return response({ orders: [pageOne, sameTime], cursor: "resumed-next" });
      return response({ orders: resumedBodies.length === 3 ? [older] : [] });
    }, locations);
    const result = await syncSquareSales(f.ctx, requestId, new SquareClient(config, resumed));
    expect(result).toMatchObject({ complete: true, acceptedFacts: 3, pages: 4, locations: 11 });
    expect(resumedBodies).toHaveLength(3);
    expect(resumedBodies[0]).not.toHaveProperty("cursor");
    expect(resumedBodies[1]).toMatchObject({ cursor: "resumed-next" });
    expect((resumedBodies[0].location_ids as string[])).toHaveLength(10);
    expect((resumedBodies[2].location_ids as string[])).toHaveLength(1);
    const resumedWindow = squareSearchSchema.parse(resumedBodies[0]).query.filter.date_time_filter.updated_at;
    expect(Date.parse(resumedWindow.start_at)).toBe(Date.parse(updated));
    expect(resumedWindow.end_at).toBe(firstWindow!.end_at);
    expect(squareSearchSchema.parse(resumedBodies[1]).query.filter.date_time_filter.updated_at).toEqual(resumedWindow);
    expect(squareSearchSchema.parse(resumedBodies[2]).query.filter.date_time_filter.updated_at).toEqual(firstWindow);
    expect(sql(`select external_order_id||':'||count(*) from public.pos_sales
      where brewery_id='${f.brewery.id}' group by external_order_id order by external_order_id`))
      .toEqual(["OLDER-GROUP:1", "PAGE1:1", "SAME-TIME:1"]);
    expect(Date.parse(result.startsAt)).toBe(Date.parse(firstWindow!.start_at!));
    expect(Date.parse(result.endsAt)).toBe(Date.parse(firstWindow!.end_at!));
    expect(sql(`select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}'
      and starts_at='${firstWindow!.start_at}'::timestamptz and ends_at='${firstWindow!.end_at}'::timestamptz`)).toEqual(["11"]);
    expect(sql(`select (sales_synced_through='${firstWindow!.end_at}'::timestamptz)::text
      from public.pos_connections where id='${f.connectionId}'`)).toEqual(["true"]);
    const replay = squareFetch(f.merchantId, () => { throw new Error("completed retry contacted Square"); }, locations);
    await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, replay))).resolves.toEqual(result);
    expect(replay).not.toHaveBeenCalled();
    expect(sql(`select external_location_id||':'||complete::text from public.pos_sales_coverage
      where brewery_id='${f.brewery.id}' and external_location_id in ('L1','L2') order by external_location_id`))
      .toEqual(["L1:true", "L2:true"]);
    expect(sql(`select coalesce(location_id::text,'unmapped') from public.pos_sales_coverage where brewery_id='${f.brewery.id}' and external_location_id='L2'`))
      .toEqual(["unmapped"]);
    expect((await f.ctx.db.rpc("set_pos_location_mapping", { p_brewery: f.brewery.id, p_external_location: "L2",
      p_location: f.locations[1].id, p_request_id: crypto.randomUUID() })).error).toBeNull();
    expect(sql(`select location_id::text from public.pos_sales_coverage where brewery_id='${f.brewery.id}' and external_location_id='L2'`))
      .toEqual([f.locations[1].id]);
    expect(sql(`select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
  });

  it("lets the previous deployment restart every location group safely on the migrated database", async () => {
    const f = await fixture();
    const requestId = crypto.randomUUID();
    const locations = Array.from({ length: 11 }, (_, index) => ({ id: `L${String(index + 1).padStart(2, "0")}`,
      name: `Location ${index + 1}`, status: "ACTIVE", merchant_id: f.merchantId }));
    const updated = new Date(Date.now() - 60_000).toISOString();
    const saved = saleOrder({ id: "SAVED-BEFORE-ROLLOUT", location: "L01", updatedAt: updated,
      lines: [line("saved", "V1", "1")] });
    let originalWindow: { start_at: string; end_at: string } | undefined;
    const failing = squareFetch(f.merchantId, (body) => {
      originalWindow ??= squareSearchSchema.parse(body).query.filter.date_time_filter.updated_at;
      return body.cursor ? response({}, 503) : response({ orders: [saved], cursor: "before-rollout" });
    }, locations);
    await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, failing))).rejects.toThrow("Square is unavailable");

    const begun = await f.ctx.db.rpc("begin_square_sales_sync", { p_brewery: f.brewery.id, p_request_id: requestId });
    expect(begun.error).toBeNull();
    let legacy = begun.data as unknown as SquareSalesSyncStart;
    // The previous deployment ignores resumeFrom and every page result's window fields.
    const legacyWindow = { startsAt: legacy.startsAt, endsAt: legacy.endsAt };
    expect(Date.parse(legacyWindow.startsAt)).toBe(Date.parse(originalWindow!.start_at));
    const olderUpdated = new Date(Date.parse(updated) - 7 * 86_400_000).toISOString();
    const older = saleOrder({ id: "OLDER-ROLLOUT-GROUP", location: "L11", updatedAt: olderUpdated,
      lines: [line("older", "V1", "1")] });
    const bodies: Record<string, unknown>[] = [];
    const provider = squareFetch(f.merchantId, (body) => {
      bodies.push(body);
      const window = squareSearchSchema.parse(body).query.filter.date_time_filter.updated_at;
      const visible = (body.location_ids as string[]).includes("L11")
        && Date.parse(window.start_at) <= Date.parse(olderUpdated);
      return response({ orders: visible ? [older] : [] });
    }, locations);
    const client = new SquareClient(config, provider);
    for (let group = 0; group < 2; group++) {
      const locationIds = legacy.locationIds.slice(legacy.locationOffset, legacy.locationOffset + 10);
      const page = await client.searchOrdersPage("access", locationIds, legacyWindow, legacy.cursor);
      expect(page.orders).toEqual(group === 0 ? [] : [older]);
      const snapshot = { externalOrderId: "OLDER-ROLLOUT-GROUP", externalLocationId: "L11",
        sourceVersion: 1, soldAt: olderUpdated, orderUpdatedAt: olderUpdated };
      const recorded = await admin.rpc("record_square_sales_page", {
        p_brewery: f.brewery.id, p_connection: legacy.connectionId, p_actor: legacy.actorId,
        p_request_id: requestId, p_expected_version: legacy.credentialVersion, p_location_ids: locationIds,
        p_cursor: legacy.cursor, p_next_cursor: page.nextCursor,
        p_orders: group === 0 ? [] : [snapshot],
        p_facts: group === 0 ? [] : [{ ...snapshot, externalLineId: "older", externalVariationId: "V1",
          factKind: "sale", factStatus: "accepted", qty: "1", sourceQuantity: "1", sourceHash: "legacy-older" }],
      });
      expect(recorded.error).toBeNull();
      if (group === 0) {
        const next = recorded.data as { locationIds: string[]; locationOffset: number; cursor: string | null; pages: number };
        legacy = { ...legacy, locationIds: next.locationIds, locationOffset: next.locationOffset,
          cursor: next.cursor, pages: next.pages };
        expect(sql(`select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
      } else {
        expect(recorded.data).toMatchObject({ complete: true, acceptedFacts: 2, pages: 3, locations: 11 });
      }
    }
    for (const body of bodies) {
      expect(squareSearchSchema.parse(body).query.filter.date_time_filter.updated_at).toEqual(originalWindow);
      expect(body).not.toHaveProperty("cursor");
    }
    expect(sql(`select external_order_id from public.pos_sales where brewery_id='${f.brewery.id}' order by external_order_id`))
      .toEqual(["OLDER-ROLLOUT-GROUP", "SAVED-BEFORE-ROLLOUT"]);
    expect(sql(`select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}'
      and starts_at='${originalWindow!.start_at}'::timestamptz and ends_at='${originalWindow!.end_at}'::timestamptz`)).toEqual(["11"]);
    expect(sql(`select (sales_synced_through='${originalWindow!.end_at}'::timestamptz)::text
      from public.pos_connections where id='${f.connectionId}'`)).toEqual(["true"]);
  });

  it("resumes only the unfinished location group from its newest order after an empty continuation", async () => {
    const f = await fixture();
    const requestId = crypto.randomUUID();
    const syncedThrough = new Date(Date.now() - 86_400_000).toISOString();
    sql(`update public.pos_connections set sales_synced_through='${syncedThrough}' where id='${f.connectionId}'`);
    const locations = Array.from({ length: 11 }, (_, index) => ({ id: `L${String(index + 1).padStart(2, "0")}`,
      name: `Location ${index + 1}`, status: "ACTIVE", merchant_id: f.merchantId }));
    const updated = new Date(Date.now() - 120_000).toISOString();
    const newest = saleOrder({ id: "GROUP-NEWEST", location: "L11", updatedAt: updated, lines: [line("newest", "V1", "1")] });
    const older = saleOrder({ id: "GROUP-OLDER", location: "L11",
      updatedAt: new Date(Date.parse(updated) - 60_000).toISOString(), lines: [line("older", "V1", "1")] });
    let calls = 0;
    let originalWindow: { start_at: string; end_at: string } | undefined;
    const failing = squareFetch(f.merchantId, (body) => {
      originalWindow ??= squareSearchSchema.parse(body).query.filter.date_time_filter.updated_at;
      calls++;
      if (calls === 1) return response({ orders: [] });
      if (calls === 2) return response({ orders: [newest, older], cursor: "group-page-2" });
      if (calls === 3) return response({ orders: [], cursor: "group-page-3" });
      return response({ errors: [{ category: "API_ERROR" }] }, 503);
    }, locations);
    await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, failing))).rejects.toThrow("Square is unavailable");
    expect(sql(`select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);

    const later = saleOrder({ id: "GROUP-LATER", location: "L11",
      updatedAt: new Date(Date.parse(updated) + 60_000).toISOString(), lines: [line("later", "V1", "1")] });
    const bodies: Record<string, unknown>[] = [];
    const resumed = squareFetch(f.merchantId, (body) => {
      bodies.push(body);
      return body.cursor ? response({ orders: [] }) : response({ orders: [newest, later], cursor: "group-page-2" });
    }, locations);
    const result = await syncSquareSales(f.ctx, requestId, new SquareClient(config, resumed));
    expect(result).toMatchObject({ complete: true, acceptedFacts: 3, pages: 5, locations: 11 });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).not.toHaveProperty("cursor");
    expect(bodies[1]).toMatchObject({ cursor: "group-page-2" });
    for (const body of bodies) {
      expect(body.location_ids).toEqual(["L11"]);
      const window = squareSearchSchema.parse(body).query.filter.date_time_filter.updated_at;
      expect(Date.parse(window.start_at)).toBe(Date.parse(updated));
      expect(window.end_at).toBe(originalWindow!.end_at);
    }
    expect(resumed).toHaveBeenCalledTimes(2);
    expect(sql(`select external_order_id||':'||count(*) from public.pos_sales
      where brewery_id='${f.brewery.id}' group by external_order_id order by external_order_id`))
      .toEqual(["GROUP-LATER:1", "GROUP-NEWEST:1", "GROUP-OLDER:1"]);
    expect(Date.parse(result.startsAt)).toBe(Date.parse(syncedThrough) - 72 * 3_600_000);
    expect(sql(`select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}'
      and starts_at='${syncedThrough}'::timestamptz and ends_at='${originalWindow!.end_at}'::timestamptz`)).toEqual(["11"]);
    expect(sql(`select (sales_synced_through='${originalWindow!.end_at}'::timestamptz)::text
      from public.pos_connections where id='${f.connectionId}'`)).toEqual(["true"]);
  });

  it("retries an empty first page from the original start without reusing its cursor history", async () => {
    const f = await fixture();
    const requestId = crypto.randomUUID();
    let originalWindow: unknown;
    const failing = squareFetch(f.merchantId, (body) => {
      originalWindow ??= squareSearchSchema.parse(body).query.filter.date_time_filter.updated_at;
      return body.cursor ? response({}, 503) : response({ orders: [], cursor: "empty-page" });
    });
    await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, failing))).rejects.toThrow("Square is unavailable");
    const bodies: Record<string, unknown>[] = [];
    const resumed = squareFetch(f.merchantId, (body) => {
      bodies.push(body);
      return body.cursor ? response({ orders: [] }) : response({ orders: [], cursor: "empty-page" });
    });
    await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, resumed)))
      .resolves.toMatchObject({ complete: true, acceptedFacts: 0, pages: 3 });
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).not.toHaveProperty("cursor");
    for (const body of bodies) {
      expect(squareSearchSchema.parse(body).query.filter.date_time_filter.updated_at).toEqual(originalWindow);
    }
  });

  it("picks up an order changed beyond the interrupted window in the next sync", async () => {
    const f = await fixture();
    const requestId = crypto.randomUUID();
    const updated = new Date(Date.now() - 120_000).toISOString();
    const saved = saleOrder({ id: "CHANGED-LATER", updatedAt: updated, lines: [line("beer", "V1", "1")] });
    const failing = squareFetch(f.merchantId, (body) =>
      body.cursor ? response({}, 503) : response({ orders: [saved], cursor: "before-change" }));
    await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, failing))).rejects.toThrow("Square is unavailable");
    const changedAt = new Date().toISOString();
    const changed = saleOrder({ id: "CHANGED-LATER", version: 2, createdAt: updated,
      updatedAt: changedAt, lines: [line("beer", "V1", "2")] });
    const resumed = await syncSquareSales(f.ctx, requestId, new SquareClient(config,
      squareFetch(f.merchantId, () => response({ orders: [] }))));
    expect(resumed).toMatchObject({ complete: true, acceptedFacts: 1, pages: 2 });
    expect(Date.parse(changedAt)).toBeGreaterThan(Date.parse(resumed.endsAt));
    expect(currentExpected(f.brewery.id)).toBeCloseTo(16 / 3968, 10);

    const next = await syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config,
      squareFetch(f.merchantId, (body) => {
        const window = squareSearchSchema.parse(body).query.filter.date_time_filter.updated_at;
        expect(Date.parse(window.start_at)).toBeLessThanOrEqual(Date.parse(changedAt));
        expect(Date.parse(window.end_at)).toBeGreaterThan(Date.parse(changedAt));
        return response({ orders: [changed] });
      })));
    expect(next).toMatchObject({ complete: true, acceptedFacts: 1 });
    expect(currentExpected(f.brewery.id)).toBeCloseTo(32 / 3968, 10);
    expect(sql(`select source_version::text||':'||qty::integer from public.pos_sales
      where brewery_id='${f.brewery.id}' order by source_version`)).toEqual(["1:1", "2:2"]);
  });

  it("refuses an in-flight old page when an exact retry clears its cursor", async () => {
    const f = await fixture();
    const requestId = crypto.randomUUID();
    const updated = new Date(Date.now() - 120_000).toISOString();
    const saved = saleOrder({ id: "SAVED", updatedAt: updated, lines: [line("saved", "V1", "1")] });
    const stale = saleOrder({ id: "STALE-PAGE", updatedAt: updated, lines: [line("stale", "V1", "1")] });
    const original = squareFetch(f.merchantId, async (body) => {
      if (!body.cursor) return response({ orders: [saved], cursor: "old-page" });
      const retry = await beginSquareSalesSync(f.ctx, requestId);
      expect(retry).toMatchObject({ requestId, actorId: f.ctx.userId, cursor: null, pages: 1 });
      return response({ orders: [stale] });
    });
    await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, original))).rejects.toMatchObject({ status: 409 });
    expect(sql(`select external_order_id from public.pos_sales where brewery_id='${f.brewery.id}'`)).toEqual(["SAVED"]);
    expect(sql(`select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
    const resumed = squareFetch(f.merchantId, (body) => {
      expect(body).not.toHaveProperty("cursor");
      expect(Date.parse(squareSearchSchema.parse(body).query.filter.date_time_filter.updated_at.start_at)).toBe(Date.parse(updated));
      return response({ orders: [saved] });
    });
    await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, resumed)))
      .resolves.toMatchObject({ complete: true, acceptedFacts: 1, pages: 2 });
    expect(sql(`select external_order_id from public.pos_sales where brewery_id='${f.brewery.id}'`)).toEqual(["SAVED"]);
  });

  it("refuses an order outside the fixed provider window without facts, checkpoint, or coverage", async () => {
    const f = await fixture();
    const requestId = crypto.randomUUID();
    const fetcher = squareFetch(f.merchantId, (body) => {
      const end = squareSearchSchema.parse(body).query.filter.date_time_filter.updated_at.end_at as string;
      return response({ orders: [saleOrder({ id: "OUTSIDE", updatedAt: new Date(Date.parse(end) + 1).toISOString(),
        lines: [line("outside", "V1", "1")] })] });
    });
    await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, fetcher)))
      .rejects.toMatchObject({ status: 502, code: "square_order_invalid" });
    expect(sql(`select count(*) from public.pos_sales where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
    expect(sql(`select pages from private.square_sales_syncs where brewery_id='${f.brewery.id}' and request_id='${requestId}'`)).toEqual(["0"]);
    expect(sql(`select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
  });

  it.each<{ name: string; patch: Order; field: string }>([
    { name: "missing order id", patch: { id: null }, field: "id" },
    { name: "missing location", patch: { location_id: null }, field: "location_id" },
    { name: "unrequested location", patch: { location_id: "OTHER" }, field: "location_id" },
    { name: "invalid version", patch: { version: -1 }, field: "version" },
    { name: "invalid sale time", patch: { created_at: "invalid" }, field: "created_at" },
    { name: "invalid update time", patch: { updated_at: "invalid" }, field: "updated_at" },
    { name: "missing version and update time", patch: { version: undefined, updated_at: undefined }, field: "updated_at" },
    { name: "sale after update", patch: { created_at: "2099-01-01T00:00:00Z" }, field: "created_at" },
    { name: "incomplete order", patch: { state: "OPEN" }, field: "state" },
    { name: "duplicate sale uid", patch: { line_items: [line("same", "V1", "1"), line("same", "V1", "2")] }, field: "line_items.uid" },
    { name: "missing sale uid", patch: { line_items: [{ quantity: "1" }] }, field: "line_items.uid" },
    { name: "non-array sales", patch: { line_items: {} }, field: "line_items" },
    { name: "non-array returns", patch: { returns: {} }, field: "returns" },
    { name: "non-array return lines", patch: { returns: [{ return_line_items: {} }] }, field: "returns.return_line_items" },
    { name: "duplicate return uid", patch: { returns: [{ source_order_id: "SOURCE",
      return_line_items: [returned("same", "source", "1"), returned("same", "source", "1")] }] }, field: "returns.return_line_items.uid" },
    { name: "missing return uid", patch: { returns: [{ return_line_items: [{ quantity: "1" }] }] }, field: "returns.return_line_items.uid" },
  ])("diagnoses $name without importing the page and resumes after correction", async ({ patch, field }) => {
    const f = await fixture();
    const requestId = crypto.randomUUID();
    const updatedAt = new Date(Date.now() - 60_000).toISOString();
    const valid = saleOrder({ id: "VALID", updatedAt, lines: [line("valid", "V1", "1")] });
    const orderId = `BAD\n${"X".repeat(200)}`;
    const malformed = { ...saleOrder({ id: orderId, updatedAt }), ...patch, note: "provider-private-marker" };
    const diagnostic = vi.spyOn(console, "error").mockImplementation(() => {});
    const bodies: Record<string, unknown>[] = [];
    const fetcher = squareFetch(f.merchantId, (body) => {
      bodies.push(body);
      return response({ orders: [valid, malformed] });
    });
    try {
      await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, fetcher)))
        .rejects.toMatchObject({
          status: 502, code: "square_order_invalid", message: expect.not.stringMatching(/BAD|provider-private-marker/),
        });
      expect(diagnostic).toHaveBeenCalledWith("square sales order invalid:", {
        orderId: patch.id === null ? null : `BAD_${"X".repeat(188)}`,
        field,
      });
      expect(JSON.stringify(diagnostic.mock.calls)).not.toContain("provider-private-marker");
    } finally {
      diagnostic.mockRestore();
    }
    expect(sql(`select count(*) from public.pos_sales where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
    expect(sql(`select pages::text||':'||coalesce(cursor,'none') from private.square_sales_syncs
      where brewery_id='${f.brewery.id}' and request_id='${requestId}'`)).toEqual(["0:none"]);
    expect(sql(`select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
    const corrected = squareFetch(f.merchantId, (body) => {
      bodies.push(body);
      return response({ orders: [valid] });
    });
    await expect(syncSquareSales(f.ctx, requestId, new SquareClient(config, corrected)))
      .resolves.toMatchObject({ complete: true, acceptedFacts: 1, pages: 1 });
    expect(bodies[1]).toEqual(bodies[0]);
    expect(sql(`select external_order_id from public.pos_sales where brewery_id='${f.brewery.id}'`)).toEqual(["VALID"]);
    expect(sql(`select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);
  });

  it("treats an omitted orders field as an observed empty page and still rejects malformed orders", async () => {
    const f = await fixture();
    const empty = await syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config,
      squareFetch(f.merchantId, () => response({}))));
    expect(empty).toMatchObject({ complete: true, acceptedFacts: 0, unsupportedFacts: 0, pages: 1, locations: 2 });
    const before = sql(`select (select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}')||':'||
      (select sales_synced_through::text from public.pos_connections where id='${f.connectionId}')`)[0];
    expect(before.startsWith("2:")).toBe(true);

    const malformedRequest = crypto.randomUUID();
    await expect(syncSquareSales(f.ctx, malformedRequest, new SquareClient(config,
      squareFetch(f.merchantId, () => response({ orders: null }))))).rejects.toThrow("Square is unavailable");
    expect(sql(`select (select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}')||':'||
      (select sales_synced_through::text from public.pos_connections where id='${f.connectionId}')`)).toEqual([before]);
    expect(sql(`select pages::text from private.square_sales_syncs where request_id='${malformedRequest}'`)).toEqual(["0"]);
  });

  it("enforces current Admin, tenant, and connection generation while feeding P12 current draft and completed variance only", async () => {
    const f = await fixture();
    const observed = new Date(Date.now() - 2 * 86_400_000);
    const second = new Date(Date.now() - 86_400_000);
    const firstCount = await ins("taproom_counts", {
      brewery_id: f.brewery.id, location_id: f.locations[0].id, counted_on: observed.toISOString().slice(0, 10),
      observed_at: observed.toISOString(), created_at: observed.toISOString(), counted_by: f.ctx.userId,
    });
    const secondCount = await ins("taproom_counts", {
      brewery_id: f.brewery.id, location_id: f.locations[0].id, counted_on: second.toISOString().slice(0, 10),
      observed_at: second.toISOString(), created_at: second.toISOString(), counted_by: f.ctx.userId, prior_count_id: firstCount.id,
    });
    const physicalBefore = sql(`select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from public.taproom_counts t where brewery_id='${f.brewery.id}'`)[0];
    const order = saleOrder({ id: "P12", updatedAt: new Date(Date.now() - 1_000).toISOString(), createdAt: new Date(observed.getTime() + 3_600_000).toISOString(),
      lines: [line("p12", "V1", "1")] });
    await syncSquareSales(f.ctx, crypto.randomUUID(), new SquareClient(config, squareFetch(f.merchantId, () => response({ orders: [order] }))));
    const draft = await f.ctx.db.rpc("get_taproom_draft_projection", { p_brewery: f.brewery.id, p_location: f.locations[0].id });
    const variance = await f.ctx.db.rpc("get_taproom_variance", { p_brewery: f.brewery.id, p_location: f.locations[0].id, p_weeks: 4 });
    expect(draft.error ?? variance.error).toBeNull();
    expect((variance.data as { periods: unknown[] }).periods.at(-1)).toMatchObject({ count_id: secondCount.id, expected_bbl: 16 / 3968 });
    expect(draft.data).toMatchObject({ expected_bbl: null, coverage_complete: false, reason: "incomplete_pos_coverage" });
    expect(sql(`select md5(coalesce(jsonb_agg(to_jsonb(t) order by id)::text,'')) from public.taproom_counts t where brewery_id='${f.brewery.id}'`)[0]).toBe(physicalBefore);
    expect(sql(`select count(*) from public.inventory_movements where brewery_id='${f.brewery.id}'`)).toEqual(["0"]);

    const warehouse = await makeStaffCtx(f.brewery.id, "warehouse");
    await expect(syncSquareSales(warehouse, crypto.randomUUID(), new SquareClient(config, squareFetch(f.merchantId, () => response({ orders: [] })))))
      .rejects.toMatchObject({ status: 403 });
    const foreign = await makeBrewery();
    const foreignCtx = await makeStaffCtx(foreign.id, "admin");
    await expect(syncSquareSales(foreignCtx, crypto.randomUUID(), new SquareClient(config, squareFetch(f.merchantId, () => response({ orders: [] })))))
      .rejects.toMatchObject({ status: 404 });

    const staleRequest = crypto.randomUUID();
    const coverageBefore = sql(`select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}'`)[0];
    const staleFetch = squareFetch(f.merchantId, async () => {
      sql(`update public.pos_connections set credential_version=2 where id='${f.connectionId}'`);
      return response({ orders: [] });
    });
    await expect(syncSquareSales(f.ctx, staleRequest, new SquareClient(config, staleFetch))).rejects.toMatchObject({ status: 409 });
    expect(sql(`select count(*) from public.pos_sales_coverage where brewery_id='${f.brewery.id}'`)[0]).toBe(coverageBefore);
  });
});
