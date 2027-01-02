import { expect, it, vi } from "vitest";
import { verifyCutover, requiresCutover, incompatibleVersions, confirmDisabled, migrationManifest, databaseConfig } from "../scripts/release-cutover";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const pending = incompatibleVersions;
const digest = "release-manifest";
function environment() {
  return { POSTGRES_URL_NON_POOLING: "postgres://postgres:password@db.example.supabase.co/postgres",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "public-key",
    MGR_RELEASE_CUTOVER: JSON.stringify({ digest, pending, databaseTarget: "db.example.supabase.co:5432/postgres#postgres", supabaseUrl: "https://example.supabase.co",
      expiresAt: new Date(Date.now() + 600000).toISOString(), owner: "release owner", dataApiDisabled: true,
      oldDeploymentsBlocked: true, jobsDrained: true, squarePaused: true, directCallersStopped: true, activeTransactionsDrained: true }) };
}
it("accepts matching proof and negative reachability", async () => {
  await expect(verifyCutover(pending, digest, environment(), async () => new Response("", { status: 503 }))).resolves.toBeUndefined();
});
it.each(["digest", "pending", "databaseTarget", "supabaseUrl", "expiresAt", "owner", "dataApiDisabled", "oldDeploymentsBlocked", "jobsDrained", "squarePaused", "directCallersStopped", "activeTransactionsDrained"])("refuses missing %s before network access", async field => {
  const env = environment(); const proof = JSON.parse(env.MGR_RELEASE_CUTOVER); delete proof[field]; env.MGR_RELEASE_CUTOVER = JSON.stringify(proof);
  const request = vi.fn(); await expect(verifyCutover(pending, digest, env, request)).rejects.toThrow(); expect(request).not.toHaveBeenCalled();
});
it.each([200, 401, 403])("refuses active or ambiguous HTTP %s", async status => {
  await expect(verifyCutover(pending, digest, environment(), async () => new Response("{}", { status }))).rejects.toThrow();
});
it("keeps partial upgrades fenced through keg and invite ending guards", () => {
  expect(requiresCutover(incompatibleVersions.slice(0, 4), incompatibleVersions)).toBe(true);
  expect(requiresCutover(incompatibleVersions.slice(0, -1), incompatibleVersions)).toBe(true);
  expect(() => requiresCutover([], incompatibleVersions.slice(0, 4))).toThrow(/ending migrations/);
  expect(() => requiresCutover(incompatibleVersions.slice(0, 4), incompatibleVersions.slice(0, 4))).toThrow();
  expect(requiresCutover(incompatibleVersions, [...incompatibleVersions, "20280101000000"])).toBe(false);
});
it("produces reproducible manifest without git metadata", () => { expect(migrationManifest()).toEqual(migrationManifest()); });
it("preserves verified TLS with an explicit project CA and binds pooler project identity", () => {
  const env = { ...environment(), MGR_RELEASE_DATABASE_CA: "project-ca" };
  env.POSTGRES_URL_NON_POOLING += "?sslmode=require";
  const config = databaseConfig(env);
  expect(config.ssl).toEqual({ ca: "project-ca", rejectUnauthorized: true });
  expect(config.connectionString).not.toContain("sslmode");
  const pool = { ...env, POSTGRES_URL_NON_POOLING: "postgres://postgres.example:pw@aws-0.pooler.supabase.com:5432/postgres" };
  expect(databaseConfig(pool).target).toContain("#postgres.example");
  expect(() => databaseConfig({ ...pool, NEXT_PUBLIC_SUPABASE_URL: "https://other.supabase.co" })).toThrow(/does not match/);
});
it.each([
  ["production", "9", "0", "0", ["bun scripts/release-cutover.ts"], 9],
  ["production", "0", "8", "0", ["bun scripts/release-cutover.ts", "bunx supabase"], 8],
  ["production", "0", "0", "7", ["bun scripts/release-cutover.ts", "bunx supabase", "bun run build"], 7],
  ["production", "0", "0", "0", ["bun scripts/release-cutover.ts", "bunx supabase", "bun run build"], 0],
  ["preview", "9", "9", "0", ["bun run build"], 0],
])("build wiring for %s with exit codes %s/%s/%s", (mode, preflight, push, build, expected, status) => {
  const dir = mkdtempSync(join(tmpdir(), "cutover-shell-"));
  try {
    writeFileSync(join(dir, "bun"), '#!/bin/bash\nif [[ $1 == scripts/release-cutover.ts ]]; then echo "bun scripts/release-cutover.ts" >> "$TRACE"; exit "$PREFLIGHT"; fi\necho "bun run build" >> "$TRACE"; exit "$BUILD"\n', { mode: 0o755 });
    writeFileSync(join(dir, "bunx"), '#!/bin/bash\necho "bunx supabase" >> "$TRACE"; exit "$PUSH"\n', { mode: 0o755 });
    const trace = join(dir, "trace");
    const result = spawnSync("bash", ["scripts/vercel-build.sh"], { encoding: "utf8", env: {
      ...process.env, PATH: `${dir}:${process.env.PATH}`, TRACE: trace, VERCEL_ENV: mode,
      POSTGRES_URL_NON_POOLING: "postgres://test", PREFLIGHT: preflight, PUSH: push, BUILD: build,
    } });
    expect(result.status, result.stderr).toBe(status);
    expect(readFileSync(trace, "utf8").trim().split("\n")).toEqual(expected);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
it.each(["complete", "fresh", "prepare"])("runs the CLI with %s migration history without git metadata", mode => {
  const dir = mkdtempSync(join(tmpdir(), "cutover-cli-"));
  try {
    mkdirSync(join(dir, "supabase/migrations"), { recursive: true });
    writeFileSync(join(dir, "supabase/migrations/20270102040100_guard.sql"), "-- guard");
    writeFileSync(join(dir, "supabase/migrations/20270102040200_guard.sql"), "-- guard");
    const preload = join(dir, "preload.ts");
    const pgPath = resolve("node_modules/pg/lib/index.js");
    writeFileSync(preload, `import pg from ${JSON.stringify(pgPath)};
pg.Client.prototype.connect = async function() {};
pg.Client.prototype.end = async function() {};
pg.Client.prototype.query = async function(sql) {
  if (sql.includes("to_regclass")) return {rows:[{present:${mode !== "fresh"}}]};
  return {rows:${mode === "prepare" ? "[]" : '[{version:"20270102040100"},{version:"20270102040200"}]'}};
};
globalThis.fetch = async function(url) {
  if (String(url).startsWith("https://api.supabase.com/")) return Response.json({db_schema:""});
  return new Response("", {status:503});
};`);
    const args = ["--preload", preload, resolve("scripts/release-cutover.ts")];
    const env = { ...process.env, ...environment(), SUPABASE_ACCESS_TOKEN: "operator-test-token" };
    const result = spawnSync("bun", mode === "prepare" ? [...args, "--prepare"] : args, {
      cwd: dir, encoding: "utf8", env,
    });
    if (mode === "fresh") expect(result.stderr).toContain("owner bootstrap required");
    expect(result.status, result.stderr).toBe(mode === "fresh" ? 1 : 0);
    if (mode === "prepare") {
      const proof = JSON.parse(result.stdout);
      expect(proof.dataApiDisabled).toBe(true);
      const verified = spawnSync("bun", args, {
        cwd: dir, encoding: "utf8", env: { ...env, SUPABASE_ACCESS_TOKEN: "", MGR_RELEASE_CUTOVER: result.stdout.trim() },
      });
      expect(verified.status, verified.stderr).toBe(0);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
it.each(["postgres://postgres:se#cret@db.example.supabase.co/postgres", "postgres://postgres:se/cret@db.example.supabase.co/postgres"])("does not print a malformed connection secret in CLI errors", secret => {
  const result = spawnSync("bun", [resolve("scripts/release-cutover.ts")], {
    encoding: "utf8", env: { ...process.env, ...environment(), POSTGRES_URL_NON_POOLING: secret },
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Invalid production database URL");
  expect(result.stderr + result.stdout).not.toContain(secret);
  expect(result.stderr + result.stdout).not.toMatch(/se#cret|se\/cret/);
});
it("operator check accepts only explicit disabled configuration", async () => {
  await expect(confirmDisabled("https://example.supabase.co", "operator-token", async () => Response.json({ db_schema: "" }))).resolves.toBeUndefined();
  for (const config of [{}, { db_schema: "public" }, { db_schema: null }]) {
    await expect(confirmDisabled("https://example.supabase.co", "operator-token", async () => Response.json(config))).rejects.toThrow();
  }
  await expect(confirmDisabled("https://example.supabase.co", "operator-token", async () => new Response("{}", { status: 401 }))).rejects.toThrow();
});
