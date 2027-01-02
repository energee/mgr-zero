import { expect, it, vi } from "vitest";
import { verifyCutover } from "../scripts/release-cutover";

const pending = ["20261231185110", "20261231185120", "20261231185121", "20261231185210"];
const tree = "release-tree";
function environment() {
  return {
    POSTGRES_URL_NON_POOLING: "postgres://postgres:password@db.example.supabase.co/postgres",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "public-key",
    MGR_RELEASE_CUTOVER: JSON.stringify({ tree, pending, databaseHost: "db.example.supabase.co", supabaseUrl: "https://example.supabase.co",
      expiresAt: new Date(Date.now() + 600000).toISOString(), owner: "release owner",
      oldDeploymentsBlocked: true, jobsDrained: true, squarePaused: true,
      directCallersStopped: true, activeTransactionsDrained: true }),
  };
}
const disabled = () => Promise.resolve(new Response(JSON.stringify({ code: "PGRST106",
  message: "The schema must be one of the following: pg_pgrst_no_exposed_schemas" }), { status: 406 }));
it("accepts a matching maintenance window only with a positive disabled API response", async () => {
  await expect(verifyCutover(pending, tree, environment(), disabled)).resolves.toBeUndefined();
});
it("does not require maintenance after incompatible versions have been applied", async () => {
  const request = vi.fn();
  await verifyCutover(["20270102000000"], tree, {}, request);
  expect(request).not.toHaveBeenCalled();
});
it.each(["tree", "pending", "supabaseUrl", "expiresAt", "owner", "oldDeploymentsBlocked", "jobsDrained", "squarePaused", "directCallersStopped", "activeTransactionsDrained"])("refuses absent or mismatched %s before network access", async field => {
  const env = environment();
  const proof = JSON.parse(env.MGR_RELEASE_CUTOVER);
  delete proof[field];
  env.MGR_RELEASE_CUTOVER = JSON.stringify(proof);
  const request = vi.fn();
  await expect(verifyCutover(pending, tree, env, request)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it.each([200, 401, 403, 503])("does not confuse HTTP %s with disabled Data API", async status => {
  await expect(verifyCutover(pending, tree, environment(), async () => new Response("{}", { status }))).rejects.toThrow();
});
it("refuses a schema error that still exposes public", async () => {
  await expect(verifyCutover(pending, tree, environment(), async () => new Response(JSON.stringify({ code: "PGRST106", message: "public" }), { status: 406 }))).rejects.toThrow();
});
