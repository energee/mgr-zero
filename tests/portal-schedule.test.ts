// tests/portal-schedule.test.ts — portal_schedule (issue #278, Coming up): a
// buyer sees planned batches of their brewery as brand + expected week and
// whether the brand is on their list, nothing else; batches itself stays
// unreadable to customers.
import { beforeAll, describe, expect, it } from "vitest";
import { admin, asUser, makeBrewery, makeCustomerUser, makeStaff, makeStaffCtx, priceSku, seedCatalog, seedCustomer } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

let custCtx: { db: Awaited<ReturnType<typeof asUser>>; userId: string; breweryId: string; roles: ["customer"]; customerId: string };
let hazy: string, saison: string;

// Dates relative to today so the "upcoming" cut never time-bombs. Weeks start Monday.
const DAY = 86_400_000;
const today = new Date(new Date().toISOString().slice(0, 10));
const monday = new Date(today.getTime() - ((today.getUTCDay() + 6) % 7) * DAY);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const nextWeek = new Date(monday.getTime() + 7 * DAY), inFiveWeeks = new Date(monday.getTime() + 35 * DAY);

async function planBatches(breweryId: string, rows: { id?: string; brand: string | null; plannedOn: string; brewedOn?: string; cancelledAt?: string }[]) {
  const staff = await makeStaff(breweryId, "brewer");
  const { error } = await admin.from("batches").insert(rows.map((r) => ({ id: r.id ?? crypto.randomUUID(), brewery_id: breweryId, intended_brand_id: r.brand, planned_on: r.plannedOn, planned_bbl: 20, brewed_on: r.brewedOn ?? null, cancelled_at: r.cancelledAt ?? null, created_by: staff.id })));
  if (error) throw error;
}

beforeAll(async () => {
  const b = await makeBrewery();
  const hazyCat = await seedCatalog(b.id, { product: "Hazy IPA" });
  hazy = hazyCat.brandId;
  saison = (await seedCatalog(b.id, { product: "Saison" })).brandId;
  const { customerId, saleChannelId } = await seedCustomer(b.id);
  await priceSku(b.id, { saleChannelId, brandId: hazy, formatId: hazyCat.formatId, cents: 3600 });
  const past = iso(new Date(monday.getTime() - 14 * DAY));
  await planBatches(b.id, [
    { brand: hazy, plannedOn: iso(new Date(nextWeek.getTime() + 2 * DAY)) },    // Wednesday → week of next Monday
    { brand: hazy, plannedOn: iso(new Date(nextWeek.getTime() + 4 * DAY)) },    // same brand, same week: one row (#477)
    { brand: saison, plannedOn: iso(new Date(inFiveWeeks.getTime() + 2 * DAY)) }, // priced for no channel: not yet listed
    { brand: hazy, plannedOn: past, brewedOn: past },                             // brewed: not upcoming
    { brand: saison, plannedOn: past },                                           // slipped, never brewed: not upcoming (#477)
    { brand: hazy, plannedOn: iso(inFiveWeeks), cancelledAt: new Date().toISOString() }, // cancelled: never upcoming
    { brand: null, plannedOn: iso(nextWeek) },                                    // no brand yet: nothing to show a buyer
  ]);
  const other = await makeBrewery();
  await planBatches(other.id, [{ brand: (await seedCatalog(other.id, { product: "Elsewhere" })).brandId, plannedOn: iso(nextWeek) }]);
  const user = await makeCustomerUser(customerId);
  custCtx = { db: await asUser(user.email), userId: user.id, breweryId: b.id, roles: ["customer"], customerId };
});

describe("portal_schedule", () => {
  it("lists upcoming planned batches as one brand, week and listed row each, soonest first, and nothing more", async () => {
    expect(await runCommand("portal_schedule", {}, custCtx)).toEqual([
      { brand_id: hazy, brand_name: "Hazy IPA", planned_week: iso(nextWeek), listed: true },
      { brand_id: saison, brand_name: "Saison", planned_week: iso(inFiveWeeks), listed: false },
    ]);
  });
  it("removes only the buyer's open batch before grouping the remaining plans by week", async () => {
    const { id: breweryId } = await makeBrewery();
    const staff = await makeStaffCtx(breweryId);
    const { brandId, skuId, formatId } = await seedCatalog(breweryId, { product: "Pils" });
    const { customerId, saleChannelId } = await seedCustomer(breweryId);
    await priceSku(breweryId, { brandId, formatId, saleChannelId, cents: 3600 });
    const user = await makeCustomerUser(customerId);
    const buyer: typeof custCtx = { breweryId, customerId, userId: user.id, db: await asUser(user.email), roles: ["customer"] };
    const schedule = () => runCommand("portal_schedule", {}, buyer);
    const first = { brand_id: brandId, brand_name: "Pils", planned_week: iso(nextWeek), listed: true };
    const later = { ...first, planned_week: iso(inFiveWeeks) };
    const batchId = crypto.randomUUID();
    await planBatches(breweryId, [
      { id: batchId, brand: brandId, plannedOn: first.planned_week },
      { brand: brandId, plannedOn: later.planned_week },
    ]);
    expect(await schedule()).toEqual([first, later]);

    // Shipping in the successor's brew week must not hide that successor.
    const { releases: [release] } = await runCommand("release_sku", {
      batchId, shipsFrom: later.planned_week, lines: [{ skuId, qty: 40 }],
    }, staff) as { releases: { id: string }[] };
    expect(await schedule()).toEqual([later]);
    await admin.from("customers").update({ release_delay_days: 2 }).eq("id", customerId).throwOnError();
    expect(await schedule()).toEqual([first, later]);
    await admin.from("customers").update({ release_delay_days: 0 }).eq("id", customerId).throwOnError();
    await runCommand("update_release", { releaseId: release.id, qty: 40, ordersCloseOn: "2020-01-01" }, staff);
    expect(await schedule()).toEqual([later]);
    await runCommand("withdraw_release", { releaseId: release.id }, staff);
    expect(await schedule()).toEqual([first, later]);

    await planBatches(breweryId, [{ brand: brandId, plannedOn: first.planned_week }]);
    await runCommand("release_sku", { batchId, shipsFrom: later.planned_week, lines: [{ skuId, qty: 40 }] }, staff);
    expect(await schedule()).toEqual([first, later]);
  });
  it("leaves batches unreadable to the customer", async () => {
    const { data } = await custCtx.db.from("batches").select("id");
    expect(data).toEqual([]);
  });
});
