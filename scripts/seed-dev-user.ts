import { createHash } from "node:crypto";

export const DEMO_SEED = "mgr-local-workflows-v1";

/** Stable UUIDs let the database replay completed steps after an interrupted seed. */
export function seedRequestId(step: string): string {
  const hash = createHash("sha256").update(`${DEMO_SEED}:${step}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export const workflowBrewery = {
  id: seedRequestId("brewery"), name: "Demo Brewing — Local Workflows", settings: { local_demo_seed: DEMO_SEED },
};
export const originalBrewery = {
  id: seedRequestId("original-brewery"), name: "Demo Brewing", settings: { local_demo_seed: `${DEMO_SEED}:original-login` },
};

/** Only an empty database or a partial run of this seed is safe to populate. */
export function existingSeedBreweries(rows: { id: string; name: string; settings: unknown }[]): Set<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    const expected = [workflowBrewery, originalBrewery].find(b => b.id === row.id);
    const settings = row.settings as Record<string, unknown> | null;
    if (!expected || row.name !== expected.name || settings?.local_demo_seed !== expected.settings.local_demo_seed) {
      throw new Error("Refusing to seed demo data: local dev contains a non-demo brewery. Use a separate, empty dev database.");
    }
    ids.add(row.id);
  }
  return ids;
}

/** Never adopt an unrelated account or silently change its demo role. */
export function assertSeedUserOwnership(user: { app_metadata: Record<string, unknown> }, seed: string, role: string): void {
  if (user.app_metadata.local_demo_seed !== seed) throw new Error("Existing account is not owned by this local demo seed");
  if (user.app_metadata.local_demo_role !== role) throw new Error("Existing demo account has a different role");
}

/** Find the dev seed's auth user by email, paging through GoTrue's listUsers (50 per page by default). */
type ListUsers<U> = (params: { page: number; perPage: number }) => Promise<{ data: { users: U[]; nextPage?: number | null }; error: Error | null }>;

export async function findUserByEmail<U extends { email?: string }>(admin: { listUsers: ListUsers<U> }, email: string): Promise<U | undefined> {
  for (let page: number | null = 1; page !== null;) {
    const { data, error } = await admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const found = data.users.find((u) => u.email === email);
    if (found) return found;
    page = data.nextPage ?? null;
  }
  return undefined;
}
