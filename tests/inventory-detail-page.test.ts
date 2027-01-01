// tests/inventory-detail-page.test.ts — a SKU page's action on an entry a taproom count made, by role.
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { INVENTORY_DETAIL } from "./fixtures/inventory-detail";
import type * as ContextModule from "@/lib/commands/context";

const state = vi.hoisted(() => ({ roles: [] as string[], rows: [] as unknown[] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => "brewery", useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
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
const page = async (rows: object, searchParams: { page?: string; limit?: string } = {}) => {
  state.rows = Array.isArray(rows) ? rows : [rows];
  return renderToStaticMarkup(await InventoryDetailPage({ params: Promise.resolve({ id: "sku" }), searchParams: Promise.resolve(searchParams) }));
};
beforeEach(() => { state.roles = ["admin"]; });

it("distinguishes simultaneous movements and keeps each action on its own document", async () => {
  const movement = INVENTORY_DETAIL.movements[0];
  const html = await page(["a", "b"].flatMap(id => [
    { ...movement, id },
    { ...movement, id: `original-${id}`, reversed_by: `fix-${id}` },
    { ...movement, id: `fix-${id}`, compensates_id: `original-${id}` },
    { ...counted, id: `count-${id}`, ref: id },
    { ...movement, id: `sale-${id}`, type: "sale_removal", ref: id },
    { ...movement, id: `run-${id}`, type: "production", ref: id, ref_kind: "run", ref_label: `Run ${id}` },
  ]));
  const actions = [...html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/g)].map(([, , attrs, body]) =>
    [body.replace(/<[^>]+>/g, ""), /href="([^"]+)"/.exec(attrs)?.[1]]);
  for (const [id, offset] of [["a", 0], ["b", 6]] as const) {
    const time = "Sep 8, 2026, 12:00 PM";
    expect(actions).toContainEqual([`Reverse movement +1 · Adjustment · Warehouse · ${time} · row ${offset + 1}`, undefined]);
    expect(actions).toContainEqual([`Open correction +1 · Adjustment · Warehouse · ${time} · row ${offset + 2}`, `/inventory/sku?movement=original-${id}`]);
    expect(actions).toContainEqual([`Open original +1 · Correction · Adjustment · Warehouse · ${time} · row ${offset + 3}`, `/inventory/sku?movement=original-${id}`]);
    expect(actions).toContainEqual([`Open count +1 · Depletion · Taproom · ${time} · row ${offset + 4}`, `/taproom?location=taproom&amp;count=${id}#saved-count`]);
    expect(actions).toContainEqual([`Return shipment +1 · Sale removal · Warehouse · ${time} · row ${offset + 5}`, `/orders/${id}`]);
    expect(actions).toContainEqual([`Run ${id} +1 · Production · Warehouse · ${time} · row ${offset + 6}`, `/packaging/${id}`]);
  }
});

it("shows Sales a read-only row for a movement an admin can reverse", async () => {
  const movement = INVENTORY_DETAIL.movements[0];
  expect(await page(movement)).toContain("Reverse movement");
  state.roles = ["sales"];
  const html = await page(movement);
  expect(html).toContain("Read only");
  expect(html).not.toContain("Reverse movement");
});

it("numbers the first reversal on page two after the previous ten movements", async () => {
  const html = await page(INVENTORY_DETAIL.movements[0], { page: "2", limit: "10" });
  expect(html.replace(/<[^>]+>/g, "")).toContain("Reverse movement +1 · Adjustment · Warehouse · Sep 8, 2026, 12:00 PM · row 11");
});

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
