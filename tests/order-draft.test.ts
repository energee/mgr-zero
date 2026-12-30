// tests/order-draft.test.ts — an order typed into New order is kept in the tab
// until it is saved, and comes back only with choices that are still offered.
import { beforeEach, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { orderDraftKey, readOrderDraft, writeOrderDraft, type OrderDraft } from "@/lib/mgr/order-draft";
import { BreweryProvider } from "@/lib/brewery-provider";
import { beginRecovery, finishRecovery } from "@/lib/commands/recovery";
import { command } from "@/lib/commands/client";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/mgr/query-provider", () => ({ useCommandQuery: () => ({ data: [{ id: "keg", name: "Keg", brands: { name: "Pils", alias: null }, formats: { name: "Keg" } }] }) }));
import { OrderForm } from "@/app/(app)/orders/order-form";

const actor = { actorId: "actor", breweryId: "brewery" };
const key = "mgr:new-order:actor:brewery";
const typed: OrderDraft = {
  kind: "wholesale", customerId: "buyer", shipToId: "dock", fromLocationId: "warehouse", toLocationId: "", requestedShipDate: "2027-01-08",
  poNumber: "PO-7", pickup: true, lines: [{ skuId: "keg", qty: "12" }, { skuId: "old", qty: "" }], note: "Back door",
};
const customers = [
  { id: "buyer", name: "Buyer", sale_channel_id: "channel", sale_channels: { name: "Wholesale" }, shipTos: [{ id: "dock", label: "Dock" }, { id: "door", label: "Door", is_default: true }] },
  { id: "other", name: "Other Buyer", sale_channel_id: "channel", sale_channels: { name: "Wholesale" }, shipTos: [] },
];
const locations = [{ id: "warehouse", name: "Warehouse", kind: "warehouse" as const }, { id: "bar", name: "Bar", kind: "taproom" as const }];

let tab: Map<string, string>;
beforeEach(() => {
  tab = new Map();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => { tab.set(k, v); }, removeItem: (k: string) => { tab.delete(k); } });
  return () => { vi.unstubAllGlobals(); };
});
const read = (options: Partial<Parameters<typeof readOrderDraft>[1]> = {}) => readOrderDraft(sessionStorage.getItem(key), { customers, locations, ...options })?.order ?? null;
const open = (linkedCustomerId?: string) => renderToStaticMarkup(createElement(BreweryProvider, { id: "brewery", actorId: "actor" },
  createElement(OrderForm, { customers, locations, fractional: false, skus: [{ id: "keg", label: "Pils · Keg", whole: "kegs" }], timeZone: "UTC", linkedCustomerId })));

it("gives back every field, private to this person and brewery", () => {
  expect(orderDraftKey(actor)).toBe(key);
  expect(read()).toBeNull();
  writeOrderDraft(sessionStorage, key, { order: typed });
  expect(read()).toEqual(typed);
});

it("drops a customer, ship-to or location no longer offered, and keeps the lines", () => {
  writeOrderDraft(sessionStorage, key, { order: { ...typed, toLocationId: "closed" } });
  // A lost ship-to is asked for again, never swapped for the customer's default.
  expect(read({ customers: [{ id: "buyer", shipTos: [{ id: "door" }] }] })).toEqual({ ...typed, shipToId: "" });
  expect(read({ customers: [], locations: [] })).toEqual({ ...typed, customerId: "", shipToId: "", fromLocationId: "" });
});

it("keeps an order through adding a missing ship-to without replacing typed entries or choosing an address silently", () => {
  const order = { ...typed, customerId: "other", shipToId: "" };
  writeOrderDraft(sessionStorage, key, { order, linkedCustomerId: "other" });
  expect(read({ linkedCustomerId: "other", customers: [{ id: "other", shipTos: [{ id: "new-dock" }] }] })).toEqual(order);
});

it("links a missing ship-to to the restored customer, keeping its order entries", () => {
  writeOrderDraft(sessionStorage, key, { order: { ...typed, customerId: "other", shipToId: "" } });
  const html = open();
  expect(html).toContain("No ship-tos yet.");
  expect(html).toMatch(/href="\/customers\?customer=other"[^>]*>Add a ship-to/);
  expect(html).toContain('value="PO-7"');
});

it("starts a new order for another customer's link, but survives a reload of the link it was typed under", () => {
  writeOrderDraft(sessionStorage, key, { order: typed, linkedCustomerId: "other" });
  expect(read({ linkedCustomerId: "third" })).toBeNull();
  expect(read({ linkedCustomerId: "buyer" })).toEqual(typed);
  expect(read({ linkedCustomerId: "other" })).toEqual(typed);
});

it("New order opens on the kept order, says so and offers a fresh start", () => {
  expect(open()).not.toContain("Start over");
  writeOrderDraft(sessionStorage, key, { order: typed });
  const html = open();
  expect(html).toContain("Restored the order you had not saved");
  expect(html).toContain("Start over");
  for (const value of ["PO-7", "Back door", "12"]) expect(html).toContain(`value="${value}"`);
  // The SKU check that already guards the form also covers a restored line.
  expect(html).toContain("This SKU is unavailable for this order");
});

it("says when the kept order cannot be read, and opens a blank form", () => {
  tab.set(key, "not-json");
  const html = open();
  expect(html).toMatch(/role="alert"[\s\S]*The order you had not saved could not be restored/);
  expect(html).not.toContain("Start over");
});

it("brings back an order sent without an answer until its request is settled, then starts blank", () => {
  // Saving it again unchanged resumes the same request, so it cannot be saved twice.
  const input = { customerId: "buyer" };
  writeOrderDraft(sessionStorage, key, { order: typed, sent: JSON.stringify(input) });
  const { attempt } = beginRecovery(sessionStorage, actor, "/orders/new", "create_order", input);
  const html = open();
  // True whether the request is pending, discarded, or the order has been changed since.
  expect(html).toContain("This order was sent, but no answer came back, so it may be saved already. Check Orders before you save it again.");
  expect(html).toContain('value="PO-7"');
  // It may be saved by now, so the notice must not say that it is not.
  expect(html).not.toContain("had not saved");
  finishRecovery(sessionStorage, attempt);
  expect(open()).not.toContain('value="PO-7"');
  expect(tab.has(key)).toBe(false);
});

it("never drops an order that was not sent, whatever happens to an earlier one", () => {
  writeOrderDraft(sessionStorage, key, { order: typed });
  const { attempt } = beginRecovery(sessionStorage, actor, "/orders/new", "create_order", { customerId: "other" });
  expect(open()).toContain("Restored the order");
  finishRecovery(sessionStorage, attempt);
  expect(open()).toContain("Restored the order");
});

it.each([
  ["/orders/new", "?customerId=buyer", "/login?error=expired&next=%2Forders%2Fnew%3FcustomerId%3Dbuyer"],
  ["/portal/cart", "", "/portal/login?error=expired&next=%2Fportal%2Fcart"],
])("an ended session at %s signs in and comes back", async (pathname, search, destination) => {
  const assign = vi.fn();
  vi.stubGlobal("location", { origin: "https://mgr.test", pathname, search, assign });
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 401 }));
  await expect(command("brewery", "list_customers", {})).rejects.toMatchObject({ status: 401 });
  expect(assign).toHaveBeenCalledWith(`https://mgr.test${destination}`);
});
