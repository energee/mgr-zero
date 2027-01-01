// tests/settings.test.ts — per-user display preferences that sit over a
// brewery default. Gravity is stored in °Plato no matter what is chosen here
// (lib/mgr/gravity-unit.ts does the display half); these commands only decide
// what a person sees and types. The brewery setter is admin-only, the personal
// one is any staff role, and neither reaches another brewery.
import { beforeAll, describe, expect, it } from "vitest";
import { admin, ins, makeBrewery, makeStaffCtx, seedCatalog, seedLocation, seedMovement, sql } from "./helpers";
import { fixture, saveLabel, type Fixture } from "./label-fixture";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

type Effective = { brewery: "plato" | "sg"; mine: "plato" | "sg" | null; effective: "plato" | "sg" };

let b: { id: string };
let adminCtx: Awaited<ReturnType<typeof makeStaffCtx>>;
let brewerCtx: Awaited<ReturnType<typeof makeStaffCtx>>;
let taproomCtx: Awaited<ReturnType<typeof makeStaffCtx>>;

beforeAll(async () => {
  b = await makeBrewery();
  adminCtx = await makeStaffCtx(b.id, "admin");
  brewerCtx = await makeStaffCtx(b.id, "brewer");
  taproomCtx = await makeStaffCtx(b.id, "taproom");
});

describe("gravity unit preference", () => {
  it("defaults to the brewery default, which starts at Plato", async () => {
    const got = (await runCommand("get_gravity_unit", {}, brewerCtx)) as Effective;
    expect(got).toEqual({ brewery: "plato", mine: null, effective: "plato" });
  });

  it("an admin sets the brewery default and a user with no override follows it", async () => {
    await runCommand("set_brewery_gravity_unit", { unit: "sg" }, adminCtx);
    const got = (await runCommand("get_gravity_unit", {}, brewerCtx)) as Effective;
    expect(got).toEqual({ brewery: "sg", mine: null, effective: "sg" });
  });

  it("a personal preference wins over the brewery default, and null clears it", async () => {
    await runCommand("set_my_gravity_unit", { unit: "plato" }, brewerCtx);
    expect(await runCommand("get_gravity_unit", {}, brewerCtx)).toEqual({ brewery: "sg", mine: "plato", effective: "plato" });
    // The override is this user's alone — the admin still reads the default.
    expect(await runCommand("get_gravity_unit", {}, adminCtx)).toEqual({ brewery: "sg", mine: null, effective: "sg" });

    await runCommand("set_my_gravity_unit", { unit: null }, brewerCtx);
    expect(await runCommand("get_gravity_unit", {}, brewerCtx)).toEqual({ brewery: "sg", mine: null, effective: "sg" });
  });

  it("refuses the brewery setter to a non-admin", async () => {
    await expect(runCommand("set_brewery_gravity_unit", { unit: "plato" }, brewerCtx)).rejects.toThrow();
  });

  it("refuses a setter aimed at another brewery", async () => {
    const other = await makeBrewery();
    const outsider = { ...adminCtx, breweryId: other.id };
    await expect(runCommand("set_brewery_gravity_unit", { unit: "sg" }, outsider)).rejects.toThrow();
    await expect(runCommand("set_my_gravity_unit", { unit: "sg" }, outsider)).rejects.toThrow();
  });
});

describe("brewery settings (Program 10 task 4)", () => {
  it("get_brewery reads the row for any staff role; update_brewery is admin-only and replays", async () => {
    const before = (await runCommand("get_brewery", {}, brewerCtx)) as { name: string; customer_phone: string | null };
    expect(before.customer_phone).toBeNull();
    // Not "Demo Brewing": scripts/seed-dev.ts looks that name up with maybeSingle(),
    // so a test renaming a brewery to it breaks the local browse seed once the
    // suite has run against the same database.
    const input = { name: "Renamed Brewing", timezone: "America/Chicago", ttbRegistryNo: "BR-PA-12345", customerPhone: "(610) 555-0142", readingDueHours: 36 };
    await expect(runCommand("update_brewery", input, brewerCtx)).rejects.toThrow(/permission denied/);
    const after = (await runCommand("update_brewery", input, adminCtx)) as { name: string; timezone: string; customer_phone: string; fermentation_reading_due_hours: number };
    expect(after).toMatchObject({ name: "Renamed Brewing", timezone: "America/Chicago", customer_phone: "(610) 555-0142", fermentation_reading_due_hours: 36 });
    expect((await runCommand("get_brewery", {}, brewerCtx)) as object).toMatchObject({ name: "Renamed Brewing", ttb_registry_no: "BR-PA-12345" });
    await expect(runCommand("update_brewery", { ...input, timezone: "Mars/Olympus" }, adminCtx)).rejects.toThrow();
  });

  it("update_brewery keeps the saved reading hours when it is sent none", async () => {
    const owner = await makeStaffCtx((await makeBrewery()).id);
    await runCommand("set_brewery_operating_defaults", { readingDueHours: 48 }, owner);
    expect(await runCommand("update_brewery", { name: "Kept hours", timezone: "America/New_York" }, owner))
      .toMatchObject({ name: "Kept hours", fermentation_reading_due_hours: 48 });
  });

  it("update_brewery saves the invoice address with its line breaks, keeps it when sent none, and clears it when sent empty", async () => {
    const owner = await makeStaffCtx((await makeBrewery()).id);
    const basics = { name: "Letterhead", timezone: "America/New_York" };
    const saved = async () => ((await runCommand("get_brewery", {}, owner)) as { invoice_address: string | null }).invoice_address;
    expect(await saved()).toBeNull();
    await runCommand("update_brewery", { ...basics, invoiceAddress: "  12 Harbor Street\nPittsburgh, PA 15201\n" }, owner);
    expect(await saved()).toBe("12 Harbor Street\nPittsburgh, PA 15201");
    await runCommand("update_brewery", basics, owner);
    expect(await saved()).toBe("12 Harbor Street\nPittsburgh, PA 15201");
    await runCommand("update_brewery", { ...basics, invoiceAddress: "" }, owner);
    expect(await saved()).toBeNull();
  });

  it("trims and caps the invoice address in the command and in the database", async () => {
    const owner = await makeStaffCtx((await makeBrewery()).id);
    const basics = { name: "Letterhead", timezone: "America/New_York" };
    await runCommand("update_brewery", { ...basics, invoiceAddress: "a".repeat(300) }, owner);
    await expect(runCommand("update_brewery", { ...basics, invoiceAddress: "a".repeat(301) }, owner)).rejects.toThrow();
    const direct = (address: string) => owner.db.rpc("update_brewery", {
      p_brewery: owner.breweryId, p_name: basics.name, p_timezone: basics.timezone, p_ttb_registry_no: null as unknown as string,
      p_customer_phone: null as unknown as string, p_reading_due_hours: 24, p_request_id: crypto.randomUUID(), p_invoice_address: address,
    });
    expect((await direct("a".repeat(301))).error?.code).toBe("23514");
    expect((await direct("\n 12 Harbor Street\nSuite 4 \r\n")).data).toMatchObject({ invoice_address: "12 Harbor Street\nSuite 4" });
    expect((await direct(" \n ")).data).toMatchObject({ invoice_address: null });
  });

  it("update_brewery keeps the registry number and phone when only the invoice address is sent", async () => {
    const owner = await makeStaffCtx((await makeBrewery()).id);
    const details = { name: "River Brewing", timezone: "America/New_York" };
    await runCommand("update_brewery", { ...details, ttbRegistryNo: "BR-PA-20001", customerPhone: "(503) 555-0142" }, owner);
    expect(await runCommand("update_brewery", { ...details, invoiceAddress: "12 Harbor Street" }, owner))
      .toMatchObject({ ttb_registry_no: "BR-PA-20001", customer_phone: "(503) 555-0142", invoice_address: "12 Harbor Street" });
  });

  it("refuses a replayed update_brewery whose invoice address differs", async () => {
    const owner = await makeStaffCtx((await makeBrewery()).id);
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const input = { name: "Letterhead", timezone: "America/New_York", invoiceAddress: "12 Harbor Street" };
    const saved = await runCommand("update_brewery", input, owner, execution);
    expect(await runCommand("update_brewery", input, owner, execution)).toEqual(saved);
    await expect(runCommand("update_brewery", { ...input, invoiceAddress: "14 Harbor Street" }, owner, execution)).rejects.toThrow(/different payload/);
  });

  it("update_brewery keeps an omitted registry number and phone but clears blanks", async () => {
    const owner = await makeStaffCtx((await makeBrewery()).id);
    const details = { name: "River Brewing", timezone: "America/New_York" };
    await runCommand("update_brewery", { ...details, ttbRegistryNo: "BR-PA-20001", customerPhone: "(503) 555-0142" }, owner);
    expect(await runCommand("update_brewery", { ...details, readingDueHours: 48 }, owner))
      .toMatchObject({ ttb_registry_no: "BR-PA-20001", customer_phone: "(503) 555-0142", fermentation_reading_due_hours: 48 });
    expect(await runCommand("update_brewery", { ...details, customerPhone: "" }, owner))
      .toMatchObject({ ttb_registry_no: "BR-PA-20001", customer_phone: null });
    expect(await runCommand("update_brewery", { ...details, ttbRegistryNo: "  " }, owner))
      .toMatchObject({ ttb_registry_no: null, customer_phone: null, fermentation_reading_due_hours: 48 });
  });

  it("stores one brewery-wide AI model and exposes it to staff", async () => {
    expect(await runCommand("get_brewery_ai_model", {}, brewerCtx)).toEqual({ model: "minimax/minimax-m3.1-flash" });
    await expect(runCommand("set_brewery_ai_model", { model: "openai/gpt-5.4" }, brewerCtx)).rejects.toThrow(/permission denied/);
    await runCommand("set_brewery_ai_model", { model: "openai/gpt-5.4" }, adminCtx);
    expect(await runCommand("get_brewery_ai_model", {}, brewerCtx)).toEqual({ model: "openai/gpt-5.4" });
    expect(await runCommand("get_brewery_ai_model", {}, taproomCtx)).toEqual({ model: "openai/gpt-5.4" });
    await expect(runCommand("set_brewery_ai_model", { model: "not a model" }, adminCtx)).rejects.toThrow();
  });
});

describe("projected packaging operating defaults", () => {
  it("defaults to fourteen days, saves both defaults once, and exposes packaging days to staff", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    const brewer = await makeStaffCtx(brewery.id, "brewer");
    expect(await runCommand("get_brewery", {}, brewer)).toMatchObject({ days_to_package: 14 });
    const execution = { requestId: crypto.randomUUID(), correlationId: crypto.randomUUID() };
    const input = { readingDueHours: 36, daysToPackage: 21 };
    const saved = await runCommand("set_brewery_operating_defaults", input, owner, execution);
    expect(await runCommand("set_brewery_operating_defaults", input, owner, execution)).toEqual(saved);
    await expect(runCommand("set_brewery_operating_defaults", { ...input, daysToPackage: 22 }, owner, execution)).rejects.toThrow(/different payload/);
    expect(await runCommand("get_brewery", {}, brewer)).toMatchObject({ fermentation_reading_due_hours: 36, days_to_package: 21 });
    const stored = await admin.from("breweries").select("fermentation_reading_due_hours, days_to_package").eq("id", brewery.id).single();
    expect(stored.error).toBeNull();
    expect(stored.data).toEqual({ fermentation_reading_due_hours: 36, days_to_package: 21 });
    await runCommand("set_brewery_operating_defaults", { readingDueHours: 48 }, owner);
    expect(await runCommand("get_brewery", {}, brewer)).toMatchObject({ fermentation_reading_due_hours: 48, days_to_package: 21 });
  });

  it("enforces integer packaging days from one to 120 at command and database boundaries without changing either default", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    await runCommand("set_brewery_operating_defaults", { readingDueHours: 36, daysToPackage: 21 }, owner);
    for (const daysToPackage of [0, 121, 1.5]) {
      await expect(runCommand("set_brewery_operating_defaults", { readingDueHours: 48, daysToPackage }, owner)).rejects.toThrow();
    }
    for (const p_days_to_package of [0, 121]) {
      const invalid = await owner.db.rpc("set_brewery_operating_defaults", {
        p_brewery: brewery.id, p_reading_due_hours: 48, p_days_to_package, p_request_id: crypto.randomUUID(),
      });
      expect(invalid.error).not.toBeNull();
    }
    expect(await runCommand("get_brewery", {}, owner)).toMatchObject({ fermentation_reading_due_hours: 36, days_to_package: 21 });
    for (const daysToPackage of [1, 120]) {
      await runCommand("set_brewery_operating_defaults", { readingDueHours: 36, daysToPackage }, owner);
      expect(await runCommand("get_brewery", {}, owner)).toMatchObject({ days_to_package: daysToPackage });
    }
  });

  it("keeps operating defaults admin-only and prevents a forged foreign brewery from changing them", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    const brewer = await makeStaffCtx(brewery.id, "brewer");
    const input = { readingDueHours: 36, daysToPackage: 21 };
    await expect(runCommand("set_brewery_operating_defaults", input, brewer)).rejects.toThrow(/permission denied/);
    const denied = await brewer.db.rpc("set_brewery_operating_defaults", {
      p_brewery: brewery.id, p_reading_due_hours: 36, p_days_to_package: 21, p_request_id: crypto.randomUUID(),
    });
    expect(denied.error).not.toBeNull();
    const foreign = await makeBrewery();
    await expect(runCommand("set_brewery_operating_defaults", input, { ...owner, breweryId: foreign.id })).rejects.toThrow();
    const untouched = await admin.from("breweries").select("days_to_package").eq("id", foreign.id).single();
    expect(untouched.error).toBeNull();
    expect(untouched.data).toEqual({ days_to_package: 14 });
  });

  it("replays a previously accepted reading-hours-only request unchanged and leaves newer packaging defaults alone", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    await runCommand("set_brewery_operating_defaults", { readingDueHours: 48, daysToPackage: 21 }, owner);
    const requestId = crypto.randomUUID();
    sql(`insert into private.command_requests(actor_id,brewery_id,request_id,command_name,payload_hash,result)
      values('${owner.userId}','${brewery.id}','${requestId}','set_brewery_operating_defaults',
        extensions.digest(jsonb_build_object('hours',36)::text,'sha256'),'{"ok":true}'::jsonb)`);
    const execution = { requestId, correlationId: requestId };
    expect(await runCommand("set_brewery_operating_defaults", { readingDueHours: 36 }, owner, execution)).toEqual({ ok: true });
    await expect(runCommand("set_brewery_operating_defaults", { readingDueHours: 36, daysToPackage: 14 }, owner, execution)).rejects.toThrow(/different payload/);
    expect(await runCommand("get_brewery", {}, owner)).toMatchObject({ fermentation_reading_due_hours: 48, days_to_package: 21 });
  });
});

// The label vendor, its price per 1,000 and
// an optional quantity break travel together through the operating defaults.
describe("label settings", () => {
  const labelRow = async (breweryId: string) => {
    const row = await admin.from("breweries")
      .select("label_vendor_id, label_price_per_1000_cents, label_break_qty, label_break_price_per_1000_cents").eq("id", breweryId).single();
    expect(row.error).toBeNull();
    return row.data;
  };
  const vendor = async (breweryId: string, name: string, active = true) => {
    const row = await admin.from("vendors").insert({ brewery_id: breweryId, name, active }).select("id").single();
    expect(row.error).toBeNull();
    return row.data!.id as string;
  };
  const label = (labelVendorId: string | null, labelPricePer1000Cents: number | null, labelBreakQty: number | null = null, labelBreakPricePer1000Cents: number | null = null) =>
    ({ readingDueHours: 24, labelVendorId, labelPricePer1000Cents, labelBreakQty, labelBreakPricePer1000Cents });

  it("saves the vendor, price and break, reads them back, and keeps them on a call without them", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    const northside = await vendor(brewery.id, "Northside Labels");
    await runCommand("set_brewery_operating_defaults", label(northside, 8250, 10000, 7500), owner);
    expect(await labelRow(brewery.id)).toEqual({ label_vendor_id: northside, label_price_per_1000_cents: 8250, label_break_qty: 10000, label_break_price_per_1000_cents: 7500 });
    expect(await runCommand("get_brewery", {}, owner)).toMatchObject({
      label_price_per_1000_cents: 8250, label_break_qty: 10000, label_break_price_per_1000_cents: 7500,
      label_vendor: { id: northside, name: "Northside Labels" },
    });
    await runCommand("set_brewery_operating_defaults", { readingDueHours: 48 }, owner);
    expect(await labelRow(brewery.id)).toEqual({ label_vendor_id: northside, label_price_per_1000_cents: 8250, label_break_qty: 10000, label_break_price_per_1000_cents: 7500 });
  });

  it("clears the break with both values null, and None clears the vendor", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    const northside = await vendor(brewery.id, "Northside Labels");
    await runCommand("set_brewery_operating_defaults", label(northside, 8250, 10000, 7500), owner);
    await runCommand("set_brewery_operating_defaults", label(northside, 8250), owner);
    expect(await labelRow(brewery.id)).toEqual({ label_vendor_id: northside, label_price_per_1000_cents: 8250, label_break_qty: null, label_break_price_per_1000_cents: null });
    await runCommand("set_brewery_operating_defaults", label(null, null), owner);
    expect(await labelRow(brewery.id)).toEqual({ label_vendor_id: null, label_price_per_1000_cents: null, label_break_qty: null, label_break_price_per_1000_cents: null });
    expect(await runCommand("get_brewery", {}, owner)).toMatchObject({ label_vendor: null });
  });

  it("refuses another brewery's vendor, half a break, a break price not below the label price, and label fields sent apart", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    const northside = await vendor(brewery.id, "Northside Labels");
    const foreign = await vendor((await makeBrewery()).id, "Harbor Print");
    // The command masks raw database text (rpcError); the direct call shows it is the composite foreign key.
    await expect(runCommand("set_brewery_operating_defaults", label(foreign, 8250), owner))
      .rejects.toMatchObject({ code: "not_found", message: "Something this uses no longer exists. Reload the page and choose again." });
    const direct = await owner.db.rpc("set_brewery_operating_defaults", {
      p_brewery: brewery.id, p_reading_due_hours: 24, p_request_id: crypto.randomUUID(),
      p_label_vendor: foreign, p_label_price_per_1000_cents: 8250, p_set_label: true,
    });
    expect(direct.error?.code).toBe("23503");
    await expect(runCommand("set_brewery_operating_defaults", label(northside, 8250, 10000, null), owner))
      .rejects.toThrow("type both the break quantity and its price, or neither");
    await expect(runCommand("set_brewery_operating_defaults", label(northside, 8250, null, 7500), owner))
      .rejects.toThrow("type both the break quantity and its price, or neither");
    await expect(runCommand("set_brewery_operating_defaults", label(northside, 8250, 10000, 8250), owner))
      .rejects.toThrow("type a break price below the label price");
    await expect(runCommand("set_brewery_operating_defaults", label(null, null, 10000, 7500), owner))
      .rejects.toThrow("type a break price below the label price");
    await expect(runCommand("set_brewery_operating_defaults", { readingDueHours: 24, labelVendorId: northside }, owner)).rejects.toThrow();
    await expect(runCommand("set_brewery_operating_defaults", { readingDueHours: 24, labelVendorId: northside, labelPricePer1000Cents: 8250 }, owner)).rejects.toThrow();
    expect(await labelRow(brewery.id)).toEqual({ label_vendor_id: null, label_price_per_1000_cents: null, label_break_qty: null, label_break_price_per_1000_cents: null });
  });

  it("list_vendors({ active: true }) leaves out an inactive vendor; without it every vendor is listed", async () => {
    const brewery = await makeBrewery();
    const owner = await makeStaffCtx(brewery.id);
    await vendor(brewery.id, "Northside Labels");
    await vendor(brewery.id, "Old Labels", false);
    const names = async (input: object) => ((await runCommand("list_vendors", input, owner)) as { name: string }[]).map((v) => v.name);
    expect(await names({ active: true })).toEqual(["Northside Labels"]);
    expect(await names({})).toEqual(["Northside Labels", "Old Labels"]);
  });
});

// A label item takes the label price and vendor when it is made. Saving a
// different label price moves every label item still at the old one, and a
// different label vendor moves every label item still at the old vendor; an
// item at any other price or vendor keeps it.
describe("a label price or vendor change reaches existing label items", () => {
  const priceOf = async (materialId: string) => {
    const row = await admin.from("materials").select("purchase_unit_cost_cents").eq("id", materialId).single();
    expect(row.error).toBeNull();
    return Number(row.data!.purchase_unit_cost_cents);
  };
  const prices = (ids: string[]) => Promise.all(ids.map(priceOf));
  const track = async (f: Fixture, beer: string) => {
    const { brandId } = await seedCatalog(f.brewery.id, { product: beer, sku: `${beer} case` });
    return (await runCommand("track_brand_labels", { brandId }, f.owner) as { materialId: string }).materialId;
  };
  // Lantern and Harbor IV at $82.50 per 1,000 (8.25 a label); Bird #3 typed by hand at 7.9.
  const threeLabels = async () => {
    const f = await fixture();
    await saveLabel(f, f.vendorId, 8250);
    const ids = [await track(f, "Lantern"), await track(f, "Harbor IV"), await track(f, "Bird #3")];
    const typed = await admin.from("materials").update({ purchase_unit_cost_cents: 7.9 }).eq("id", ids[2]);
    expect(typed.error).toBeNull();
    return { f, ids };
  };

  it("moves the items still at the old price and keeps the hand-typed one and a material that is not a label", async () => {
    const { f, ids } = await threeLabels();
    const canEnds = await ins("materials", { brewery_id: f.brewery.id, name: "Can ends", category: "packaging", base_uom: "each", purchase_uom: "each", purchase_unit_cost_cents: 8.25 });
    await saveLabel(f, f.vendorId, 7500);
    expect(await prices(ids)).toEqual([7.5, 7.5, 7.9]);
    expect(await priceOf(canEnds.id)).toBe(8.25);
  });

  it("changes nothing when the price is saved unchanged, even with a new break", async () => {
    const { f, ids } = await threeLabels();
    await saveLabel(f, f.vendorId, 8250, { qty: 10000, pricePer1000Cents: 7500 });
    expect(await prices(ids)).toEqual([8.25, 8.25, 7.9]);
  });

  it("leaves another brewery's label items at their price", async () => {
    const { f } = await threeLabels();
    const other = await fixture();
    await saveLabel(other, other.vendorId, 8250);
    const otherLabel = await track(other, "Lantern");
    await saveLabel(f, f.vendorId, 7500);
    expect(await priceOf(otherLabel)).toBe(8.25);
  });

  it("retains the last typed material price when the label vendor is cleared", async () => {
    const { f, ids } = await threeLabels();
    await saveLabel(f, null, null);
    expect(await prices(ids)).toEqual([8.25, 8.25, 7.9]);
  });

  it("preserves existing material prices when enabling after the saved price was cleared", async () => {
    const { f, ids } = await threeLabels();
    await saveLabel(f, null, null);
    await saveLabel(f, f.vendorId, 7500);
    expect(await prices(ids)).toEqual([8.25, 8.25, 7.9]);
  });

  const vendorsOf = (ids: string[]) => Promise.all(ids.map(async (id) => {
    const row = await admin.from("materials").select("default_vendor_id").eq("id", id).single();
    expect(row.error).toBeNull();
    return row.data!.default_vendor_id;
  }));
  const newVendor = async (f: Fixture, name: string) => (await ins("vendors", { brewery_id: f.brewery.id, name })).id;

  it("moves the items at the old label vendor to the new one and keeps an item set to another vendor", async () => {
    const { f, ids } = await threeLabels();
    const [northside, lanternPrint] = [await newVendor(f, "Northside Labels"), await newVendor(f, "Lantern Print")];
    const own = await admin.from("materials").update({ default_vendor_id: lanternPrint }).eq("id", ids[2]);
    expect(own.error).toBeNull();
    await saveLabel(f, northside, 8250);
    expect(await vendorsOf(ids)).toEqual([northside, northside, lanternPrint]);
  });

  it("leaves another brewery's label items at their vendor", async () => {
    const { f } = await threeLabels();
    const other = await fixture();
    await saveLabel(other, other.vendorId, 8250);
    const otherLabel = await track(other, "Lantern");
    await saveLabel(f, await newVendor(f, "Northside Labels"), 8250);
    expect(await vendorsOf([otherLabel])).toEqual([other.vendorId]);
  });

  it("clears inherited vendors and restores them on re-enable without changing overrides or typed costs", async () => {
    const { f, ids } = await threeLabels();
    const override = await newVendor(f, "Lantern Print");
    const own = await admin.from("materials").update({ default_vendor_id: override }).eq("id", ids[2]);
    expect(own.error).toBeNull();
    const ordinary = await ins("materials", {
      brewery_id: f.brewery.id, name: "Can ends", category: "packaging", base_uom: "each",
      purchase_uom: "each", default_vendor_id: f.vendorId, purchase_unit_cost_cents: 8.25,
    });

    await saveLabel(f, null, 9000);
    expect(await vendorsOf([...ids, ordinary.id])).toEqual([null, null, override, f.vendorId]);
    expect(await prices(ids)).toEqual([8.25, 8.25, 7.9]);

    const northside = await newVendor(f, "Northside Labels");
    await saveLabel(f, northside, 7500);
    expect(await vendorsOf([...ids, ordinary.id])).toEqual([northside, northside, override, f.vendorId]);
    expect(await prices(ids)).toEqual([8.25, 8.25, 7.9]);
  });

  it("switches the inherited vendor and price without rewriting stock, receipts or an old vendor's outstanding PO", async () => {
    const { f, ids } = await threeLabels();
    const shelf = await seedLocation(f.brewery.id);
    await seedMovement(f.brewery.id, { materialId: ids[0], locationId: shelf.id, binId: shelf.binId, qty: 10, createdBy: f.owner.userId });
    const po = await runCommand("create_purchase_order", {
      vendorId: f.vendorId, expectedOn: "2026-12-23",
      lines: [{ materialId: ids[0], qtyOrdered: 200, unitCostCents: 6.75 }],
    }, f.owner) as { id: string };
    await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, f.owner);
    const line = await admin.from("purchase_order_lines").select("id").eq("po_id", po.id).single();
    expect(line.error).toBeNull();
    const receive = (qtyCounted: number) => runCommand("receive_purchase_order", {
      poId: po.id, locationId: shelf.id, binId: shelf.binId,
      lines: [{ poLineId: line.data!.id, qtyCounted }],
    }, f.owner);
    await receive(40);
    const before = await admin.from("material_movements").select("*").eq("material_id", ids[0]).order("id");
    expect(before.error).toBeNull();
    const receipt = await admin.from("receipt_lines").select("*").eq("po_line_id", line.data!.id);
    expect(receipt.error).toBeNull();

    const northside = await newVendor(f, "Northside Labels");
    await saveLabel(f, northside, 7500);
    expect(await vendorsOf(ids)).toEqual([northside, northside, northside]);
    expect(await prices(ids)).toEqual([7.5, 7.5, 7.9]);
    expect((await admin.from("material_movements").select("*").eq("material_id", ids[0]).order("id")).data).toEqual(before.data);
    expect((await admin.from("receipt_lines").select("*").eq("po_line_id", line.data!.id)).data).toEqual(receipt.data);
    expect((await admin.from("purchase_orders").select("vendor_id, expected_on, status").eq("id", po.id).single()).data)
      .toEqual({ vendor_id: f.vendorId, expected_on: "2026-12-23", status: "partially_received" });
    expect((await admin.from("purchase_order_lines").select("material_id, qty_ordered, unit_cost_cents").eq("po_id", po.id)).data)
      .toEqual([{ material_id: ids[0], qty_ordered: 200, unit_cost_cents: 6.75 }]);

    await saveLabel(f, null, null);
    expect(await receive(160)).toMatchObject({ status: "received" });
    expect((await admin.from("purchase_orders").select("vendor_id").eq("id", po.id).single()).data).toEqual({ vendor_id: f.vendorId });
    const movements = await admin.from("material_movements").select("qty").eq("material_id", ids[0]);
    expect(movements.error).toBeNull();
    expect(movements.data!.reduce((sum, movement) => sum + Number(movement.qty), 0)).toBe(210);
    expect(await priceOf(ids[0])).toBe(7.5);
  });

  it("allows a price-only edit with a mixed draft but names that draft when switching or clearing the vendor", async () => {
    const { f, ids } = await threeLabels();
    const northside = await newVendor(f, "Northside Labels");
    const ends = await ins("materials", { brewery_id: f.brewery.id, name: "Can ends", category: "packaging", base_uom: "each", purchase_uom: "each" });
    const po = await runCommand("create_purchase_order", {
      vendorId: northside,
      lines: [{ materialId: ends.id, qtyOrdered: 1 }, { materialId: ids[0], qtyOrdered: 200, unitCostCents: 6.75 }],
    }, f.owner) as { id: string; po_no: number };
    await saveLabel(f, f.vendorId, 7500);
    expect(await prices(ids)).toEqual([7.5, 7.5, 7.9]);
    expect((await admin.from("purchase_order_lines").select("unit_cost_cents").eq("po_id", po.id).eq("material_id", ids[0]).single()).data)
      .toEqual({ unit_cost_cents: 6.75 });

    for (const labelVendorId of [northside, null]) {
      await expect(runCommand("set_brewery_operating_defaults", {
        readingDueHours: 48, labelVendorId, labelPricePer1000Cents: labelVendorId ? 9000 : null,
        labelBreakQty: null, labelBreakPricePer1000Cents: null,
      }, f.owner)).rejects.toMatchObject({
        status: 409, code: "conflict",
        message: `resolve draft PO-${String(po.po_no).padStart(4, "0")} before changing the label vendor`,
      });
      expect((await admin.from("breweries").select("label_vendor_id, label_price_per_1000_cents, fermentation_reading_due_hours").eq("id", f.brewery.id).single()).data)
        .toEqual({ label_vendor_id: f.vendorId, label_price_per_1000_cents: 7500, fermentation_reading_due_hours: 36 });
      expect(await vendorsOf(ids)).toEqual([f.vendorId, f.vendorId, f.vendorId]);
      expect(await prices(ids)).toEqual([7.5, 7.5, 7.9]);
    }

    await runCommand("cancel_purchase_order", { poId: po.id, reason: "Replacing the vendor" }, f.owner);
    await saveLabel(f, northside, 9000);
    expect(await vendorsOf(ids)).toEqual([northside, northside, northside]);
    expect(await prices(ids)).toEqual([9, 9, 7.9]);
  });

  it("does not block a vendor change for a draft containing no label items", async () => {
    const { f, ids } = await threeLabels();
    const ends = await ins("materials", { brewery_id: f.brewery.id, name: "Can ends", category: "packaging", base_uom: "each", purchase_uom: "each" });
    await runCommand("create_purchase_order", { vendorId: f.vendorId, lines: [{ materialId: ends.id, qtyOrdered: 100 }] }, f.owner);
    const northside = await newVendor(f, "Northside Labels");
    await saveLabel(f, northside, 7500);
    expect(await vendorsOf(ids)).toEqual([northside, northside, northside]);
    expect(await prices(ids)).toEqual([7.5, 7.5, 7.9]);
  });
});
