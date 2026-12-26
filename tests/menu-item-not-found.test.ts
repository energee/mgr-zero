// tests/menu-item-not-found.test.ts — a stale menu item link renders the
// not-found route, not the error boundary or a blank page (#425).
import { beforeEach, describe, expect, it, vi } from "vitest";
import PosItemPage, { generateMetadata } from "@/app/(app)/menu/item/[formatId]/page";
import type * as ContextModule from "@/lib/commands/context";
import type { Ctx } from "@/lib/commands/registry";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

const FORMAT = "00000000-0000-4000-8000-000000000000";

function ctxRaising(message: string): Ctx {
  const db = { rpc: () => Promise.resolve({ data: null, error: { code: "P0001", message } }) };
  return { db, userId: FORMAT, breweryId: FORMAT, roles: ["warehouse"] } as unknown as Ctx;
}

describe("get_pos_menu_item on a stale link", () => {
  for (const message of ["Menu item not found", "Menu is not configured"]) {
    it(`"${message}" is 404 not_found`, async () => {
      await expect(runCommand("get_pos_menu_item", { posLocationId: "L1", formatId: FORMAT, brandId: FORMAT }, ctxRaising(message)))
        .rejects.toMatchObject({ status: 404, code: "not_found", message });
    });
  }

  it("other domain errors keep their 400", async () => {
    await expect(runCommand("get_pos_menu_item", { posLocationId: "L1", formatId: FORMAT, brandId: FORMAT }, ctxRaising("something else")))
      .rejects.toMatchObject({ status: 400, code: "bad_request" });
  });
});

const query = vi.hoisted(() => vi.fn<(name: string) => Promise<unknown>>());
vi.mock("@/lib/mgr/page-query", () => ({ runPageQuery: query }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: FORMAT }) }));
vi.mock("@/lib/commands/context", async original => ({
  ...await original<typeof ContextModule>(),
  buildContext: async () => ({ breweryId: FORMAT }),
}));

function pageProps(location?: string) {
  return { params: Promise.resolve({ formatId: FORMAT }), searchParams: Promise.resolve({ brand: FORMAT, location }) };
}

describe("menu item page", () => {
  beforeEach(() => {
    query.mockReset().mockImplementation(async name => name === "list_pos_locations" ? [
      { externalLocationId: "UNMAPPED", mgrLocationId: null },
      { externalLocationId: "L1", mgrLocationId: FORMAT },
      { externalLocationId: "L2", mgrLocationId: FORMAT },
    ] : { brandId: FORMAT, formatId: FORMAT, brand: "Pils", format: "Pint", sources: [], ounces: 16,
      formatPriceCents: 700, priceCents: 650, priceOverrideCents: 650, available: true });
  });
  for (const location of ["STALE", "UNMAPPED", ""]) {
    it(`refuses explicit location ${JSON.stringify(location)} before reading an item elsewhere`, async () => {
      for (const render of [PosItemPage, generateMetadata]) {
        await expect(render(pageProps(location))).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
      }
      expect(query.mock.calls.every(([name]) => name === "list_pos_locations")).toBe(true);
    });
  }

  for (const [location, expected] of [[undefined, "L1"], ["L2", "L2"]] as const) {
    it(`opens ${expected} when location is ${String(location)}`, async () => {
      const rendered = await PosItemPage(pageProps(location));
      expect(rendered.props.children[1].props).toMatchObject({
        backHref: `/menu?location=${expected}`,
        posLocationId: expected, item: { price: "$7.00", priceCents: 650, override: "6.50", available: true },
      });
      expect(query).toHaveBeenCalledWith("get_pos_menu_item", { posLocationId: expected, formatId: FORMAT, brandId: FORMAT }, { breweryId: FORMAT });
    });
  }

  it("names the tab after the item, as its heading does", async () => {
    expect(await generateMetadata(pageProps())).toEqual({ title: "Pils · Pint" });
  });
});
