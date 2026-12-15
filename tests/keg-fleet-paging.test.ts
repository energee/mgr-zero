// Exercise the registered fleet query against capped PostgREST pages without a database.
import { describe, expect, it } from "vitest";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/taproom";
import { cappedDb, type PageFailure, type PageRead } from "./capped-db";

type Row = Record<string, string | number | boolean | null>;
const breweryId = "fleet-brewery";
const id = (n: number) => String(n).padStart(5, "0");

function fixture() {
  const tables: Record<string, Row[]> = {
    keg_pools: [], locations: [], bins: [], customers: [], keg_bin_on_hand: [], keg_location_shortages: [], keg_customer_balances: [],
  };
  for (let n = 0; n < 1001; n++) {
    tables.keg_pools.push({ id: id(n), name: `Pool ${id(n)}`, active: n !== 1000 });
    tables.locations.push({ id: id(n), name: `Location ${id(n)}` });
    tables.bins.push({ id: id(n), name: `Bin ${id(n)}` });
    tables.customers.push({ id: id(n), name: `Customer ${id(n)}` });
    tables.keg_bin_on_hand.push({ pool_id: id(n), keg_size: "half_bbl", location_id: id(n), bin_id: id(n), qty: n === 1000 ? 0 : 2 });
    tables.keg_customer_balances.push({ customer_id: id(n), pool_id: id(n), keg_size: "half_bbl", qty: 3 });
    tables.keg_location_shortages.push({ pool_id: id(n), pool: `Pool ${id(n)}`, keg_size: "half_bbl", location_id: id(n), location: `Location ${id(n)}`, short: 1 });
  }
  // One customer's holdings cross both pool and size, including a later page.
  tables.keg_customer_balances.push({ customer_id: id(0), pool_id: id(1000), keg_size: "sixth_bbl", qty: 7 });
  tables.keg_customer_balances.push({ customer_id: "zero", pool_id: id(0), keg_size: "half_bbl", qty: 0 });
  tables.customers.push({ id: "zero", name: "Zero" });
  for (const rows of Object.values(tables)) for (const row of rows) row.brewery_id = breweryId;
  for (const rows of Object.values(tables)) rows.unshift({ ...rows[0], brewery_id: "other-brewery", id: "foreign", customer_id: "foreign", pool_id: "foreign", bin_id: "foreign", location_id: "foreign", name: "Foreign", qty: 99 });
  return tables;
}

// Only the transport is simulated: registry permissions, paging, joins and totals are real.
function context(tables: Record<string, Row[]>, failure?: PageFailure, reads?: PageRead[]): Ctx {
  return { db: cappedDb(tables, { failure, reads }), userId: "staff", breweryId, roles: ["warehouse"] };
}

type Fleet = {
  pools: { id: string; active: boolean }[];
  rows: { pool_id: string; qty: number; location_name: string; bin_name: string }[];
  shortages: { pool: string; short: number }[];
  customers: { customer_id: string; name: string; kegs_out: number }[];
  balances: { customer_id: string; pool_id: string; keg_size: string; qty: number }[];
};
const fleet = (ctx: Ctx) => runCommand("get_keg_fleet", {}, ctx) as Promise<Fleet>;

it("keeps outstanding kegs and their zero-balance refund warning past the customer row cap", async () => {
  const customerId = "00000000-0000-4000-8000-000000000001";
  const key = { brewery_id: breweryId, customer_id: customerId, keg_size: "half_bbl" };
  const pools = Array.from({ length: 1001 }, (_, n) => ({ brewery_id: breweryId, id: id(n), name: `Pool ${id(n)}` }));
  const result = await runCommand("get_customer_keg_balance", { customerId }, context({
    keg_pools: pools,
    keg_customer_balances: pools.map(pool => ({ ...key, pool_id: pool.id, qty: 1 })),
    keg_deposit_balances: pools.map((pool, n) => ({
      ...key, keg_pool_id: pool.id, kegs_on_deposit: n === 1000 ? 0 : 1, deposit_cents: n === 1000 ? 0 : 3000, refunded: n === 1000,
    })),
  })) as { kegs_out: number; rows: { pool_id: string; mismatch: boolean }[] };
  expect(result.kegs_out).toBe(1001);
  expect(result.rows.filter(row => row.mismatch)).toEqual([
    expect.objectContaining({ pool_id: id(1000), kegs_out: 1, kegs_on_deposit: 0 }),
  ]);
});

describe("complete keg fleet (#726)", () => {
  it("sums every customer/pool/size combination, including a split customer and customers past the cap", async () => {
    const result = await fleet(context(fixture()));
    expect(result.customers.find(c => c.customer_id === id(0))).toMatchObject({ kegs_out: 10 });
    expect(result.customers).toHaveLength(1001);
    expect(result.customers.reduce((total, c) => total + c.kegs_out, 0)).toBe(3010);
    expect(result.customers.find(c => c.customer_id === id(1000))?.name).toBe("Customer 01000");
    expect(result.customers.some(c => c.customer_id === "zero" || c.customer_id === "foreign")).toBe(false);
  });

  it("keeps each customer's balance per pool and size, so a return is held to it (#1479)", async () => {
    const result = await fleet(context(fixture()));
    expect(result.balances.filter(b => b.customer_id === id(0))).toEqual([
      { customer_id: id(0), pool_id: id(0), keg_size: "half_bbl", qty: 3 },
      { customer_id: id(0), pool_id: id(1000), keg_size: "sixth_bbl", qty: 7 },
    ]);
    expect(result.balances).toHaveLength(1002);
    expect(result.balances.some(b => b.customer_id === "zero" || b.customer_id === "foreign")).toBe(false);
  });

  it("keeps every pool and bin balance with complete location/bin names, including zero stock", async () => {
    const result = await fleet(context(fixture()));
    expect(result.pools).toHaveLength(1001);
    expect(result.pools.at(-1)).toMatchObject({ id: id(1000), active: false });
    expect(result.rows).toHaveLength(1001);
    expect(result.rows.at(-1)).toMatchObject({ qty: 0, location_name: "Location 01000", bin_name: "Bin 01000" });
    expect(result.rows.reduce((total, row) => total + row.qty, 0)).toBe(2000);
    expect(result.shortages).toHaveLength(1001);
  });

  it.each(["keg_pools", "keg_bin_on_hand", "keg_location_shortages", "locations", "bins", "keg_customer_balances", "customers"])("fails explicitly when a later %s page fails", async table => {
    await expect(fleet(context(fixture(), { table, start: 500 }))).rejects.toThrow();
  });

  it("rejects changed totals rather than returning a partial fleet", async () => {
    await expect(fleet(context(fixture(), { table: "keg_customer_balances", start: 500, changed: true }))).rejects.toThrow(/changed while loading/);
  });

  it("orders every page by the full unique table or view grain", async () => {
    const reads: PageRead[] = [];
    await fleet(context(fixture(), undefined, reads));
    const expected: Record<string, string[]> = {
      keg_pools: ["name", "id"], keg_bin_on_hand: ["pool_id", "keg_size", "location_id", "bin_id"], keg_location_shortages: ["pool_id", "keg_size", "location_id"],
      locations: ["id"], bins: ["id"], keg_customer_balances: ["customer_id", "pool_id", "keg_size"], customers: ["id"],
    };
    expect(new Set(reads.map(read => read.table))).toEqual(new Set(Object.keys(expected)));
    for (const read of reads) expect(read.order, read.table).toEqual(expected[read.table]);
  });

  it("preserves empty-tenant results", async () => {
    expect(await fleet(context({}))).toEqual({ pools: [], rows: [], shortages: [], customers: [], balances: [] });
  });

  it.each(["sales", "brewer", "taproom", "customer"] as const)("denies %s before reading fleet data", async role => {
    const reads: PageRead[] = [];
    await expect(fleet({ ...context(fixture(), undefined, reads), roles: [role] })).rejects.toThrow(/permission/i);
    expect(reads).toEqual([]);
  });
});
