// tests/inventory-detail-page.test.ts — a SKU page's action on an entry a taproom count made, by role.
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { INVENTORY_DETAIL } from "./fixtures/inventory-detail";
import type * as ContextModule from "@/lib/commands/context";

const state = vi.hoisted(() => ({ roles: [] as string[], rows: [] as unknown[] }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", timeZone: "UTC", roles: state.roles }) }));
vi.mock("@/lib/commands/context", async original => ({ ...await original<typeof ContextModule>(), buildContext: async () => ({ roles: state.roles }) }));
vi.mock("@/lib/mgr/page-query", () => ({
  requirePagePermission: () => {},
  runPageQuery: async (name: string) => ({
    get_inventory_sku: { id: "sku", name: "Pils case", active: true }, get_on_hand: [], get_atp: [],
    list_movements: { rows: state.rows, total: state.rows.length, page: 1, limit: 50 },
  })[name],
}));
import InventoryDetailPage from "@/app/(app)/inventory/[id]/page";

const counted = { ...INVENTORY_DETAIL.movements[0], type: "depletion", ref: "count", ref_kind: "count", ref_label: "Count Dec 1, 2026", location_id: "taproom", locations: { name: "Taproom", uses: ["taproom"] } };
const page = async (row: object) => {
  state.rows = [row];
  return renderToStaticMarkup(await InventoryDetailPage({ params: Promise.resolve({ id: "sku" }), searchParams: Promise.resolve({}) }));
};
beforeEach(() => { state.roles = ["admin"]; });

it.each(["admin", "warehouse"])("sends a %s to the saved count, where it can be corrected", async role => {
  state.roles = [role];
  expect(await page(counted)).toMatch(/<a[^>]*href="\/taproom\?location=taproom&amp;count=count#saved-count"[^>]*>Open count</);
});

it("tells a role without Weekly count that it cannot be reversed here", async () => {
  state.roles = ["sales"];
  const html = await page(counted);
  expect(html).toContain("Not reversible here");
  expect(html).not.toContain("/taproom");
});

it("offers no count once the location is no longer a taproom, where Weekly count would refuse it", async () => {
  const html = await page({ ...counted, locations: { name: "Taproom", uses: ["storage"] } });
  expect(html).toContain("Not reversible here");
  expect(html).not.toContain("/taproom");
});

it("still opens the correction first once the count was corrected", async () => {
  const html = await page({ ...counted, reversed_by: "correction" });
  expect(html).toContain(">Open correction<");
  expect(html).not.toContain(">Open count<");
});
