import pg from "pg";
import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { postgresConnectionConfig } from "../lib/postgres-config";

export const incompatibleVersions = ["20261231185110", "20261231185120", "20261231185121", "20261231185210", "20270101210301", "20270101210600", "20270102040100", "20270102040200"];
const endingVersions = ["20270102040100", "20270102040200"];

export function databaseConfig(env: Record<string, string | undefined>) {
  const raw = env.POSTGRES_URL_NON_POOLING;
  if (!raw || !URL.canParse(raw)) throw new Error("Invalid production database URL; no migrations pushed");
  const connection = new URL(raw);
  if (!["postgres:", "postgresql:"].includes(connection.protocol)) throw new Error("Invalid production database URL; no migrations pushed");
  const origin = env.NEXT_PUBLIC_SUPABASE_URL;
  if (!origin || !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(origin)) throw new Error("Use the canonical Supabase project URL");
  const project = new URL(origin).hostname.split(".")[0];
  const username = decodeURIComponent(connection.username);
  if (connection.hostname !== `db.${project}.supabase.co` &&
      !(connection.hostname.endsWith(".pooler.supabase.com") && username === `postgres.${project}`)) {
    throw new Error("Migration database does not match the public Supabase project");
  }
  const target = `${connection.hostname}:${connection.port || "5432"}${connection.pathname}#${username}`;
  return { target, ...postgresConnectionConfig(connection, env.MGR_RELEASE_DATABASE_CA), connectionTimeoutMillis: 10000 };
}

export function migrationManifest() {
  const files = readdirSync("supabase/migrations").filter(name => name.endsWith(".sql")).sort();
  const hash = createHash("sha256");
  for (const file of files) hash.update(file).update("\0").update(readFileSync(`supabase/migrations/${file}`)).update("\0");
  return { digest: hash.digest("hex"), versions: files.map(name => name.split("_")[0]) };
}

export function requiresCutover(applied: string[], local: string[]) {
  if (endingVersions.every(version => applied.includes(version))) return false;
  if (!incompatibleVersions.some(version => local.includes(version) || applied.includes(version))) return false;
  if (!endingVersions.every(version => local.includes(version))) throw new Error("Coordinated ending migrations missing; no migrations pushed");
  return true;
}

// Operational confirmations are supplied by the owner, not inferred from an outage.
export async function verifyCutover(pending: string[], digest: string, env: Record<string, string | undefined>, request = fetch) {
  const proof = JSON.parse(env.MGR_RELEASE_CUTOVER ?? "null");
  const origin = env.NEXT_PUBLIC_SUPABASE_URL;
  const { target } = databaseConfig(env);
  if (!proof || proof.digest !== digest || proof.supabaseUrl !== origin || proof.databaseTarget !== target ||
      JSON.stringify(proof.pending) !== JSON.stringify(pending) ||
      !Number.isFinite(Date.parse(proof.expiresAt)) || Date.parse(proof.expiresAt) <= Date.now() ||
      Date.parse(proof.expiresAt) > Date.now() + 60 * 60 * 1000 || proof.dataApiDisabled !== true ||
      proof.oldDeploymentsBlocked !== true || proof.jobsDrained !== true ||
      proof.squarePaused !== true || proof.directCallersStopped !== true ||
      proof.activeTransactionsDrained !== true || !proof.owner || !env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    throw new Error("Release cutover proof absent, stale or mismatched; no migrations pushed");
  }
  const response = await request(`${origin}/rest/v1/breweries?select=id&limit=0`, {
    headers: { apikey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, "Accept-Profile": "public" },
    redirect: "error", signal: AbortSignal.timeout(10000),
  });
  // This is a negative reachability check, not proof of the reason for unavailability.
  // The operator-side Management API check establishes the supported disabled state.
  if (![404, 406, 503].includes(response.status)) throw new Error("Data API may be active; no migrations pushed");
}

export async function confirmDisabled(origin: string, token: string, request = fetch) {
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(origin)) throw new Error("Use the canonical Supabase project URL");
  const url = new URL(origin);
  const ref = url.hostname.split(".")[0];
  const response = await request(`https://api.supabase.com/v1/projects/${ref}/postgrest`, {
    headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(10000),
  });
  if (!response.ok || (await response.json()).db_schema !== "") throw new Error("Management API did not confirm Data API disabled");
}

if (import.meta.main) {
  const config = databaseConfig(process.env);
  const db = new pg.Client(config);
  try {
    await db.connect();
    const history = await db.query<{ present: boolean }>("select to_regclass('supabase_migrations.schema_migrations') is not null as present");
    if (!history.rows[0].present) throw new Error("Migration history missing; owner bootstrap required before automated deployment");
    const applied = (await db.query<{ version: string }>("select version from supabase_migrations.schema_migrations")).rows.map(row => row.version);
    const manifest = migrationManifest();
    if (requiresCutover(applied, manifest.versions)) {
      const pending = manifest.versions.filter(version => !applied.includes(version));
      if (process.argv.includes("--prepare")) {
        const token = process.env.SUPABASE_ACCESS_TOKEN;
        if (!token) throw new Error("Operator-side SUPABASE_ACCESS_TOKEN required");
        await confirmDisabled(process.env.NEXT_PUBLIC_SUPABASE_URL!, token);
        const proof = JSON.parse(process.env.MGR_RELEASE_CUTOVER ?? "{}");
        Object.assign(proof, { digest: manifest.digest, pending, dataApiDisabled: true,
          supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
          databaseTarget: config.target,
          expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString() });
        console.log(JSON.stringify(proof));
      } else {
        await verifyCutover(pending, manifest.digest, process.env);
      }
    }
  } finally {
    await db.end();
  }
}
