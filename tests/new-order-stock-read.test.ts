// tests/new-order-stock-read.test.ts — New order drawn by the real query client: a stock read that fails,
// or has not loaded yet, must not take the form or its page feedback away. Only the network is faked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IsRestoringProvider, onlineManager } from "@tanstack/react-query";
import type * as QueryCache from "@/lib/commands/query-cache";

const h = vi.hoisted(() => ({ client: null as unknown }));
// The provider makes its own client; hand it the one each test has filled.
vi.mock("@/lib/commands/query-cache", async original => ({ ...await original<typeof QueryCache>(), createQueryClient: () => h.client }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
import { NewOrderClient } from "@/app/(app)/orders/new/new-order-client";
import { CommandQueryProvider } from "@/components/mgr/query-provider";
import { BreweryProvider } from "@/lib/brewery-provider";
import { orderDraftKey, writeOrderDraft } from "@/lib/mgr/order-draft";
const { commandQueryOptions, createQueryClient } = await vi.importActual<typeof QueryCache>("@/lib/commands/query-cache");

const scope = { actorId: "actor", breweryId: "brewery", roles: ["sales"] };
const READS = {
  list_customers: [{ includeShipTos: true }, []],
  list_locations: [{}, [{ id: "warehouse", name: "Warehouse" }]],
  list_skus: [{ active: true }, [{ id: "keg", name: "Keg", brands: { name: "Pils", alias: null }, formats: { name: "Keg", package_type: "keg" } }]],
  get_brewery: [{}, { portal_fulfillment_location_id: null, fractional_order_quantities: false }],
  get_atp: [{}, [{ sku_id: "keg", qty: 4 }]],
} as const;
type Read = keyof typeof READS;
let client: ReturnType<typeof createQueryClient>;

/** Runs one of the page's reads now: answered with its rows, or refused with `status`. */
async function read(name: Read, status = 200) {
  const [input, data] = READS[name];
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(status === 200 ? { ok: true, data } : { ok: false, error: { message: `${name} refused` } }), { status }));
  await client.fetchQuery({ ...commandQueryOptions(scope, name, input), staleTime: 0, retry: false }).catch(() => undefined);
}
/** The page with a beer already on line 1. At rest it shows what the last reads left, as between polls;
 *  otherwise reads that are due start with the draw. */
function draw(atRest: boolean): string {
  const page: ReactNode = createElement(BreweryProvider, { id: "brewery", actorId: "actor" },
    createElement(CommandQueryProvider, { scope }, createElement(NewOrderClient, { timeZone: "UTC" })));
  return renderToStaticMarkup(createElement(IsRestoringProvider, { value: atRest }, page));
}

beforeEach(async () => {
  h.client = client = createQueryClient();
  // A 401 sends the browser to the sign-in page before it throws.
  vi.stubGlobal("location", { origin: "http://localhost", pathname: "/orders/new", search: "", assign: vi.fn() });
  const tab = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => tab.get(k) ?? null, setItem: (k: string, v: string) => { tab.set(k, v); }, removeItem: (k: string) => { tab.delete(k); } });
  writeOrderDraft(sessionStorage, orderDraftKey(scope), { order: {
    kind: "wholesale", customerId: "", shipToId: "", fromLocationId: "warehouse", toLocationId: "", requestedShipDate: "",
    poNumber: "", pickup: false, lines: [{ skuId: "keg", qty: "3" }], note: "",
  } });
  for (const name of ["list_customers", "list_locations", "list_skus", "get_brewery"] as const) await read(name);
});
afterEach(() => { client.clear(); vi.unstubAllGlobals(); onlineManager.setOnline(true); });

describe("a refused read on an open New order", () => {
  it("keeps the form and the last stock count when stock answers 409", async () => {
    await read("get_atp");
    await read("get_atp", 409);
    const html = draw(true);
    expect(html).toContain("4 available across all locations");
    expect(html).toContain("Save draft");
    expect(html).toMatch(/Showing last-known data\. get_atp refused[\s\S]*Try again/);
  });
  it("keeps the form without a count when stock has only ever answered 409", async () => {
    await read("get_atp", 409);
    const html = draw(true);
    expect(html).toContain("Save draft");
    expect(html).not.toContain("available across all locations");
  });
  it.each([
    ["get_atp", 401, "session expired"], ["get_atp", 403, "get_atp refused"],
    ["list_customers", 409, "list_customers refused"], ["list_skus", 409, "list_skus refused"],
  ] as const)("still leaves %s answering %i to the error page", async (name, status, message) => {
    await read("get_atp");
    await read(name, status);
    expect(() => draw(true)).toThrow(message);
  });
});

describe("page feedback before stock has ever loaded", () => {
  it("says Updating while stock is read again", async () => {
    await read("get_atp", 500);
    expect(draw(false)).toContain("Updating…");
  });
  it("says the form shows last-known data when another list fails to refresh", async () => {
    await read("list_customers", 500);
    expect(draw(true)).toContain("Showing last-known data. list_customers refused");
  });
  it("says the form shows last-known data when the connection drops", async () => {
    onlineManager.setOnline(false);
    expect(draw(false)).toContain("Waiting for connection. Showing last-known data.");
  });
});
