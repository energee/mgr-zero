import { assert } from "vitest";
import { describe, it, expect, beforeAll } from "vitest";
import { makeBrewery, makeStaffCtx, admin, channelId, seedCatalog, seedLocation, seedPriceGroup, ins } from "./helpers";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";

describe("import_csv rows", () => {
  let ctx: Ctx, sales: Ctx, channel: string, sku: string, format: string, location: string, bin: string;
  beforeAll(async () => {
    const b = await makeBrewery(); ctx = await makeStaffCtx(b.id); sales = await makeStaffCtx(b.id, "sales");
    channel = await channelId(b.id, "Wholesale");
    ({ skuId: sku, formatId: format } = await seedCatalog(b.id));
    ({ id: location, binId: bin } = await seedLocation(b.id));
  });
  const execute = (kind: string, rows: Record<string,string>[], requestId = crypto.randomUUID()) =>
    runCommand("import_csv", { kind, rows }, ctx, { requestId, correlationId: crypto.randomUUID() }) as Promise<{ committed: number; blocked: number; outcomes: { row: number; status: string; result?: { id: string }; error?: string }[] }>;
  it("commits valid siblings and returns original IDs on parent replay", async () => {
    const rows = [{ name: "Imported", type: "retailer", state: "PA", saleChannelId: channel }, { name: "Blocked", type: "retailer", state: "PA", saleChannelId: "" }];
    const id = crypto.randomUUID(); const first = await execute("customers", rows, id);
    expect(first.committed).toBe(1); expect(first.blocked).toBe(1);
    expect(await execute("customers", rows, id)).toEqual(first);
    expect((await admin.from("customers").select("id").eq("brewery_id", ctx.breweryId).eq("name", "Imported")).data).toHaveLength(1);
    await expect(execute("customers", [...rows, rows[0]], id)).rejects.toThrow(/different payload/);
    await expect(execute("ship_tos", rows, id)).rejects.toThrow(/different payload/);
  });
  it("imports an exact channel name and preserves raw batch replay identity (#819)", async () => {
    const rows = [{ name: "Named-channel customer", type: "retailer", state: "PA", saleChannelId: "  wHoLeSaLe  " }];
    const requestId = crypto.randomUUID();
    const first = await execute("customers", rows, requestId);
    expect(first.committed).toBe(1);
    expect(first.blocked).toBe(0);
    const saved = await admin.from("customers").select("sale_channel_id").eq("id", first.outcomes[0].result!.id).single();
    expect(saved.error).toBeNull();
    expect(saved.data?.sale_channel_id).toBe(channel);
    expect(await execute("customers", rows, requestId)).toEqual(first);
    await expect(execute("customers", [{ ...rows[0], saleChannelId: channel }], requestId)).rejects.toThrow(/different payload/);
  });
  it("trims preview whitespace from reference names and UUIDs without changing replay identity (#819)", async () => {
    const rows = [
      { name: "Tabbed-reference customer", type: "retailer", state: "PA", saleChannelId: "\tWholesale\t" },
      { name: "Unicode-space-reference customer", type: "retailer", state: "PA", saleChannelId: `\u00a0${channel}\u202f` },
    ];
    const requestId = crypto.randomUUID();
    const first = await execute("customers", rows, requestId);
    expect(first.committed).toBe(2);
    expect(first.blocked).toBe(0);
    expect(await execute("customers", rows, requestId)).toEqual(first);
    const saved = await admin.from("customers").select("sale_channel_id").in("id", first.outcomes.map(outcome => outcome.result!.id));
    expect(saved.error).toBeNull();
    expect(saved.data).toEqual([{ sale_channel_id: channel }, { sale_channel_id: channel }]);
    await expect(execute("customers", rows.map(row => ({ ...row, saleChannelId: row.saleChannelId.trim() })), requestId)).rejects.toThrow(/different payload/);
  });
  it("applies mixed name and UUID price rows in file order (#819)", async () => {
    const group = await seedPriceGroup(ctx.breweryId, "Mixed references");
    const formatRow = await admin.from("formats").select("name").eq("id", format).single();
    expect(formatRow.error).toBeNull();
    const rows = [
      { saleChannelId: "Wholesale", priceGroupId: "Mixed references", formatId: formatRow.data!.name, unitPriceCents: "100" },
      { saleChannelId: channel, priceGroupId: group, formatId: format, unitPriceCents: "250" },
    ];
    const { result, peak } = await concurrentImport("channel_prices", rows, row => row === 0);
    expect(result.committed).toBe(2);
    expect(peak).toBe(1);
    const cell = await admin.from("channel_prices").select("unit_price_cents").eq("sale_channel_id", channel).eq("price_group_id", group).eq("format_id", format).single();
    expect(cell.error).toBeNull();
    expect(cell.data?.unit_price_cents).toBe(250);
  });
  it("treats any hex UUID as a UUID when ordering mixed price rows (#819)", async () => {
    // Version nibble 0 fails z.uuid(), but private.import_ref reads it as an id.
    const id = `00000000-0000-0000-0000-${crypto.randomUUID().slice(-12)}`;
    const name = `Legacy id ${id.slice(-8)}`;
    const inserted = await admin.from("price_groups").insert({ id, brewery_id: ctx.breweryId, name, position: 200 }).select("id").single();
    expect(inserted.error).toBeNull();
    const rows = [
      { saleChannelId: channel, priceGroupId: name, formatId: format, unitPriceCents: "100" },
      { saleChannelId: channel, priceGroupId: id, formatId: format, unitPriceCents: "275" },
    ];
    const { result, peak } = await concurrentImport("channel_prices", rows, row => row === 0);
    expect(result.committed).toBe(2);
    expect(peak).toBe(1);
    const cell = await admin.from("channel_prices").select("unit_price_cents").eq("sale_channel_id", channel).eq("price_group_id", id).eq("format_id", format).single();
    expect(cell.error).toBeNull();
    expect(cell.data?.unit_price_cents).toBe(275);
  });
  it("keeps all-name price files concurrent across distinct cells (#819)", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    // Positions 100+ stay clear of the groups other tests pin at low positions.
    const groups: string[] = [];
    for (const i of [0, 1, 2]) groups.push(await seedPriceGroup(ctx.breweryId, `Named ${tag} ${i}`, 100 + i));
    const formatRow = await admin.from("formats").select("name").eq("id", format).single();
    expect(formatRow.error).toBeNull();
    const rows = groups.map((_, i) => ({ saleChannelId: "Wholesale", priceGroupId: `named ${tag} ${i}`, formatId: formatRow.data!.name, unitPriceCents: String(100 + i) }));
    const { result, peak } = await concurrentImport("channel_prices", rows, row => row === 0);
    expect(result.committed).toBe(3);
    expect(peak, "distinct named cells ran concurrently").toBeGreaterThan(1);
  });
  it("opening balance replay never appends again", async () => {
    const row = { skuId: sku, locationId: location, binId: bin, qty: "12.5" }; const id = crypto.randomUUID();
    const first = await execute("opening_balances", [row], id); expect(first.committed).toBe(1);
    expect(await execute("opening_balances", [row], id)).toEqual(first);
    expect((await admin.from("inventory_movements").select("id").eq("sku_id", sku)).data).toHaveLength(1);
  });
  it("replays pre-validation commits but checks unfinished rows under current ZIP and UPC rules", async () => {
    const buyer = await execute("customers", [{ name: "Legacy imports", type: "retailer", state: "PA", saleChannelId: channel }]);
    const customerId = buyer.outcomes[0].result!.id;
    const otherAdmin = await makeStaffCtx(ctx.breweryId);
    const batches: { kind: string; rows: Record<string, string>[]; error: RegExp }[] = [
      { kind: "ship_tos", error: /^ZIP \/ postal code:/, rows: [
        { customerId, label: "Saved", state: "PA", zip: "1910" },
        { customerId, label: "Unfinished", state: "PA", zip: "1911" },
        { customerId, label: "Ready", state: "PA", zip: "19103" },
      ] },
      { kind: "products_skus", error: /^UPC:/, rows: [
        { product: "Saved", formatId: format, upc: "12345" },
        { product: "Unfinished", formatId: format, upc: "12346" },
        { product: "Ready", formatId: format, upc: "12345678" },
      ] },
    ];
    for (const { kind, rows, error } of batches) {
      // The old handler submitted raw rows to Postgres before checking their format.
      const requestId = crypto.randomUUID();
      const args = { p_brewery: ctx.breweryId, p_request_id: requestId };
      await ctx.db.rpc("begin_csv_import", { ...args, p_kind: kind, p_rows: rows }).throwOnError();
      const { data: saved } = await ctx.db.rpc("import_csv_row", { ...args, p_row_n: 0 }).throwOnError();
      expect(saved).toMatchObject({ status: "committed", result: { id: expect.any(String) } });
      await expect(execute(kind, rows.slice(0, 1), requestId)).rejects.toThrow(/different payload/);
      const retry = await execute(kind, rows, requestId);
      expect(retry).toEqual({ committed: 2, blocked: 1, outcomes: [
        { ...saved, row: 1 },
        { row: 2, status: "blocked", error: expect.stringMatching(error) },
        { row: 3, status: "committed", result: expect.any(Object) },
      ] });
      expect(await execute(kind, rows, requestId)).toEqual(retry);
      const fresh = { outcomes: [{ row: 1, status: "blocked", error: expect.stringMatching(error) }] };
      expect(await execute(kind, [rows[0]])).toMatchObject(fresh);
      const otherInput = { kind, rows: [rows[0]] };
      const otherExecution = { requestId, correlationId: crypto.randomUUID() };
      await expect(runCommand("import_csv", otherInput, otherAdmin, otherExecution)).resolves.toMatchObject(fresh);
      await expect(runCommand("import_csv", otherInput, otherAdmin, otherExecution)).resolves.toMatchObject(fresh);
    }
  });
  it("blocks damaged spreadsheet values before creating a brand or ship-to, without blocking valid siblings", async () => {
    const rows = [
      { product: "Damaged barcode", formatId: format, upc: "8.50012E+11" },
      { product: "Readable barcode", formatId: format, upc: "012345678901" },
    ];
    const id = crypto.randomUUID();
    const first = await execute("products_skus", rows, id);
    expect(first).toMatchObject({ committed: 1, blocked: 1, outcomes: [
      { row: 1, status: "blocked", error: expect.stringMatching(/^UPC: .*digits/) }, { row: 2, status: "committed" },
    ] });
    expect(await execute("products_skus", rows, id)).toEqual(first);
    const brands = await admin.from("brands").select("name").eq("brewery_id", ctx.breweryId).in("name", rows.map(row => row.product)).throwOnError();
    expect(brands.data).toEqual([{ name: "Readable barcode" }]);
    const buyer = await execute("customers", [{ name: "Excel imports", type: "retailer", state: "MA", saleChannelId: channel }]);
    const customerId = buyer.outcomes[0].result!.id;
    const addresses = await execute("ship_tos", [{ customerId, label: "Side door", state: "MA", zip: "1501" }]);
    expect(addresses.outcomes).toMatchObject([{ status: "blocked", error: expect.stringMatching(/^ZIP \/ postal code:/) }]);
    const stored = await admin.from("ship_tos").select("id").eq("customer_id", customerId).eq("label", "Side door").throwOnError();
    expect(stored.data).toEqual([]);
  });
  it("dependent SKU failure rolls back new brand/style", async () => {
    const result = await execute("products_skus", [{ product: "Rollback brand", style: "Rollback style", formatId: crypto.randomUUID() }]);
    expect(result.blocked).toBe(1);
    expect((await admin.from("brands").select("id").eq("brewery_id", ctx.breweryId).eq("name", "Rollback brand")).data).toEqual([]);
    expect((await admin.from("styles").select("id").eq("brewery_id", ctx.breweryId).eq("name", "Rollback style")).data).toEqual([]);
    expect((await execute("products_skus", [{ product: "Imported brand", formatId: format }])).committed).toBe(1);
  });
  it("blocks an imported brand whose ABV is out of range, as the brand form does (#489, #2633)", async () => {
    const { outcomes } = await execute("products_skus", [{ product: "Negative ABV brand", abv: "-5", formatId: format }]);
    expect(outcomes).toEqual([{ row: 1, status: "blocked", error: "ABV must be a percent from 0 to 99.99" }]);
    expect((await admin.from("brands").select("id").eq("brewery_id", ctx.breweryId).eq("name", "Negative ABV brand")).data).toEqual([]);
  });
  it("checks ABV before rounding and replays the original mixed batch (#2633)", async () => {
    const rows = ["99.991", "5.555", "-0.001"].map((abv, i) => ({ product: `Precision ${i}`, formatId: format, abv }));
    const requestId = crypto.randomUUID();
    const result = await execute("products_skus", rows, requestId);
    const blocked = { status: "blocked", error: "ABV must be a percent from 0 to 99.99" };
    expect(result).toMatchObject({ committed: 1, blocked: 2, outcomes: [
      { row: 1, ...blocked }, { row: 2, status: "committed" }, { row: 3, ...blocked },
    ] });
    expect(await execute("products_skus", rows, requestId)).toEqual(result);
    const brands = await admin.from("brands").select("name, abv").eq("brewery_id", ctx.breweryId).in("name", rows.map(row => row.product));
    expect(brands.data).toEqual([{ name: "Precision 1", abv: 5.56 }]);
    rows[1].abv = "5.56";
    await expect(execute("products_skus", rows, requestId)).rejects.toThrow(/different payload/);
  });
  it("rejects nonadmin and direct row calls without a matching manifest", async () => {
    await expect(runCommand("import_csv", { kind: "customers", rows: [] }, sales)).rejects.toThrow(/permission/);
    expect((await ctx.db.rpc("import_csv_row", { p_brewery: ctx.breweryId, p_request_id: crypto.randomUUID(), p_row_n: 0 })).error).not.toBeNull();
    expect((await sales.db.rpc("begin_csv_import", { p_brewery: ctx.breweryId, p_request_id: crypto.randomUUID(), p_kind: "customers", p_rows: [] })).error?.code).toBe("42501");
  });
  it("binds brewery, rejects direct malformed manifests/indices, and rechecks role on replay", async () => {
    const id = crypto.randomUUID(); const rows = [{ skuId: sku, locationId: location, binId: bin, qty: "3" }];
    const first = await execute("opening_balances", rows, id); expect(first.committed).toBe(1);
    const other = await makeBrewery();
    await admin.from("brewery_users").insert({ brewery_id: other.id, user_id: ctx.userId, roles: ["admin"] });
    const begin = (args: Record<string, unknown>) => ctx.db.rpc("begin_csv_import", { p_brewery: ctx.breweryId, p_request_id: crypto.randomUUID(), p_kind: "opening_balances", p_rows: rows, ...args });
    expect((await begin({ p_brewery: other.id, p_request_id: id })).error?.code).toBe("MG409");
    for (const p_rows of [null, {}, [], Array(5001).fill({}), [{ qty: 2 }], [null]]) expect((await begin({ p_rows })).error).not.toBeNull();
    expect((await begin({ p_kind: "made_up" })).error).not.toBeNull();
    for (const p_row_n of [-1, 1, 5000, null]) expect((await ctx.db.rpc("import_csv_row", { p_brewery: ctx.breweryId, p_request_id: id, p_row_n })).error).not.toBeNull();
    expect((await ctx.db.rpc("import_csv_row", { p_brewery: other.id, p_request_id: id, p_row_n: 0 })).error).not.toBeNull();
    await admin.from("brewery_users").update({ roles: ["sales"] }).eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId);
    expect((await ctx.db.rpc("import_csv_row", { p_brewery: ctx.breweryId, p_request_id: id, p_row_n: 0 })).error?.code).toBe("42501");
    await admin.from("brewery_users").update({ roles: ["admin"] }).eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId);
  });
  it("validates direct Data API number shape, required fields and cross-tenant references per row", async () => {
    const other = await makeBrewery(); const otherLocation = await seedLocation(other.id);
    const rows = ["NaN", "Infinity", "0x10", "1e3", "-1", "0", ""].map(qty => ({ skuId: sku, locationId: location, binId: bin, qty }));
    rows.push({ skuId: sku, locationId: otherLocation.id, binId: otherLocation.binId, qty: "2" });
    const id = crypto.randomUUID();
    expect((await ctx.db.rpc("begin_csv_import", { p_brewery: ctx.breweryId, p_request_id: id, p_kind: "opening_balances", p_rows: rows })).error).toBeNull();
    for (let n = 0; n < rows.length; n++) {
      const call = await ctx.db.rpc("import_csv_row", { p_brewery: ctx.breweryId, p_request_id: id, p_row_n: n });
      expect(call.error).toBeNull(); assert(call.data !== null);
      expect(call.data.status).toBe("blocked");
    }
  });
  it("blocks a foreign existing price cell without aborting either valid sibling or replay", async () => {
    const other = await makeBrewery();
    const otherChannel = await channelId(other.id, "Wholesale");
    const otherGroup = await seedPriceGroup(other.id);
    const { formatId: otherFormat } = await seedCatalog(other.id);
    await ins("channel_prices", { brewery_id: other.id, sale_channel_id: otherChannel, price_group_id: otherGroup, format_id: otherFormat, unit_price_cents: 900 });
    const ownGroup = await seedPriceGroup(ctx.breweryId, "Mixed import", 2);
    const ownChannel = await channelId(ctx.breweryId, "Taproom");
    const rows = [
      { saleChannelId: channel, priceGroupId: ownGroup, formatId: format, unitPriceCents: "100" },
      { saleChannelId: otherChannel, priceGroupId: otherGroup, formatId: otherFormat, unitPriceCents: "999" },
      { saleChannelId: ownChannel, priceGroupId: ownGroup, formatId: format, unitPriceCents: "200" },
    ];
    const requestId = crypto.randomUUID();
    const result = await execute("channel_prices", rows, requestId);
    expect(result).toMatchObject({ committed: 2, blocked: 1, outcomes: [
      { row: 1, status: "committed" }, { row: 2, status: "blocked", error: "permission denied" }, { row: 3, status: "committed" },
    ] });
    expect(await execute("channel_prices", rows, requestId)).toEqual(result);
    expect((await admin.from("channel_prices").select("unit_price_cents").eq("sale_channel_id", otherChannel).eq("price_group_id", otherGroup).eq("format_id", otherFormat).single()).data?.unit_price_cents).toBe(900);
    expect((await admin.from("channel_prices").select("unit_price_cents").eq("price_group_id", ownGroup).order("unit_price_cents")).data).toEqual([{ unit_price_cents: 100 }, { unit_price_cents: 200 }]);
    const direct = (db: Ctx["db"]) => db.rpc("import_csv_row", { p_brewery: ctx.breweryId, p_request_id: requestId, p_row_n: 1 });
    expect((await direct(sales.db)).error?.code).toBe("42501");
    await admin.from("brewery_users").update({ roles: ["sales"] }).eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId);
    try { expect((await direct(ctx.db)).error?.code).toBe("42501"); }
    finally { await admin.from("brewery_users").update({ roles: ["admin"] }).eq("brewery_id", ctx.breweryId).eq("user_id", ctx.userId); }
  });
  // #758: rows run concurrently, but rows sharing an import key keep file order.
  // Row 0 is held back, so without grouping its adjacent duplicate would win.
  const concurrentImport = async (kind: string, rows: Record<string, string>[], hold?: (row: number) => boolean) => {
    let inFlight = 0, peak = 0;
    const rpc = ctx.db.rpc.bind(ctx.db);
    const db = Object.assign(Object.create(ctx.db), {
      rpc: (fn: string, args: { p_row_n?: number }) => {
        if (fn !== "import_csv_row") return rpc(fn as never, args as never);
        inFlight++; peak = Math.max(peak, inFlight);
        const wait = hold?.(args.p_row_n!) ? new Promise(r => setTimeout(r, 300)) : Promise.resolve();
        return wait.then(() => rpc(fn as never, args as never)).finally(() => inFlight--);
      },
    });
    const result = await runCommand("import_csv", { kind, rows }, { ...ctx, db },
      { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() }) as { committed: number; blocked: number; outcomes: { row: number; status: string }[] };
    return { result, peak };
  };
  it("runs independent rows concurrently and keeps file order within a key (#758)", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    const dup = (license: string) => ({ name: `Dup ${tag}`, type: "retailer", state: "PA", saleChannelId: channel, licenseNumber: license });
    const rows = [dup("FIRST"), dup("SECOND"),
      ...Array.from({ length: 30 }, (_, i) => ({ name: `Bulk ${tag} ${i}`, type: "retailer", state: "PA", saleChannelId: channel }))];
    const { result, peak } = await concurrentImport("customers", rows, row => row === 0);
    expect(peak, "row RPCs ran concurrently").toBeGreaterThan(1);
    expect(result.outcomes.map(o => o.row)).toEqual(rows.map((_, i) => i + 1));
    expect(result.outcomes.slice(0, 2).map(o => o.status)).toEqual(["committed", "blocked"]);
    const { data } = await admin.from("customers").select("license_no").eq("brewery_id", ctx.breweryId).eq("name", `Dup ${tag}`);
    expect(data).toEqual([{ license_no: "FIRST" }]);
  });
  it("runs a products file with a UPC in file order across products (#758)", async () => {
    const upc = `0${Date.now()}`.slice(0, 12);
    const rows = [{ product: `UPC A ${upc}`, formatId: format, upc }, { product: `UPC B ${upc}`, formatId: format, upc }];
    const { result, peak } = await concurrentImport("products_skus", rows, row => row === 0);
    expect(peak).toBe(1);
    expect(result.outcomes.map(o => o.status)).toEqual(["committed", "blocked"]);
    expect(result.outcomes[1]).toMatchObject({ error: "This package or UPC already exists" });
  });
  it("stops starting rows after a row RPC fails (#758)", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    const rows = Array.from({ length: 40 }, (_, i) => ({ name: `Stop ${tag} ${i}`, type: "retailer", state: "PA", saleChannelId: channel }));
    let calls = 0;
    const rpc = ctx.db.rpc.bind(ctx.db);
    const db = Object.assign(Object.create(ctx.db), {
      rpc: (fn: string, args: { p_row_n?: number }) => {
        if (fn !== "import_csv_row") return rpc(fn as never, args as never);
        calls++;
        return args.p_row_n === 0 ? Promise.resolve({ data: null, error: { message: "boom", code: "XX000" } }) : rpc(fn as never, args as never);
      },
    });
    await expect(runCommand("import_csv", { kind: "customers", rows }, { ...ctx, db },
      { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() })).rejects.toThrow();
    // Workers that outlive the rejection would keep calling; give them time to show it.
    await new Promise(r => setTimeout(r, 1500));
    expect(calls, "workers stop after the failure").toBeLessThan(rows.length);
  });
  it("reports a deadlocked row as uncertain, so the same batch can be retried without a second copy (#2822)", async () => {
    const tag = crypto.randomUUID().slice(0, 8);
    const rows = ["A", "B"].map(n => ({ name: `Deadlock ${tag} ${n}`, type: "retailer", state: "PA", saleChannelId: channel }));
    const rpc = ctx.db.rpc.bind(ctx.db);
    const db = Object.assign(Object.create(ctx.db), {
      rpc: async (fn: string, args: { p_row_n?: number }) => {
        if (fn !== "import_csv_row" || args.p_row_n !== 1) return rpc(fn as never, args as never);
        await expect.poll(async () => (await admin.from("customers").select("id").eq("name", rows[0].name)).data).toHaveLength(1);
        return { data: null, error: { message: "deadlock detected", code: "40P01" } };
      },
    });
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    await expect(runCommand("import_csv", { kind: "customers", rows }, { ...ctx, db }, execution)).rejects.toMatchObject({ outcomeUnknown: true });
    expect(await runCommand("import_csv", { kind: "customers", rows }, ctx, execution)).toMatchObject({ committed: 2, blocked: 0 });
    expect((await admin.from("customers").select("id").like("name", `Deadlock ${tag}%`)).data).toHaveLength(2);
  });
  it("imports ship-tos and channel price cells and reports duplicate creates explicitly", async () => {
    const customer = await execute("customers", [{ name: "Ship customer", type: "retailer", state: "PA", saleChannelId: channel }]);
    const customerId = customer.outcomes[0].result!.id;
    const ships = await execute("ship_tos", [{ customerId, label: "Main", address1: "1 Main", city: "Town", state: "PA", zip: "19000" }, { customerId, label: "Bad" }]);
    expect(ships.committed).toBe(1); expect(ships.blocked).toBe(1);
    const group = await seedPriceGroup(ctx.breweryId, "Import");
    const prices = await execute("channel_prices", [{ saleChannelId: channel, priceGroupId: group, formatId: format, unitPriceCents: "1234" }, { saleChannelId: channel, priceGroupId: group, formatId: format, unitPriceCents: "1.2" }]);
    expect(prices.committed).toBe(1); expect(prices.blocked).toBe(1);
    const duplicate = await execute("customers", [{ name: "Ship customer", type: "retailer", state: "PA", saleChannelId: channel }]);
    expect(duplicate.outcomes).toMatchObject([{ status: "blocked", error: "A customer with this name already exists" }]);
  });

});
