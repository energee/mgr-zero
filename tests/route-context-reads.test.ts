// tests/route-context-reads.test.ts — a staff /api/command request resolves its
// roles from the one brewery_users row it needs, without the staff_brewery
// projection (name, timezone) that only page layouts print (#759). Pure: the
// Supabase client is a stub that records which tables and filters each request
// reads, applies `eq`, and rejects a malformed uuid with 22P02 as Postgres does.
// The last block sends requests through POST /api/command itself, to pin when
// the rate-limit check starts and which refusal the caller is told.
import { beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => [] as { table: string; eq: [string, unknown][] }[]);
const scopes = vi.hoisted(() => [] as Record<string, string>[]);
const selection = vi.hoisted(() => ({ customerId: undefined as string | undefined }));
// Tables whose reads never settle, to prove another read does not wait on them.
const hanging = vi.hoisted(() => new Set<string>());
// What POST /api/command meets: the RPCs it calls, the rate limit's answer, and whether a session exists.
const rpcs = vi.hoisted(() => [] as string[]);
const caller = vi.hoisted(() => ({ signedIn: true, admitted: true }));
const BREWERY = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";
const OTHER_BREWERY = "00000000-0000-4000-8000-000000000003";
const CUSTOMER = "00000000-0000-4000-8000-000000000004";
const OTHER_CUSTOMER = "00000000-0000-4000-8000-000000000005";

vi.mock("@/lib/portal", () => ({ pickedCustomerId: async () => selection.customerId }));

vi.mock("@/lib/supabase/server", () => ({
  createServerClient: async (headers?: Record<string, string>) => {
    if (headers) scopes.push(headers);
    const tables: Record<string, Record<string, unknown>[]> = {
      brewery_users: [
        { user_id: USER, brewery_id: BREWERY, roles: ["admin", "sales"] },
        { user_id: USER, brewery_id: OTHER_BREWERY, roles: ["sales", "brewer"] },
      ],
      staff_brewery: [{ id: BREWERY, name: "Brewery", timezone: "America/New_York" }, { id: OTHER_BREWERY, name: "Other", timezone: "America/New_York" }],
      portal_customers: [
        { id: CUSTOMER, brewery_id: BREWERY, name: "Buyer" },
        { id: OTHER_CUSTOMER, brewery_id: BREWERY, name: "Other buyer" },
      ],
      portal_brewery: [{ id: BREWERY, name: "Brewery", timezone: "America/New_York" }],
    };
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    return {
      auth: { getClaims: async () => caller.signedIn ? { data: { claims: { sub: USER } }, error: null } : { data: null, error: new Error("no session") } },
      rpc(name: string) {
        rpcs.push(name);
        return Promise.resolve({ data: [{ allowed: caller.admitted, retry_after: caller.admitted ? 0 : 30 }], error: null });
      },
      from(table: string) {
        const read = { table, eq: [] as [string, unknown][] };
        reads.push(read);
        let rows = [...(tables[table] ?? [])];
        let error: { message: string; code: string } | null = null;
        const query = {
          select: () => query, in: () => query, order: () => query, limit: () => query, range: () => query, returns: () => query,
          eq(column: string, value: unknown) {
            read.eq.push([column, value]);
            if (column.endsWith("_id") && !uuid.test(String(value))) error = { message: "invalid input syntax for type uuid", code: "22P02" };
            rows = rows.filter(row => row[column] === value);
            return query;
          },
          maybeSingle: () => hanging.has(table) ? new Promise(() => {}) : Promise.resolve({ data: error ? null : rows[0] ?? null, error }),
          then: (resolve: (value: { data: unknown[] | null; count: number; error: typeof error }) => unknown) =>
            hanging.has(table) ? new Promise(() => {}) : Promise.resolve(resolve({ data: error ? null : rows, count: rows.length, error })),
        };
        return query;
      },
    };
  },
}));

import { createRequestAuthContext } from "@/lib/auth/request-context";
import { buildRouteContext, ctxForBearer } from "@/lib/commands/context";
import { POST } from "@/app/api/command/route";

beforeEach(() => {
  reads.length = 0; scopes.length = 0; rpcs.length = 0; selection.customerId = undefined; hanging.clear();
  caller.signedIn = true; caller.admitted = true;
});

describe("command route context (#759)", () => {
  it("reads all the caller's roles at this brewery without the staff_brewery projection", async () => {
    expect(await buildRouteContext(OTHER_BREWERY)).toMatchObject({ breweryId: OTHER_BREWERY, roles: ["sales", "brewer"] });
    expect(reads.map(read => read.table)).toEqual(["brewery_users"]);
    expect(reads[0].eq).toEqual(expect.arrayContaining([["user_id", USER], ["brewery_id", OTHER_BREWERY]]));
    expect(scopes).toEqual([{ "x-mgr-actor-id": USER, "x-mgr-brewery-id": OTHER_BREWERY }]);
  });

  // staff_brewery and portal_brewery already return only the caller's
  // breweries, so a layout's two membership reads cost one round trip, not two.
  it("reads staff_brewery without waiting for brewery_users", async () => {
    hanging.add("brewery_users");
    void createRequestAuthContext().getStaffMemberships();
    await vi.waitFor(() => expect(reads.map(read => read.table)).toEqual(["brewery_users", "staff_brewery"]));
  });

  it("reads portal_brewery without waiting for portal_customers", async () => {
    hanging.add("portal_customers");
    void createRequestAuthContext().getCustomerMemberships();
    await vi.waitFor(() => expect(reads.map(read => read.table)).toEqual(["portal_customers", "portal_brewery"]));
  });

  it("reuses memberships a page already loaded instead of reading roles again", async () => {
    const request = createRequestAuthContext();
    expect(await request.getStaffMemberships()).toEqual(expect.arrayContaining([
      expect.objectContaining({ breweryId: BREWERY, roles: ["admin", "sales"] }),
    ]));
    reads.length = 0;
    expect(await request.getStaffRoles(BREWERY)).toEqual(["admin", "sales"]);
    expect(reads).toEqual([]);
  });

  it("uses the same roles lookup for bearer contexts", async () => {
    const request = createRequestAuthContext();
    expect(await ctxForBearer(await request.getSupabaseClient(), USER, OTHER_BREWERY))
      .toMatchObject({ roles: ["sales", "brewer"] });
    expect(reads.map(read => read.table)).toEqual(["brewery_users"]);
  });

  it("selects only customer roles and customer scope for an explicit portal request by staff", async () => {
    const expected = { actorId: USER, breweryId: BREWERY, customerId: CUSTOMER };
    expect(await buildRouteContext(BREWERY, expected)).toMatchObject({ roles: ["customer"], customerId: CUSTOMER });
    expect(reads.map(read => read.table)).toEqual(["portal_customers", "portal_brewery"]);
    expect(scopes).toEqual([{ "x-mgr-actor-id": USER, "x-mgr-brewery-id": BREWERY, "x-mgr-customer-id": CUSTOMER }]);
  });

  it("rejects a changed actor before creating a scoped cookie client", async () => {
    await expect(buildRouteContext(BREWERY, { actorId: CUSTOMER, breweryId: BREWERY }))
      .rejects.toMatchObject({ status: 409, code: "context_changed" });
    expect(scopes).toEqual([]);
  });

  it("rejects a switched portal account rather than using the actor's staff roles", async () => {
    selection.customerId = OTHER_CUSTOMER;
    await expect(buildRouteContext(BREWERY, { actorId: USER, breweryId: BREWERY, customerId: CUSTOMER }))
      .rejects.toMatchObject({ status: 409, code: "context_changed" });
    expect(reads.map(read => read.table)).toEqual(["portal_customers", "portal_brewery"]);
    expect(scopes).toEqual([]);
  });

  it("ignores a picked account the buyer does not have, as the portal pages do", async () => {
    selection.customerId = "00000000-0000-4000-8000-000000000008";
    expect(await buildRouteContext(BREWERY, { actorId: USER, breweryId: BREWERY, customerId: CUSTOMER }))
      .toMatchObject({ roles: ["customer"], customerId: CUSTOMER });
    expect(reads.map(read => read.table)).toEqual(["portal_customers", "portal_brewery"]);
  });

  it("still refuses an expected account the buyer does not have", async () => {
    const stranger = "00000000-0000-4000-8000-000000000008";
    selection.customerId = stranger;
    await expect(buildRouteContext(BREWERY, { actorId: USER, breweryId: BREWERY, customerId: stranger }))
      .rejects.toMatchObject({ status: 403, code: "not_member" });
    expect(scopes).toEqual([]);
  });

  it("keeps the pre-tenant context role-free and without a tenant scope", async () => {
    expect(await buildRouteContext()).toMatchObject({ breweryId: null, roles: [] });
    expect(scopes).toEqual([{ "x-mgr-actor-id": USER }]);
    expect(reads).toEqual([]);
  });

  it("treats a non-UUID breweryId as not-a-member before any read, never a 500", async () => {
    await expect(buildRouteContext("not-a-uuid")).rejects.toMatchObject({ status: 403, code: "not_member" });
    expect(reads).toEqual([]);
  });
});

// docs/plans/hosted-latency.md, second pass: the rate-limit check and the
// membership read do not need each other's answer, so one wait covers both.
describe("POST /api/command rate-limit check", () => {
  const STRANGER_BREWERY = "00000000-0000-4000-8000-000000000009";
  const post = (breweryId: string, input: object = {}) => POST(new Request("http://localhost/api/command", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ breweryId, name: "list_brands", input }),
  }));

  it("starts without waiting for the membership read", async () => {
    hanging.add("brewery_users");
    void post(BREWERY);
    await vi.waitFor(() => expect(rpcs).toEqual(["consume_command_admission"]));
  });

  it("lets MGR's own pages send a field the operation does not take", async () => {
    expect((await post(BREWERY, { formOnly: true })).status).toBe(200);
  });

  // The membership refusal is what the caller was told before, so it still
  // wins. The request now counts against their limit, which it did not before.
  it("tells a non-member 403 even when the rate limit refuses too, and counts the request", async () => {
    caller.admitted = false;
    const response = await post(STRANGER_BREWERY);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ ok: false, error: { code: "not_member" } });
    expect(rpcs).toEqual(["consume_command_admission"]);
  });

  it("tells a member 429 when only the rate limit refuses", async () => {
    caller.admitted = false;
    const response = await post(BREWERY);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("30");
  });

  it("spends no read and no rate-limit slot on a request with no session", async () => {
    caller.signedIn = false;
    expect((await post(BREWERY)).status).toBe(401);
    expect(reads).toEqual([]);
    expect(rpcs).toEqual([]);
  });
});
