import { expect, it, vi } from "vitest";
import { verifyCutover, requiresCutover, incompatibleVersions, confirmDisabled, migrationManifest } from "../scripts/release-cutover";
const pending = incompatibleVersions;
const digest = "release-manifest";
function environment() {
  return { POSTGRES_URL_NON_POOLING: "postgres://postgres:password@db.example.supabase.co/postgres",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co", NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "public-key",
    MGR_RELEASE_CUTOVER: JSON.stringify({ digest, pending, databaseHost: "db.example.supabase.co", supabaseUrl: "https://example.supabase.co",
      expiresAt: new Date(Date.now() + 600000).toISOString(), owner: "release owner", dataApiDisabled: true,
      oldDeploymentsBlocked: true, jobsDrained: true, squarePaused: true, directCallersStopped: true, activeTransactionsDrained: true }) };
}
it("accepts matching proof and negative reachability", async () => {
  await expect(verifyCutover(pending, digest, environment(), async () => new Response("", { status: 503 }))).resolves.toBeUndefined();
});
it.each(["digest", "pending", "databaseHost", "supabaseUrl", "expiresAt", "owner", "dataApiDisabled", "oldDeploymentsBlocked", "jobsDrained", "squarePaused", "directCallersStopped", "activeTransactionsDrained"])("refuses missing %s before network access", async field => {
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
it("operator check accepts only explicit disabled configuration", async () => {
  await expect(confirmDisabled("https://example.supabase.co", "operator-token", async () => Response.json({ db_schema: "" }))).resolves.toBeUndefined();
  for (const config of [{}, { db_schema: "public" }, { db_schema: null }]) {
    await expect(confirmDisabled("https://example.supabase.co", "operator-token", async () => Response.json(config))).rejects.toThrow();
  }
  await expect(confirmDisabled("https://example.supabase.co", "operator-token", async () => new Response("{}", { status: 401 }))).rejects.toThrow();
});
