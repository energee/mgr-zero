// The dev seed finds its user past GoTrue's first page of listUsers (#479).
import { expect, it, vi } from "vitest";
import {
  assertSeedUserOwnership, existingSeedBreweries, findUserByEmail, originalBrewery, seedRequestId, workflowBrewery,
} from "@/scripts/seed-dev-user";

const user = (n: number) => ({ id: `id-${n}`, email: `user${n}@test.local` });

function pagedAdmin(total: number, perPageCap = 50) {
  const all = Array.from({ length: total }, (_, n) => user(n));
  return {
    listUsers: vi.fn(async ({ page = 1, perPage = 50 }: { page?: number; perPage?: number } = {}) => {
      const size = Math.min(perPage, perPageCap), users = all.slice((page - 1) * size, page * size);
      return { data: { users, nextPage: page * size < total ? page + 1 : null }, error: null };
    }),
  };
}

it("finds a user beyond the first page", async () => {
  const admin = pagedAdmin(120);
  expect(await findUserByEmail(admin, "user117@test.local")).toEqual(user(117));
  expect(admin.listUsers.mock.calls.length).toBeGreaterThan(1);
});

it("returns undefined after the last page when no user matches", async () => {
  expect(await findUserByEmail(pagedAdmin(120), "dev@mgr.local")).toBeUndefined();
});

it("throws a listUsers error", async () => {
  const admin = { listUsers: vi.fn(async () => ({ data: { users: [], nextPage: null }, error: new Error("boom") })) };
  await expect(findUserByEmail(admin, "dev@mgr.local")).rejects.toThrow("boom");
});

it("permits a fresh demo seed or resuming only its own breweries", () => {
  expect(existingSeedBreweries([]).size).toBe(0);
  expect(existingSeedBreweries([workflowBrewery]).has(originalBrewery.id)).toBe(false);
  expect(existingSeedBreweries([originalBrewery, workflowBrewery])).toEqual(new Set([originalBrewery.id, workflowBrewery.id]));
});

it("refuses non-demo data even alongside both seeded breweries or under a reused seed ID", () => {
  const other = { id: "other", name: "Local copy", settings: {} };
  expect(() => existingSeedBreweries([other])).toThrow(/non-demo brewery/);
  expect(() => existingSeedBreweries([originalBrewery, workflowBrewery, other])).toThrow(/non-demo brewery/);
  expect(() => existingSeedBreweries([{ ...workflowBrewery, settings: {} }])).toThrow(/non-demo brewery/);
  expect(() => existingSeedBreweries([{ ...originalBrewery, name: "Local copy" }])).toThrow(/non-demo brewery/);
});

it("refuses an existing developer identity rather than taking over its password or roles", () => {
  expect(() => assertSeedUserOwnership({ app_metadata: {} }, "demo", "admin")).toThrow(/owned/);
  expect(() => assertSeedUserOwnership({ app_metadata: { local_demo_seed: "other", local_demo_role: "admin" } }, "demo", "admin")).toThrow(/owned/);
  expect(() => assertSeedUserOwnership({ app_metadata: { local_demo_seed: "demo", local_demo_role: "sales" } }, "demo", "admin")).toThrow(/role/);
  expect(() => assertSeedUserOwnership({ app_metadata: { local_demo_seed: "demo", local_demo_role: "admin" } }, "demo", "admin")).not.toThrow();
});

it("replays the same workflow request without sharing an identity with another step", () => {
  expect(seedRequestId("receipt")).toBe(seedRequestId("receipt"));
  expect(seedRequestId("receipt")).not.toBe(seedRequestId("shipment"));
  expect(seedRequestId("receipt")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
