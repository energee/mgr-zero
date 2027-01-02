import pg from "pg";
import { readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";

export const incompatibleVersions = ["20261231185110", "20261231185120", "20261231185121", "20261231185210"];

// The record confirms operational facts that an HTTP probe cannot establish.
export async function verifyCutover(pending: string[], tree: string, env: Record<string, string | undefined>, request = fetch) {
  if (!pending.some(version => incompatibleVersions.includes(version))) return;
  const proof = JSON.parse(env.MGR_RELEASE_CUTOVER ?? "null");
  const origin = env.NEXT_PUBLIC_SUPABASE_URL;
  const databaseHost = new URL(env.POSTGRES_URL_NON_POOLING ?? "postgres://missing").hostname;
  if (!proof || proof.tree !== tree || proof.supabaseUrl !== origin || proof.databaseHost !== databaseHost ||
      JSON.stringify(proof.pending) !== JSON.stringify(pending) ||
      !Number.isFinite(Date.parse(proof.expiresAt)) || Date.parse(proof.expiresAt) <= Date.now() ||
      Date.parse(proof.expiresAt) > Date.now() + 60 * 60 * 1000 ||
      proof.oldDeploymentsBlocked !== true || proof.jobsDrained !== true ||
      proof.squarePaused !== true || proof.directCallersStopped !== true ||
      proof.activeTransactionsDrained !== true || !proof.owner || !env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    throw new Error("Release cutover proof absent, stale or mismatched; no migrations pushed");
  }
  const response = await request(`${origin}/rest/v1/`, {
    headers: { apikey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, "Accept-Profile": "public" },
    redirect: "error", signal: AbortSignal.timeout(10000),
  });
  const body = await response.json();
  // A generic outage, authentication error or an empty RLS result is NOT maintenance.
  if (response.status !== 406 || body.code !== "PGRST106" ||
      body.message !== "The schema must be one of the following: pg_pgrst_no_exposed_schemas") {
    throw new Error("Data API disablement not positively verified; no migrations pushed");
  }
}

if (import.meta.main) {
  const db = new pg.Client({ connectionString: process.env.POSTGRES_URL_NON_POOLING, connectionTimeoutMillis: 10000 });
  try {
    await db.connect();
    const { rows } = await db.query<{ version: string }>("select version from supabase_migrations.schema_migrations");
    const applied = new Set(rows.map(row => row.version));
    const pending = readdirSync("supabase/migrations").filter(name => name.endsWith(".sql"))
      .map(name => name.split("_")[0]).filter(version => !applied.has(version)).sort();
    await verifyCutover(pending, execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim(), process.env);
  } finally {
    await db.end();
  }
}
