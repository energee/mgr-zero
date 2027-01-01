import { beforeEach, expect, it, vi } from "vitest";
const { query, permission, state } = vi.hoisted(() => ({ query: vi.fn(), permission: vi.fn(), state: { roles: ["sales"] } }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", roles: state.roles }) }));
vi.mock("@/lib/commands/context", () => ({ buildContext: async () => ({ breweryId: "brewery" }) }));
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: query, requirePagePermission: permission }));
import NewOrderPage from "@/app/(app)/orders/new/page";
import { NewOrderClient } from "@/app/(app)/orders/new/new-order-client";

beforeEach(() => { query.mockReset(); permission.mockReset(); state.roles = ["sales"]; });

it("guards new-order deep links before loading customer and catalog data", async () => {
  permission.mockImplementation(() => { throw new Error("denied"); });
  await expect(NewOrderPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("denied");
  expect(permission).toHaveBeenCalledWith({ breweryId: "brewery" }, "create_order", "New order");
  expect(query).not.toHaveBeenCalled();
});

it("defers option reads to the cached client after the permission guard", async () => {
  const page = await NewOrderPage({ searchParams: Promise.resolve({}) });
  expect(page.type).toBe(NewOrderClient);
  expect(permission).toHaveBeenCalledWith({ breweryId: "brewery" }, "create_order", "New order");
  expect(query).not.toHaveBeenCalled();
});

it.each([
  [["sales"], false],
  [["admin"], true],
  [["sales", "pricing_manager"], true],
] as const)("derives customer creation access from held roles %j", async (roles, expected) => {
  state.roles = [...roles];
  const page = await NewOrderPage({ searchParams: Promise.resolve({}) });
  expect(page.props.canCreateCustomer).toBe(expected);
});

it("hands a linked customer id to the form, which checks it against the listed customers (#1506)", async () => {
  const page = await NewOrderPage({ searchParams: Promise.resolve({ customerId: "c1" }) });
  expect(page.props.customerId).toBe("c1");
  const repeated = await NewOrderPage({ searchParams: Promise.resolve({ customerId: ["c1", "c2"] }) });
  expect(repeated.props.customerId).toBeUndefined();
});
