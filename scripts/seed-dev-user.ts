import { createHash } from "node:crypto";

export const DEMO_SEED = "mgr-local-workflows-v1";

/** Stable UUIDs let the database replay completed steps after an interrupted seed. */
export function seedRequestId(step: string): string {
  const hash = createHash("sha256").update(`${DEMO_SEED}:${step}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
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
