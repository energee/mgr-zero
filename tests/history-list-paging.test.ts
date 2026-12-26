// tests/history-list-paging.test.ts — the Transfers, Packaging, Pick sheet,
// Batches, Material lots and compliance registry lists return every row past
// PostgREST's 1000-row cap (#759). Pure:
// only the transport is a stub (tests/capped-db.ts), capped at 1000 rows per
// response the way max_rows is; the registered commands, their filters and
// paging are real. Every row shares one date, so only the `id` tiebreak keeps
// the pages from overlapping or skipping rows.
import { describe, expect, it } from "vitest";
import { runCommand, type Ctx } from "@/lib/commands/registry";
import "@/lib/commands/all";
import { cappedDb, type PageRead, type Row } from "./capped-db";

const breweryId = "brewery";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);

const context = (tables: Record<string, Row[]>, role: Ctx["roles"][number]): Ctx =>
  ({ db: cappedDb(tables), userId: "staff", breweryId, roles: [role] }) as Ctx;

const many = (make: (n: number) => Row): Row[] => Array.from({ length: 1001 }, (_, n) => ({ brewery_id: breweryId, ...make(n) }));

/** Exactly the 1001 rows numbered 0..1000, each once. */
const expectAllOnce = (listed: Row[]) => {
  expect(listed).toHaveLength(1001);
  expect(new Set(listed.map(row => row.id))).toEqual(new Set(Array.from({ length: 1001 }, (_, n) => id(n))));
};

describe("history lists page past 1000 rows (#759)", () => {
  it("list_stock_transfers returns every transfer, ties included", async () => {
    const transfers = many(n => ({ id: id(n), status: "draft", created_at: `${day(0)}T00:00:00Z`, stock_transfer_lines: [] }));
    expectAllOnce(await runCommand("list_stock_transfers", {}, context({ stock_transfers: transfers }, "warehouse")) as Row[]);
  });

  it("list_packaging_runs returns every run with its brand, ties included", async () => {
    const runs = many(n => ({ id: id(n), run_no: n, brand_id: id(0), occupancy_id: null, planned_on: day(0), closed_at: null, cancelled_at: null }));
    const listed = await runCommand("list_packaging_runs", {}, context({
      packaging_runs: runs, brands: [{ id: id(0), name: "Pils", brewery_id: breweryId, label_material_id: null }],
    }, "warehouse")) as Row[];
    expectAllOnce(listed);
    expect(listed[0]).toMatchObject({ brand_name: "Pils" });
  });

  it("keeps all material shortages even when one run has more than 1000 materials", async () => {
    const runs = [{ brewery_id: breweryId, id: id(0), brand_id: id(0), occupancy_id: null, planned_on: day(0), closed_at: null, cancelled_at: null }];
    const requirements = many(n => ({ run_id: id(0), material_id: id(n), short: n + 1 }));
    const materials = many(n => ({ id: id(n), name: `Material ${n}`, base_uom: "each" }));
    const listed = await runCommand("list_packaging_runs", {}, context({
      packaging_runs: runs, packaging_run_requirements: requirements, materials,
    }, "warehouse")) as { shortages: { name: string; short: number; unit: string }[] }[];
    expect(listed[0].shortages).toEqual(materials.map((row, n) => ({ name: row.name, short: n + 1, unit: "each" })));
  });

  it("reads packaging tanks once and retains readiness and unfinished sources past 1000 rows", async () => {
    const occupied = many(n => ({
      occupancy_id: id(n), vessel_id: id(n), batch_id: id(n), started_at: day(0), ended_at: null, bbl: 0.1,
      outgoing: n === 1000 ? [{ id: id(1) }] : [],
    }));
    const vessels = many(n => ({ id: id(n), name: `Tank ${n}`, kind: n === 1000 ? "fermenter" : "brite" }));
    const batches = many(n => ({ id: id(n), batch_no: n, intended_brand_id: null }));
    const runs = many(n => ({ id: id(n), occupancy_id: n === 1000 ? id(998) : id(0), closed_at: null, cancelled_at: null }));
    const reads: PageRead[] = [];
    const ctx = { db: cappedDb({ occupancy_volumes: occupied, vessels, batches, packaging_runs: runs }, { reads }), breweryId, userId: "staff", roles: ["warehouse"] } as Ctx;
    const tanks = await runCommand("get_packaging_tanks", {}, ctx) as { occupancies: Row[]; ready: Row[]; planned: Row[] };
    expect(tanks.occupancies).toHaveLength(1001);
    expect(tanks.occupancies[1000]).toMatchObject({ vessel_name: "Tank 1000", batch_no: 1000, has_transfer_out: true });
    expect(tanks.occupancies.filter(row => row.has_transfer_out)).toHaveLength(1);
    expect(tanks.planned).toHaveLength(1001);
    expect(tanks.ready.map(row => row.occupancy_id)).toEqual(Array.from({ length: 999 }, (_, n) => id(n + 1)).filter(value => value !== id(998)));
    expect(reads.filter(read => read.table === "occupancy_volumes")).toHaveLength(3);
  });

  it("daily_pick_sheet without a date returns every confirmed and picked order", async () => {
    const orders = many(n => ({ id: id(n), status: n % 2 ? "picked" : "confirmed", requested_ship_date: day(0), order_lines: [] }));
    orders.push({ brewery_id: breweryId, id: id(5000), status: "shipped", requested_ship_date: day(0), order_lines: [] });
    expectAllOnce(await runCommand("daily_pick_sheet", {}, context({ orders }, "warehouse")) as Row[]);
  });

  it("daily_pick_sheet with a date returns every order on that date and none from another", async () => {
    const orders = many(n => ({ id: id(n), status: "confirmed", requested_ship_date: day(5), order_lines: [] }));
    orders.push({ brewery_id: breweryId, id: id(5000), status: "confirmed", requested_ship_date: day(6), order_lines: [] });
    expectAllOnce(await runCommand("daily_pick_sheet", { date: day(5) }, context({ orders }, "warehouse")) as Row[]);
  });

  it("list_batches returns every batch, ties included", async () => {
    const batches = many(n => ({ id: id(n), planned_on: day(0), brewed_on: null, closed_at: null, cancelled_at: null, intended_brand_id: null, recipe_version_id: null }));
    expectAllOnce(await runCommand("list_batches", {}, context({ batches }, "brewer")) as Row[]);
  });

  it("list_batches({ open: true }) returns every brewed open batch and no closed or unbrewed one", async () => {
    const batches = many(n => ({ id: id(n), planned_on: day(0), brewed_on: day(0), closed_at: null, cancelled_at: null, intended_brand_id: null, recipe_version_id: null }));
    batches.push(
      { brewery_id: breweryId, id: id(5000), planned_on: day(0), brewed_on: day(0), closed_at: `${day(1)}T00:00:00Z`, cancelled_at: null, intended_brand_id: null, recipe_version_id: null },
      { brewery_id: breweryId, id: id(5001), planned_on: day(0), brewed_on: null, closed_at: null, cancelled_at: null, intended_brand_id: null, recipe_version_id: null },
    );
    expectAllOnce(await runCommand("list_batches", { open: true }, context({ batches }, "brewer")) as Row[]);
  });

  it("list_material_lots returns every lot on hand with its own code, ties included", async () => {
    const onHand = many(n => ({ material_id: id(0), lot_id: id(n), received_on: day(0), qty: 1 }));
    const lots = many(n => ({ id: id(n), material_id: id(0), lot_code: `LOT-${n}`, crop_year: null }));
    const listed = await runCommand("list_material_lots", {}, context({ material_lot_on_hand: onHand, material_lots: lots }, "brewer")) as { lot_id: string; lot_code: string }[];
    expectAllOnce(listed.map(row => ({ id: row.lot_id })));
    expect(listed.find(row => row.lot_id === id(1000))?.lot_code).toBe("LOT-1000");
  });

  it("get_compliance_registry returns every brand, approval and state registration", async () => {
    const brands = many(n => ({ id: id(n), name: "Pils" }));
    const approvals = many(n => ({ id: id(n), brand_id: id(0), kind: "cola" }));
    const registrations = many(n => ({ id: id(n), brand_id: id(1000), state: "PA" }));
    const registry = await runCommand("get_compliance_registry", {}, context({
      brands, brand_approvals: approvals, state_registrations: registrations, brewery_state_licenses: [],
    }, "admin")) as { brands: { id: string; approvals: Row[]; registrations: Row[] }[] };
    expectAllOnce(registry.brands);
    expectAllOnce(registry.brands.flatMap(brand => brand.approvals));
    expectAllOnce(registry.brands.flatMap(brand => brand.registrations));
  });
});
