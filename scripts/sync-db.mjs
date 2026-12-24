// Called under native-db.sh's shared worktree lock and loopback check.
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

// Opt in business tables only. New auth, job or integration tables never ride along.
const tables = `allocations batch_additions batches bins brand_approvals brands brew_pulls brew_records
  brewery_counters brewery_state_licenses catalog_categories channel_prices customers deliveries
  fermentation_reading_voids fermentation_readings format_bom format_components formats inventory_movements invoice_lines
  invoice_payment_voids invoice_payments invoice_questions invoices keg_events keg_pools locations lots
  material_contracts material_count_lines material_counts material_lots material_movements materials
  order_deposit_lines order_events order_lines orders packaging_material_actuals packaging_material_records
  packaging_output_corrections packaging_run_consumptions packaging_run_outputs packaging_runs
  price_group_barcodes price_groups purchase_order_lines purchase_orders receipt_lines receipts
  recipe_ingredients recipe_versions recipe_water_additions recipes releases report_basis_amendments
  report_filings reporting_basis_corrections routes sale_channels ship_tos shipments skus state_registrations
  stock_transfer_lines stock_transfers styles tap_intervals taproom_count_lines taproom_counts taproom_pars
  transfers vendors vessel_occupancies vessels volume_adjustment_reclassifications volume_adjustments
  water_profiles`.split(/\s+/);
const local = "postgresql://supabase_admin@127.0.0.1:54342/postgres";

// Compare the columns we copy, not unrelated migrations. Read the catalog even
// for empty tables: json_populate_recordset silently ignores unknown fields.
export const syncColumnsSql = `select t.relname::text as name,
  jsonb_agg(jsonb_build_object(
    'col', quote_ident(a.attname), 'type', format_type(a.atttypid, a.atttypmod),
    'identity', a.attidentity <> '',
    'actor', exists (select from pg_constraint c where c.conrelid = a.attrelid and c.contype = 'f'
      and c.confrelid = 'auth.users'::regclass and a.attnum = any(c.conkey))
  ) order by a.attname collate "C")::text as columns
  from pg_attribute a join pg_class t on t.oid = a.attrelid
  where t.relnamespace = 'public'::regnamespace and t.relname in ('${tables.join("','")}')
    and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
    and a.attname not in ('qbo_sync_token', 'qbo_idempotency_key')
  group by t.relname`;

function snapshot() {
  const git = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" });
  // One statement, one snapshot. Keep records as JSON text all the way to Postgres
  // so JS cannot round numeric costs or interpret row contents as SQL.
  const queries = tables.map(table => `select '${table}' as name, count(*) as n,
    json_agg(to_jsonb(t) - 'qbo_sync_token' - 'qbo_idempotency_key')::text as data
    from public.${table} t where brewery_id = (select id from public.breweries)`);
  const sql = `select (select id from public.breweries) as brewery, c.columns, s.*
    from (${queries.join(" union all ")}) s join (${syncColumnsSql}) c using (name)`;
  const output = execFileSync("bunx", ["--no-install", "supabase", "db", "query", "--workdir", dirname(git.trim()),
    "--remote", "--read-only", "-o", "json", sql], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] });
  const { rows } = JSON.parse(output);
  const records = new Map(rows.map(row => [row.name, row]));
  if (!tables.every(table => records.has(table))) throw new Error("Incomplete production snapshot");
  return records;
}

// Historical writes skip side-effect triggers and cyclic FKs. Check every affected
// relationship before commit, including local-only rows such as portal logins.
async function checkReferences(db) {
  const { rows } = await db.query(`select c.conname, c.conrelid::regclass as child, c.confrelid::regclass as parent,
    string_agg(format('x.%I is not null', a.attname), ' and ') as present,
    string_agg(format('x.%I = y.%I', a.attname, b.attname), ' and ') as matches
    from pg_constraint c
    cross join lateral unnest(c.conkey, c.confkey) k(src, dst)
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.src
    join pg_attribute b on b.attrelid = c.confrelid and b.attnum = k.dst
    where c.contype = 'f' and (c.conrelid = any($1::regclass[]) or c.confrelid = any($1::regclass[]))
    group by c.oid`, [tables.map(t => `public.${t}`)]);
  for (const { conname, child, parent, present, matches } of rows) {
    const missing = await db.query(`select 1 from ${child} x where ${present}
      and not exists (select 1 from ${parent} y where ${matches}) limit 1`);
    if (missing.rowCount) throw new Error(`Broken reference: ${child}.${conname}`);
  }
}

export async function importColumns(db, records) {
  const { rows } = await db.query(syncColumnsSql);
  const result = new Map();
  for (const { name, columns } of rows) {
    if (columns !== records.get(name)?.columns) {
      throw new Error(`Incompatible sync columns: public.${name}. Align this table before refreshing.`);
    }
    result.set(name, JSON.parse(columns));
  }
  if (result.size !== tables.length) throw new Error("Incomplete local sync schema");
  return result;
}

async function replaceTable(db, table, { data, n }, rows, brewery, developerId) {
  // Keep nullable staff references null, and attribute the rest to the local developer.
  const fields = rows.filter(r => !r.identity);
  const columns = fields.map(r => r.col);
  const values = fields.map(r => r.actor ? `case when ${r.col} is not null then $3::uuid end` : r.col);
  const params = [data, brewery];
  if (fields.some(r => r.actor)) params.push(developerId);

  // Line sequence numbers are local identities; retain their relative order.
  const order = rows.some(r => r.identity) ? "order by seq" : "";
  await db.query(`delete from public.${table} where brewery_id = $1`, [brewery]);
  const result = await db.query(`insert into public.${table} (${columns}) select ${values}
    from json_populate_recordset(null::public.${table}, $1) where brewery_id = $2 ${order}`, params);
  if (result.rowCount !== n) throw new Error(`Row count mismatch: ${table}`);
}

async function sync() {
  const db = new Client({ connectionString: local });
  await db.connect();
  try {
    const records = snapshot();
    const { brewery } = records.get("orders");
    const admin = await db.query(`select u.id
      from auth.users u join public.brewery_users b on b.user_id = u.id
      where u.email = 'dev@mgr.local' and b.brewery_id = $1 and 'admin' = any(b.roles)`, [brewery]);
    if (admin.rowCount !== 1) throw new Error("No matching local dev@mgr.local admin for this brewery");

    await db.query("begin");
    await db.query(`lock table ${tables.map(t => `public.${t}`).join(",")} in exclusive mode nowait`);
    const columns = await importColumns(db, records);
    const backup = join(mkdtempSync(join(homedir(), ".supabase/mgr-local/pre-sync-")), "postgres.dump");
    execFileSync("pg_dump", ["-Fc", "-f", backup, local], { env: { PATH: process.env.PATH }, stdio: "inherit" });
    console.log(`Local dev backup: ${backup}`);
    await db.query("set local session_replication_role = replica");
    for (const table of tables) {
      await replaceTable(db, table, records.get(table), columns.get(table), brewery, admin.rows[0].id);
    }
    await checkReferences(db);
    await db.query("commit");
    console.log(`Refreshed ${tables.length} tables on 127.0.0.1:54342:`,
      ["orders", "inventory_movements", "batches", "recipes"].map(t => `${t}=${records.get(t).n}`).join(", "));
  } finally {
    await db.end(); // Disconnecting rolls back any uncommitted replacement.
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  sync().catch(error => { console.error(error.message.split("\n")[0]); process.exitCode = 1; });
}
