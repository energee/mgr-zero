// tests/schema-rls-indexes.test.ts — RLS performance rules read straight from
// pg_catalog on the live local database (psql via tests/helpers.ts). Written
// after a 2026-09-05 security audit whose report was never committed:
// (a) every table whose policy predicate filters on brewery_id must have an index
// whose first column is brewery_id, otherwise each RLS check is a sequential scan;
// (b) auth.uid() inside a policy must be wrapped as (select auth.uid()) so Postgres
// evaluates it once per statement (initPlan) instead of once per row;
// (c) #757: named hot lookups each have an index leading with their columns,
// and no two indexes have the same keys (INCLUDE columns aside);
// (d) #794: portal_availability's two ledger sums plan as index-only scans.
import { describe, it, expect } from "vitest";
import { sql } from "./helpers";

// Every public policy expression (qual and with_check) labelled by table.policy.
const POLICY_EXPRS = `
  select c.relname, p.polname,
         coalesce(pg_get_expr(p.polqual, p.polrelid), '') || ' ' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') as expr
  from pg_policy p join pg_class c on c.oid = p.polrelid
  where c.relnamespace = 'public'::regnamespace`;

// Columns of every full (not partial) public index on plain columns, each followed by a comma and
// labelled by table: "keg_events:brewery_id,at,created_at,id,". A trailing
// comma makes a prefix test exact: "orders:ship_to_id," never matches ship_to_ids.
const INDEX_COLUMNS = `
  select c.relname || ':' || string_agg(a.attname || ',', '' order by k.ord)
  from pg_index i
  join pg_class c on c.oid = i.indrelid
  cross join lateral unnest(i.indkey) with ordinality k(attnum, ord)
  join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
  where c.relnamespace = 'public'::regnamespace and 0 <> all(i.indkey) and i.indpred is null
  group by i.indexrelid, c.relname`;

// Lookups #757 found as sequential scans; the migration
// 20261008150000_hot_lookup_indexes.sql names the caller of each.
const HOT_LOOKUPS = [
  "brewery_users:user_id,",
  "customer_users:user_id,",
  "keg_events:brewery_id,at,created_at,id,",
  "inventory_movements:bin_id,",
  "material_movements:bin_id,",
  "keg_events:bin_id,",
  "orders:ship_to_id,",
];

describe("RLS index and auth.uid() rules", () => {
  it("every hot lookup has an index leading with its columns", () => {
    const indexes = sql(INDEX_COLUMNS);
    const missing = HOT_LOOKUPS.filter((want) => !indexes.some((have) => have.startsWith(want)));
    expect(missing).toEqual([]);
  });

  it("the demonstrated FK lookups have usable equality prefixes, in either key order", () => {
    const covered = sql(`
      select fk.conname || '|' || exists (
        select 1 from pg_index i
        where i.indrelid = fk.conrelid and i.indisvalid and i.indisready
          and i.indnkeyatts >= cardinality(fk.conkey)
          and array(select i.indkey[n] from generate_series(0, cardinality(fk.conkey) - 1) n) @> fk.conkey
          and (i.indpred is null or pg_get_expr(i.indpred, i.indrelid) = any (
            select format('(%I IS NOT NULL)', a.attname) from pg_attribute a
            where a.attrelid = fk.conrelid and a.attnum = any(fk.conkey)))
      )
      from pg_constraint fk join pg_class c on c.oid = fk.conrelid
      where c.relnamespace = 'public'::regnamespace and fk.conname = any(array[
        'orders_sale_channel_id_brewery_id_fkey', 'purchase_orders_vendor_id_brewery_id_fkey',
        'inventory_movements_compensates_id_brewery_id_fkey', 'inventory_movements_correction_source_id_brewery_id_fkey',
        'inventory_movements_source_movement_id_brewery_id_fkey', 'inventory_movements_sale_channel_id_brewery_id_fkey'
      ]) order by 1`);
    expect(covered).toHaveLength(6);
    expect(covered.filter(row => !row.endsWith("|true"))).toEqual([]);
  });

  it("filtered order and movement history indexes preserve descending timestamp and id order", () => {
    const indexes = sql(`
      select c.relname || ':' || string_agg(a.attname ||
        case when (i.indoption[(k.ord - 1)::int] & 1) = 1 then ' desc' else ' asc' end, ',' order by k.ord)
      from pg_index i join pg_class c on c.oid = i.indrelid
      cross join lateral unnest(i.indkey) with ordinality k(attnum, ord)
      join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
      where c.relnamespace = 'public'::regnamespace and i.indisvalid and i.indisready
        and i.indpred is null and k.ord <= i.indnkeyatts
      group by i.indexrelid, c.relname`);
    expect(indexes).toEqual(expect.arrayContaining([
      "orders:brewery_id asc,status asc,created_at desc,id desc",
      "inventory_movements:brewery_id asc,created_at desc,id desc",
      "inventory_movements:brewery_id asc,sku_id asc,created_at desc,id desc",
    ]));
  });

  it("no inventory_movements index is a key prefix of another", () => {
    // Every ledger insert maintains each index; a prefix index serves no read
    // the longer one cannot (direction aside, a btree scans both ways). A
    // unique prefix still enforces its constraint, so the primary key stays.
    const prefixes = sql(`
      select a.indexrelid::regclass || ' < ' || b.indexrelid::regclass
      from pg_index a join pg_index b on a.indrelid = b.indrelid and a.indexrelid <> b.indexrelid
      where a.indrelid = 'public.inventory_movements'::regclass and not a.indisunique
        and a.indpred is null and b.indpred is null and a.indnkeyatts < b.indnkeyatts
        and (a.indkey::int2[])[0:a.indnkeyatts - 1] = (b.indkey::int2[])[0:a.indnkeyatts - 1]
      order by 1`);
    expect(prefixes).toEqual([]);
  });

  it("the open-allocation covering index retains its exact partial predicate", () => {
    const predicate = sql(`
      select pg_get_expr(i.indpred, i.indrelid)
      from pg_index i where i.indexrelid = 'public.allocations_open_idx'::regclass
        and i.indisvalid and i.indisready`);
    expect(predicate).toEqual(["(status = 'open'::allocation_status)"]);
  });

  it("no two indexes on a table have the same definition", () => {
    // A unique index serves the same reads as a plain one, so UNIQUE and the
    // name are stripped before comparing. INCLUDE is stripped too: a second
    // index on the same keys should have been a wider existing one (#794).
    const duplicates = sql(`
      select string_agg(i.indexrelid::regclass::text, ' = ' order by i.indexrelid::regclass::text)
      from pg_index i join pg_class c on c.oid = i.indrelid
      where c.relnamespace = 'public'::regnamespace
      group by regexp_replace(pg_get_indexdef(i.indexrelid), '^CREATE (UNIQUE )?INDEX \\S+ | INCLUDE \\([^)]*\\)', '', 'g')
      having count(*) > 1
      order by 1`);
    expect(duplicates).toEqual([]);
  });

  it("every table with a policy referencing brewery_id has an index whose first column is brewery_id", () => {
    const missing = sql(`
      with pol as (${POLICY_EXPRS}),
      indexed as (
        select c.relname
        from pg_index i
        join pg_class c on c.oid = i.indrelid
        join pg_attribute a on a.attrelid = c.oid and a.attnum = i.indkey[0]
        where c.relnamespace = 'public'::regnamespace and a.attname = 'brewery_id'
      )
      select distinct relname from pol
      where expr ~ '\\mbrewery_id\\M' and relname not in (select relname from indexed)
      order by 1`);
    expect(missing).toEqual([]);
  });

  it("no policy calls auth.uid() outside a (select auth.uid()) wrapper", () => {
    // pg_get_expr prints the wrapped form as "( SELECT auth.uid() AS uid)"; any other
    // occurrence of auth.uid() is a per-row call.
    const offenders = sql(`
      with pol as (${POLICY_EXPRS})
      select relname || '.' || polname from pol
      where regexp_replace(expr, '\\(\\s*SELECT auth\\.uid\\(\\)[^)]*\\)', '', 'gi') ~ 'auth\\.uid\\(\\)'
      order by 1`);
    expect(offenders).toEqual([]);
  });
});

describe("ledger sum indexes", () => {
  it("portal_availability sums both ledgers with index-only scans (#794)", () => {
    // Explains the function's own body, so a rewrite that stops leading with
    // brewery_id, or reads a column the index lacks, fails here. The test
    // database is too small for the planner to prefer any index on cost, so
    // every other path is disabled: what is left is an index-only scan on an
    // index holding brewery_id, sku_id and qty. Without one, the plan falls
    // back to a disabled node and the assertions fail. Index-only still means
    // heap fetches for pages vacuum has not yet marked all-visible.
    const body = sql(`select prosrc from pg_proc where proname = 'portal_availability'`).join("\n");
    const explained = sql(`
      set local enable_seqscan = off;
      set local enable_bitmapscan = off;
      set local enable_indexscan = off;
      set local enable_sort = off;
      explain (format json, costs off) ${body.replaceAll("p_customer", "'00000000-0000-4000-8000-000000000000'::uuid")}`, true).join("\n");
    type PlanNode = { "Node Type": string; "Relation Name"?: string; "Index Cond"?: string; Plans?: PlanNode[] };
    const plan = JSON.parse(explained) as { Plan: PlanNode }[];
    function planNodes(node: PlanNode): PlanNode[] {
      return [node, ...(node.Plans ?? []).flatMap(planNodes)];
    }
    const nodes = planNodes(plan[0].Plan);
    // A keg on tap looks up its own beer (tapped_stock). That reads few rows, so any index that
    // finds the beer will do. Only a sum over the whole ledger has to be index-only.
    const findsOneBeer = (node: PlanNode) => node["Index Cond"]?.includes("sku_id") ?? false;
    for (const table of ["inventory_movements", "allocations"]) {
      const sums = nodes.filter(node => node["Relation Name"] === table && !findsOneBeer(node));
      expect(sums.length, table).toBeGreaterThan(0);
      expect(sums.every(node => node["Node Type"] === "Index Only Scan"), table).toBe(true);
    }
  });
});
