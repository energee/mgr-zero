// tests/proposal-labels.test.ts — a person approves an agent's proposal on a card,
// so every id on the card must read as a name. The coverage test at the end is
// what scorecard row U6 in docs/plans/agent-access.md measures.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { admin, channelId, ins, makeBrewery, makeCustomerUser, makeStaffCtx, priceSku, seedCatalog, seedCustomer, seedLocation, seedMaterial, seedMovement } from "./helpers";
import { listTools, runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";
import { leafFields } from "@/lib/mgr/api-schema";
import { toProposalViewProps } from "@/lib/mgr/proposal-view";
import { isIdField } from "@/lib/mgr/field-vocabulary";
import { CLEARED_WHEN_OMITTED, idFieldKinds, labelProposal, labelProposals, LABEL_KINDS, readNames } from "@/lib/mgr/proposal-labels";

type Ctx = Awaited<ReturnType<typeof makeStaffCtx>>;
let adminCtx: Ctx;
let skuId: string, otherSkuId: string, foreignSkuId: string, brandId: string, customerId: string, shipToId: string, locationId: string, binId: string;
let orderId: string, orderLabel: string, orderLineId: string, poId: string, poLineId: string, materialLotId: string, lotId: string;

beforeAll(async () => {
  const brewery = await makeBrewery();
  const foreign = await makeBrewery();
  adminCtx = await makeStaffCtx(brewery.id, "admin");
  const location = await seedLocation(brewery.id, { name: "Main warehouse" });
  locationId = location.id;
  binId = location.binId;
  const catalog = await seedCatalog(brewery.id, { product: "Hazy IPA", sku: "Hazy IPA keg", packageType: "keg", bblPerUnit: 0.5 });
  skuId = catalog.skuId;
  brandId = catalog.brandId;
  otherSkuId = (await seedCatalog(brewery.id, { product: "Pale Ale", sku: "Pale Ale keg", packageType: "keg", bblPerUnit: 0.5 })).skuId;
  foreignSkuId = (await seedCatalog(foreign.id, { product: "Foreign", sku: "Foreign keg", packageType: "keg", bblPerUnit: 0.5 })).skuId;
  const customer = await seedCustomer(brewery.id, { name: "Ridgeline Tap Room" });
  customerId = customer.customerId;
  shipToId = customer.shipToId;
  await priceSku(brewery.id, { saleChannelId: await channelId(brewery.id, "Wholesale"), brandId, formatId: catalog.formatId, cents: 12000 });

  orderId = ((await runCommand("create_order", {
    kind: "wholesale", customerId, shipToId, fromLocationId: locationId, lines: [{ skuId, qty: 1 }],
  }, adminCtx)) as { order_id: string }).order_id;
  const order = await admin.from("orders").select("order_no, order_lines(id)").eq("id", orderId).single();
  if (order.error) throw order.error;
  orderLabel = `ORD-${String(order.data.order_no).padStart(4, "0")}`;
  orderLineId = order.data.order_lines[0].id;

  const vendorId = (await ins("vendors", { brewery_id: brewery.id, name: "Maltsters Ltd" })).id;
  const materialId = await seedMaterial(brewery.id, { name: "Pilsner malt", category: "malt" });
  poId = ((await runCommand("create_purchase_order", { vendorId, lines: [{ materialId, qtyOrdered: 10 }] }, adminCtx)) as { id: string }).id;
  const po = await admin.from("purchase_order_lines").select("id").eq("po_id", poId).single();
  if (po.error) throw po.error;
  poLineId = po.data.id;

  materialLotId = (await ins("material_lots", { brewery_id: brewery.id, material_id: materialId, lot_code: "MALT-77", received_on: "2026-10-01" })).id;
  const run = await ins("packaging_runs", { brewery_id: brewery.id, brand_id: brandId, planned_on: "2026-09-01", created_by: adminCtx.userId });
  lotId = (await ins("lots", { brewery_id: brewery.id, packaging_run_id: run.id, brand_id: brandId, code: "L-260901-HZ", packaged_on: "2026-09-01" })).id;
});

afterEach(() => vi.restoreAllMocks());

const row = async (command: string, input: unknown, field: string) =>
  (await labelProposal(adminCtx, command, input)).find(r => r.field === field);

describe("labelProposal", () => {
  it("shows a real id as its name, with the field's meaning", async () => {
    expect(await row("record_pick", { orderId, picks: [{ lineId: orderLineId, qty: 1 }] }, "orderId")).toEqual({
      field: "orderId", meaning: expect.stringContaining("order"), value: `${orderLabel} · Ridgeline Tap Room`,
    });
    expect(await row("create_order", { kind: "wholesale", customerId, shipToId, fromLocationId: locationId, lines: [{ skuId, qty: 1 }] }, "lines[0].skuId"))
      .toMatchObject({ value: "Hazy IPA · keg 0.5 bbl" });
  });

  it("names a SKU from its brand's current name and its format, not the name the SKU was saved with", async () => {
    const catalog = await seedCatalog(adminCtx.breweryId, { product: "Golden Ale", sku: "Series #7 · Case", packageType: "keg", bblPerUnit: 0.5 });
    const format = await admin.from("formats").select("name").eq("id", catalog.formatId).single();
    if (format.error) throw format.error;
    expect(await row("schedule_packaging_run", { brandId: catalog.brandId, plannedOn: "2026-11-03", outputs: [{ skuId: catalog.skuId, qtyPlanned: 24 }] }, "outputs[0].skuId"))
      .toMatchObject({ value: `Golden Ale · ${format.data.name}` });
  });

  it("shows another brewery's id as an unrecognised record, and keeps the id visible", async () => {
    const rows = await labelProposal(adminCtx, "create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: locationId, lines: [{ skuId: foreignSkuId, qty: 1 }],
    });
    expect(rows.find(r => r.field === "lines[0].skuId")).toMatchObject({ value: `Unrecognised record ${foreignSkuId}`, warning: true });
    expect(rows.find(r => r.field === "customerId")).toMatchObject({ value: "Ridgeline Tap Room" });
  });

  it("says which order or purchase order a nested line is on", async () => {
    const ship = await row("ship_order", {
      orderId, ship: [{ lineId: orderLineId, qty: 1, sources: [{ binId, lotId, qty: 1 }] }], invoiceTiming: "now",
    }, "ship[0].lineId");
    expect(ship?.value).toBe(`Hazy IPA · keg 0.5 bbl on ${orderLabel} · Ridgeline Tap Room`);
    const receive = await row("receive_purchase_order", {
      poId, locationId, binId, lines: [{ poLineId, qtyCounted: 10 }],
    }, "lines[0].poLineId");
    expect(receive?.value).toMatch(/^Pilsner malt on PO-\d{4} · Maltsters Ltd$/);
  });

  it("reaches an id two arrays deep", async () => {
    expect(await row("ship_order", {
      orderId, ship: [{ lineId: orderLineId, qty: 1, sources: [{ binId, lotId, qty: 1 }] }], invoiceTiming: "now",
    }, "ship[0].sources[0].lotId")).toMatchObject({ value: "L-260901-HZ" });
  });

  it("resolves the generic id and the ambiguous lotId by command", async () => {
    expect(await row("upsert_brand", { id: brandId, name: "Renamed" }, "id")).toMatchObject({ value: "Hazy IPA" });
    expect(await row("record_batch_addition", { lotId: materialLotId }, "lotId")).toMatchObject({ value: "MALT-77" });
    expect(await row("record_late_packaging", { actuals: [{ lotId: materialLotId }] }, "actuals[0].lotId")).toMatchObject({ value: "MALT-77" });
    expect(await row("record_movement", { lotId }, "lotId")).toMatchObject({ value: "L-260901-HZ" });
  });

  it("formats only the command's calendar days and instants, even beside date-like lot codes and notes", async () => {
    const card = async (command: string, input: unknown) => toProposalViewProps({
      command, agentName: "Agent", description: "Review", undo: "", status: "pending", failure: null,
      timeZone: "America/Chicago", rows: await labelProposal(adminCtx, command, input),
    });
    const receipt = await card("receive_purchase_order", {
      poId, locationId, binId, receivedOn: "2027-01-01",
      lines: [{ poLineId, qtyCounted: 10, lotCode: "2027-01-01", bestBy: "2027-07-01" }],
    });
    expect(receipt.rows.find(row => row.field === "receivedOn")?.value).toBe("Jan 1, 2027");
    expect(receipt.rows.find(row => row.field === "lines[0]")).toMatchObject({
      quantity: { value: "10 lb" },
      value: [{ label: "Lot code", value: "2027-01-01" }, { label: "Best by", value: "Jul 1, 2027" }],
    });
    const at = "2027-01-01T01:15:00Z";
    const reading = await card("record_fermentation_reading", { at, note: at, tempF: 60 });
    expect(reading.rows.find(row => row.field === "at")?.value).toBe("Dec 31, 2026, 7:15 PM");
    expect(reading.rows.find(row => row.field === "note")?.value).toBe(at);
    expect(reading.rows.find(row => row.field === "tempF")).toMatchObject({ label: "Temperature", value: "60 °F" });
    // Direct RPC inputs need not have passed the command schema. They must still open for decline.
    const invalid = await card("schedule_packaging_run", { plannedOn: "2027-02-30" });
    expect(invalid.rows[0].value).toBe("2027-02-30");
    expect(invalid.canDecide).toBe(true);
  });

  it("names a reading to void by its time, values and batch, and still does once it is voided", async () => {
    const batch = await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 10, intendedBrandId: brandId }, adminCtx) as { id: string };
    const tank = await runCommand("upsert_vessel", { name: "FV Label", kind: "fermenter", capacityBbl: 20 }, adminCtx) as { id: string };
    const day = await runCommand("record_brew_day", { actuals: [], confirmEmpty: true, batchId: batch.id, vesselId: tank.id, initialBbl: 10, brewedOn: "2026-10-01" }, adminCtx) as { occupancy: { id: string } };
    const reading = await runCommand("record_fermentation_reading", { occupancyId: day.occupancy.id, at: "2026-10-02T12:00:00Z", tempF: 66, gravityPlato: 24 }, adminCtx) as { id: string };
    const input = { readingId: reading.id, reason: "Typed wrong" };
    const named = { value: expect.stringMatching(/^Oct 2, 2026, 8:00 AM: 24\.0 °P · 66 °F on B-\d{4} · Hazy IPA$/) };
    expect(await row("void_fermentation_reading", input, "readingId")).toMatchObject(named);
    await runCommand("void_fermentation_reading", input, adminCtx);
    expect(await row("void_fermentation_reading", input, "readingId")).toMatchObject(named);
  });

  it("reads what an edited record's fields hold now, so the card can show what changes", async () => {
    const rows = await labelProposal(adminCtx, "upsert_brand", { id: brandId, name: "Renamed", hops: "Citra", style: "IPA" });
    expect(rows.find(r => r.field === "name")).toMatchObject({ value: "Renamed", before: "Hazy IPA" });
    expect(rows.find(r => r.field === "hops")).toMatchObject({ value: "Citra", before: null });
    expect(rows.find(r => r.field === "id")).not.toHaveProperty("before");
    // A style is stored as a record, so its before is read through the brand's style column.
    expect(rows.find(r => r.field === "style")).toHaveProperty("before");
  });

  it("names a record field's before, even when the edit clears it", async () => {
    const groupId = (await runCommand("upsert_price_group", { name: "Before group", position: 9 }, adminCtx) as { id: string }).id;
    const brand = (await runCommand("upsert_brand", { name: "Grouped brand", priceGroupId: groupId }, adminCtx)) as { id: string };
    const rows = await labelProposal(adminCtx, "upsert_brand", { id: brand.id, name: "Grouped brand", priceGroupId: null });
    expect(rows.find(r => r.field === "priceGroupId")).toMatchObject({ value: null, before: "Before group" });
  });

  it("shows a filled field an edit leaves out and so clears, and names a style by its name", async () => {
    const brand = (await runCommand("upsert_brand", { name: "Cleared brand", style: "Pale Ale", hops: "Citra" }, adminCtx)) as { id: string };
    const rows = await labelProposal(adminCtx, "upsert_brand", { id: brand.id, name: "Cleared brand" });
    expect(rows.find(r => r.field === "hops")).toMatchObject({ value: null, before: "Citra" });
    expect(rows.find(r => r.field === "style")).toMatchObject({ value: null, before: "Pale Ale" });
    // An empty field has nothing to lose, so it gets no row.
    expect(rows.find(r => r.field === "abv")).toBeUndefined();
    const restyled = await labelProposal(adminCtx, "upsert_brand", { id: brand.id, name: "Cleared brand", style: "IPA", hops: "Citra" });
    expect(restyled.find(r => r.field === "style")).toMatchObject({ value: "IPA", before: "Pale Ale" });
  });

  it("shows what a water profile edit clears, but no losses on a new profile", async () => {
    const profile = { name: "Town water", calciumPpm: 40, magnesiumPpm: 8, sodiumPpm: 10, sulfatePpm: 20, chloridePpm: 30, bicarbonatePpm: 60 };
    const saved = await runCommand("upsert_water_profile", { ...profile, alkalinityPpm: 80, waterPh: 7.6, note: "Spring report" }, adminCtx) as { id: string };
    const [edit, create] = await labelProposals(adminCtx, [
      { command: "upsert_water_profile", input: { ...profile, profileId: saved.id, calciumPpm: 55 } },
      { command: "upsert_water_profile", input: { ...profile, name: "Well water" } },
    ]);
    expect(edit.find(r => r.field === "profileId")).toMatchObject({ value: "Town water", record: "read" });
    expect(edit.find(r => r.field === "calciumPpm")).toMatchObject({ before: 40, value: 55 });
    expect(edit.find(r => r.field === "alkalinityPpm")).toMatchObject({ before: 80, value: null });
    expect(edit.find(r => r.field === "waterPh")).toMatchObject({ before: 7.6, value: null });
    expect(edit.find(r => r.field === "note")).toMatchObject({ before: "Spring report", value: null });
    expect(create.map(r => r.field).sort()).toEqual(Object.keys(profile).sort());
  });

  it("adds no row for a field an edit keeps when it is left out", async () => {
    const materialId = (await runCommand("upsert_material", { name: "Kept hops", category: "hop", baseUom: "lb", purchaseUom: "lb", reorderPoint: 5 }, adminCtx) as { id: string }).id;
    const rows = await labelProposal(adminCtx, "upsert_material", { id: materialId, name: "Kept hops", category: "hop", baseUom: "lb", purchaseUom: "lb" });
    expect(rows.find(r => r.field === "reorderPoint")).toBeUndefined();
  });

  it("lists only real input fields as cleared when left out", () => {
    for (const [command, fields] of Object.entries(CLEARED_WHEN_OMITTED)) {
      const known = leafFields(listTools().find(tool => tool.name === command)!.inputSchema).filter(leaf => leaf.path.length === 1).map(leaf => leaf.name);
      expect(fields.filter(field => !known.includes(field)), command).toEqual([]);
    }
  });

  it("reads no before once the change is decided, because the record may already hold it", async () => {
    const rows = await labelProposal(adminCtx, "upsert_brand", { id: brandId, name: "Renamed" }, { before: false });
    expect(rows.find(r => r.field === "name")).not.toHaveProperty("before");
  });

  it("reads no before for a new record", async () => {
    const rows = await labelProposal(adminCtx, "upsert_brand", { name: "Brand new" });
    expect(rows.find(r => r.field === "name")).not.toHaveProperty("before");
  });

  it("tries each kind when a field can hold either: receive_stock_transfer takes a lot of either type", async () => {
    const rows = await labelProposal(adminCtx, "receive_stock_transfer", {
      transferId: orderId,
      lines: [{ lineId: orderId, qty: 1, sources: [{ lotId, qty: 1 }, { lotId: materialLotId, qty: 1 }] }],
    });
    expect(rows.find(r => r.field === "lines[0].sources[0].lotId")).toMatchObject({ value: "L-260901-HZ" });
    expect(rows.find(r => r.field === "lines[0].sources[1].lotId")).toMatchObject({ value: "MALT-77" });
  });

  it("leaves values that are not ids alone, with the vocabulary's unit", async () => {
    const rows = await labelProposal(adminCtx, "create_purchase_order", {
      vendorId: customerId, note: "Rush", lines: [{ materialId: customerId, qtyOrdered: 10, unitCostCents: 250 }],
    });
    expect(rows.find(r => r.field === "lines[0].unitCostCents")).toEqual({
      field: "lines[0].unitCostCents", meaning: expect.any(String), value: 250, unit: "cents",
    });
    expect(rows.find(r => r.field === "note")).toMatchObject({ value: "Rush" });
  });

  it("shows a null id as null and no row for a field the input left out", async () => {
    const rows = await labelProposal(adminCtx, "ship_order", {
      orderId, ship: [{ lineId: orderLineId, qty: 1, sources: [{ binId, lotId: null, qty: 1 }] }], invoiceTiming: "now",
    });
    const lot = rows.find(r => r.field === "ship[0].sources[0].lotId");
    expect(lot?.value).toBeNull();
    expect(lot?.warning).toBeUndefined();
    expect(rows.some(r => r.field === "carrier")).toBe(false);
  });

  it("flags an id with no way to look it up, and does not throw", async () => {
    expect(await row("set_qbo_deposit_mapping", { qboItemId: "42" }, "qboItemId")).toMatchObject({ value: "Unrecognised record 42", warning: true });
  });

  it("flags every id of a kind whose read fails, and does not throw", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await row("record_pick", { orderId: "not-a-uuid", picks: [] }, "orderId")).toMatchObject({ value: "Unrecognised record not-a-uuid", warning: true });
    expect(console.error).toHaveBeenCalled();
  });

  it("refuses a command that is not registered, because it has no schema to walk", async () => {
    await expect(labelProposal(adminCtx, "no_such_command", {})).rejects.toThrow("unknown command no_such_command");
  });

  it("batches card names and reuses the edited record's name without mixing each card's before", async () => {
    const vendorA = (await ins("vendors", { brewery_id: adminCtx.breweryId, name: "Vendor A", email: "a@example.com" })).id;
    const vendorB = (await ins("vendors", { brewery_id: adminCtx.breweryId, name: "Vendor B", email: "b@example.com" })).id;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const cards = await labelProposals(adminCtx, [
      { command: "upsert_vendor", input: { id: vendorA, name: "New A" } },
      { command: "upsert_vendor", input: { id: vendorB.toUpperCase(), name: "New B" } },
      { command: "create_purchase_order", input: { vendorId: vendorA, lines: [] } },
      { command: "upsert_vendor", input: { id: vendorA, name: "Approved A" }, before: false },
    ]);
    expect(cards[0]).toContainEqual(expect.objectContaining({ field: "id", value: "Vendor A" }));
    expect(cards[0]).toContainEqual(expect.objectContaining({ field: "email", before: "a@example.com", value: null }));
    expect(cards[1]).toContainEqual(expect.objectContaining({ field: "name", before: "Vendor B", value: "New B" }));
    expect(cards[2]).toContainEqual(expect.objectContaining({ field: "vendorId", value: "Vendor A" }));
    expect(cards[3].find(row => row.field === "name")).not.toHaveProperty("before");
    expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes("/rest/v1/vendors"))).toHaveLength(1);
  });

  it("still names shared records when reading their current columns fails", async () => {
    const vendor = (await ins("vendors", { brewery_id: adminCtx.breweryId, name: "Readable vendor", email: "before@example.com" })).id;
    const fetch = globalThis.fetch;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation((...args) => {
      const url = new URL(String(args[0]));
      if (url.pathname.endsWith("/vendors") && url.searchParams.get("select")?.startsWith("*")) {
        return Promise.resolve(new Response(JSON.stringify({ code: "42501", message: "Current columns unavailable" }), {
          status: 403, headers: { "Content-Type": "application/json" },
        }));
      }
      return fetch(...args);
    });
    const cards = await labelProposals(adminCtx, [
      { command: "upsert_vendor", input: { id: vendor, name: "Renamed" } },
      { command: "create_purchase_order", input: { vendorId: vendor, lines: [] } },
    ]);
    expect(cards[0].find(row => row.field === "id")).toMatchObject({ value: "Readable vendor" });
    expect(cards[1].find(row => row.field === "vendorId")).toMatchObject({ value: "Readable vendor" });
    expect(cards.flat().some(row => row.warning || Object.hasOwn(row, "before"))).toBe(false);
    expect(cards[0].find(row => row.field === "email")).toBeUndefined();
  });

  it("keeps input-scoped membership names separate across cards", async () => {
    const other = await seedCustomer(adminCtx.breweryId, { name: "Other buyer" });
    const buyer = await makeCustomerUser(customerId);
    const cards = await labelProposals(adminCtx, [
      { command: "revoke_customer_user", input: { customerId, userId: buyer.id } },
      { command: "revoke_customer_user", input: { customerId: other.customerId, userId: buyer.id } },
    ]);
    expect(cards[0].find(row => row.field === "userId")).toMatchObject({ value: buyer.email });
    expect(cards[1].find(row => row.field === "userId")).toMatchObject({ warning: true, value: `Unrecognised record ${buyer.id}` });
  });

  it("keeps every edited record and name across more than 1000 cards", async () => {
    const vendors = Array.from({ length: 1001 }, (_, n) => ({ id: crypto.randomUUID(), brewery_id: adminCtx.breweryId, name: `Batch vendor ${n}` }));
    const inserted = await admin.from("vendors").insert(vendors);
    if (inserted.error) throw inserted.error;
    const cards = await labelProposals(adminCtx, vendors.map(vendor => ({ command: "upsert_vendor", input: { id: vendor.id, name: "Renamed" } })));
    expect(cards.map(card => card.find(row => row.field === "id")?.value)).toEqual(vendors.map(vendor => vendor.name));
    expect(cards.map(card => card.find(row => row.field === "name")?.before)).toEqual(vendors.map(vendor => vendor.name));
  });

  it("reads one kind in one query, however many ids it has", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await labelProposal(adminCtx, "create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: locationId, lines: [{ skuId, qty: 1 }, { skuId: otherSkuId, qty: 1 }, { skuId: foreignSkuId, qty: 1 }],
    });
    const reads = fetchSpy.mock.calls.map(([url]) => String(url)).filter(url => url.includes("/rest/v1/skus"));
    expect(reads).toHaveLength(1);
  });
});

describe("a change that replaces every line of a record", () => {
  const input = (id: string, qty: number) => ({ orderId: id, lines: [{ skuId, qty }] });
  let twoLineOrderId: string, floorMaltId: string, vendorId: string;
  const removed = (rows: Awaited<ReturnType<typeof labelProposal>>) =>
    rows.filter(r => r.removed !== undefined).map(({ removed, before, value }) => ({ removed, before, value }));

  beforeAll(async () => {
    const other = await admin.from("skus").select("brand_id, format_id").eq("id", otherSkuId).single();
    if (other.error) throw other.error;
    await priceSku(adminCtx.breweryId, { saleChannelId: await channelId(adminCtx.breweryId, "Wholesale"), brandId: other.data.brand_id, formatId: other.data.format_id, cents: 11000 });
    twoLineOrderId = ((await runCommand("create_order", {
      kind: "wholesale", customerId, shipToId, fromLocationId: locationId, lines: [{ skuId, qty: 12 }, { skuId: otherSkuId, qty: 10 }],
    }, adminCtx)) as { order_id: string }).order_id;
    floorMaltId = await seedMaterial(adminCtx.breweryId, { name: "Floor malt", category: "malt" });
    vendorId = (await ins("vendors", { brewery_id: adminCtx.breweryId, name: "Line vendor" })).id;
  });

  it.each(["update_draft_order", "adjust_order_lines"])("%s lists a line it removes, and what a changed quantity was", async command => {
    const rows = await labelProposal(adminCtx, command, input(twoLineOrderId.toUpperCase(), 8));
    expect(rows.find(r => r.field === "lines[0].qty")).toMatchObject({ value: 8, before: 12 });
    expect(removed(rows)).toEqual([{ removed: "Pale Ale · keg 0.5 bbl", before: 10, value: null }]);
    expect(rows.find(r => r.field === "orderId")).toMatchObject({ record: "read" });
  });

  it("removes nothing when every line is kept, and gives an added line no before", async () => {
    const rows = await labelProposal(adminCtx, "update_draft_order", { orderId, lines: [{ skuId: otherSkuId, qty: 3 }, { skuId: skuId.toUpperCase(), qty: 1 }] });
    expect(removed(rows)).toEqual([]);
    expect(rows.find(r => r.field === "lines[0].qty")).not.toHaveProperty("before");
    expect(rows.find(r => r.field === "lines[1].qty")).toMatchObject({ value: 1, before: 1 });
  });

  it.each([true, false])("keeps adjust_order_lines' expectedLines off the card (pending: %s)", async before => {
    const rows = await labelProposal(adminCtx, "adjust_order_lines", { ...input(orderId, 1), expectedLines: { [orderLineId]: 1 }, reason: "Fewer" }, { before });
    expect(rows.map(r => r.field)).not.toContain("expectedLines");
  });

  it("keeps what a save expects to find off the card, whatever shape it takes", async () => {
    const expected = { deliveryDate: "2027-01-08", driverUserId: null, stops: {} };
    const stops = [{ shipmentId: crypto.randomUUID(), stopNo: 1 }];
    const fields = async (command: string, value: object) => (await labelProposal(adminCtx, command, value, { before: false })).map(row => row.field);
    expect(await fields("save_route", { id: crypto.randomUUID(), deliveryDate: "2027-01-09", stops, expected })).toEqual(["id", "deliveryDate", "stops[0].shipmentId", "stops[0].stopNo"]);
    expect(await fields("upsert_brand", { name: "Pils", expected: { name: "Pilsner" } })).toEqual(["name"]);
    expect(await fields("create_recipe_version", { note: "Drier", ingredients: [], expectedVersion: 3 })).not.toContain("expectedVersion");
  });

  it("shows a purchase order's removed lines, old quantities and costs, and the expected date it clears", async () => {
    const yeastId = await seedMaterial(adminCtx.breweryId, { name: "House yeast", category: "yeast" });
    const po = await runCommand("create_purchase_order", { vendorId, expectedOn: "2027-02-01", lines: [
      { materialId: floorMaltId, qtyOrdered: 10, unitCostCents: 450 }, { materialId: floorMaltId, qtyOrdered: 20, unitCostCents: 8.25 }, { materialId: yeastId, qtyOrdered: 2, unitCostCents: 900 },
    ] }, adminCtx) as { id: string };
    const rows = await labelProposal(adminCtx, "update_purchase_order", { poId: po.id, vendorId, lines: [
      { materialId: floorMaltId, qtyOrdered: 20, unitCostCents: 9 }, { materialId: yeastId, qtyOrdered: 3 },
    ] });
    // Two lines hold the same malt: the proposed 20 is the current 20, so the 10 is the one that goes.
    expect(rows.find(r => r.field === "lines[0].qtyOrdered")).toMatchObject({ value: 20, before: 20 });
    expect(rows.find(r => r.field === "lines[0].unitCostCents")).toMatchObject({ value: 9, before: 8.25 });
    expect(removed(rows)).toEqual([{ removed: "Floor malt", before: 10, value: null }]);
    // Leaving a cost out drops it, as leaving the date out does.
    expect(rows.find(r => r.field === "lines[1].unitCostCents")).toMatchObject({ value: null, before: 900, unit: "cents" });
    expect(rows.find(r => r.field === "expectedOn")).toMatchObject({ value: null, before: "2027-02-01" });
    const review = toProposalViewProps({
      command: "update_purchase_order", agentName: "Agent", description: "Update purchase order", undo: "", status: "pending", failure: null, timeZone: "UTC", rows,
    });
    expect(review.rows.slice(-3).map(row => row.field)).toEqual(["lines[1]", "removed[0]", "expectedOn"]);
  });

  it("says a contract sets the cost a contracted line leaves out", async () => {
    const contract = await runCommand("upsert_material_contract", { vendorId, materialId: floorMaltId, qtyCommitted: 100, unitCostCents: 400 }, adminCtx) as { id: string };
    const po = await runCommand("create_purchase_order", { vendorId, lines: [{ materialId: floorMaltId, qtyOrdered: 10, unitCostCents: 450 }] }, adminCtx) as { id: string };
    const rows = await labelProposal(adminCtx, "update_purchase_order", { poId: po.id, vendorId, lines: [{ materialId: floorMaltId, qtyOrdered: 10, contractId: contract.id }] });
    expect(rows.find(r => r.field === "lines[0].unitCostCents")).toMatchObject({ value: "Contract price, if it has one", before: 450 });
  });

  it("says a contract sets the cost of a line that had none", async () => {
    const contract = await runCommand("upsert_material_contract", { vendorId, materialId: floorMaltId, qtyCommitted: 100, unitCostCents: 400 }, adminCtx) as { id: string };
    const po = await runCommand("create_purchase_order", { vendorId, lines: [{ materialId: floorMaltId, qtyOrdered: 10 }] }, adminCtx) as { id: string };
    const label = (line: object) => labelProposal(adminCtx, "update_purchase_order", { poId: po.id, vendorId, lines: [{ materialId: floorMaltId, qtyOrdered: 10, ...line }] });
    expect((await label({ contractId: contract.id })).find(r => r.field === "lines[0].unitCostCents")).toMatchObject({ value: "Contract price, if it has one", before: null });
    // With no contract either, nothing sets a cost, so there is nothing to say.
    expect((await label({})).find(r => r.field === "lines[0].unitCostCents")).toBeUndefined();
  });

  describe("a purchase order line's contract and expected lot", () => {
    let numbered: string, unnumbered: string, otherUnnumbered: string, linePoId: string;
    const contract = async (extra: object) => ((await runCommand("upsert_material_contract", { vendorId, materialId: floorMaltId, qtyCommitted: 100, unitCostCents: 400, ...extra }, adminCtx)) as { id: string }).id;
    const label = async (line: object) => labelProposal(adminCtx, "update_purchase_order", { poId: linePoId, vendorId, lines: [{ materialId: floorMaltId, qtyOrdered: 10, ...line }] });
    const compared = (rows: Awaited<ReturnType<typeof labelProposal>>, field: string) => {
      const row = rows.find(r => r.field === field);
      return row && { value: row.value, before: row.before };
    };

    beforeAll(async () => {
      numbered = await contract({ contractNo: "C-9" });
      unnumbered = await contract({});
      otherUnnumbered = await contract({});
      linePoId = ((await runCommand("create_purchase_order", { vendorId, lines: [{ materialId: floorMaltId, qtyOrdered: 10, unitCostCents: 450, contractId: numbered, expectedLotCode: "LOT-A" }] }, adminCtx)) as { id: string }).id;
    });

    it("shows an omitted contract, lot and cost as cleared, and no contract price for a line that loses its contract", async () => {
      const rows = await label({});
      expect(compared(rows, "lines[0].contractId")).toEqual({ value: null, before: "C-9 · Floor malt from Line vendor" });
      expect(compared(rows, "lines[0].expectedLotCode")).toEqual({ value: null, before: "LOT-A" });
      expect(compared(rows, "lines[0].unitCostCents")).toEqual({ value: null, before: 450 });
    });

    it("names both contracts and lots when they change", async () => {
      const rows = await label({ unitCostCents: 450, contractId: unnumbered, expectedLotCode: "LOT-B" });
      expect(compared(rows, "lines[0].contractId")).toEqual({ value: "Contract · Floor malt from Line vendor", before: "C-9 · Floor malt from Line vendor" });
      expect(compared(rows, "lines[0].expectedLotCode")).toEqual({ value: "LOT-B", before: "LOT-A" });
    });

    it("tells a different contract of the same name from an unchanged one", async () => {
      const po = await runCommand("create_purchase_order", { vendorId, lines: [{ materialId: floorMaltId, qtyOrdered: 10, contractId: unnumbered }] }, adminCtx) as { id: string };
      const rows = await labelProposal(adminCtx, "update_purchase_order", { poId: po.id, vendorId, lines: [{ materialId: floorMaltId, qtyOrdered: 10, contractId: otherUnnumbered }] });
      expect(compared(rows, "lines[0].contractId")).toEqual({ value: "Contract · Floor malt from Line vendor", before: "Contract · Floor malt from Line vendor (a different record)" });
    });

    it("reads an unchanged line as unchanged", async () => {
      const rows = await label({ unitCostCents: 450, contractId: numbered, expectedLotCode: "LOT-A" });
      for (const name of ["qtyOrdered", "unitCostCents", "contractId", "expectedLotCode"]) {
        const row = compared(rows, `lines[0].${name}`)!;
        expect(row.before, name).toBe(row.value);
      }
      expect(removed(rows)).toEqual([]);
    });

    it("pairs lines that match exactly before any other line of the same material and quantity", async () => {
      const first = { materialId: floorMaltId, qtyOrdered: 10, unitCostCents: 450, contractId: numbered, expectedLotCode: "LOT-A" };
      const second = { ...first, expectedLotCode: "LOT-B" };
      const po = await runCommand("create_purchase_order", { vendorId, lines: [first, second] }, adminCtx) as { id: string };
      const rows = await labelProposal(adminCtx, "update_purchase_order", { poId: po.id, vendorId, lines: [{ ...first, expectedLotCode: "LOT-C" }, first] });
      expect(compared(rows, "lines[0].expectedLotCode")).toEqual({ value: "LOT-C", before: "LOT-B" });
      expect(compared(rows, "lines[1].expectedLotCode")).toEqual({ value: "LOT-A", before: "LOT-A" });
    });
  });

  it("lists a packaging run's removed outputs, but only when the change replaces them", async () => {
    const run = await runCommand("schedule_packaging_run", { brandId, plannedOn: "2027-01-05", outputs: [{ skuId, qtyPlanned: 24 }] }, adminCtx) as { id: string };
    const emptied = await labelProposal(adminCtx, "update_packaging_run", { runId: run.id, outputs: [] });
    expect(removed(emptied)).toEqual([{ removed: "Hazy IPA · keg 0.5 bbl", before: 24, value: null }]);
    expect(emptied.map(r => r.field)).toEqual(["runId", "removed[0]"]);
    expect(removed(await labelProposal(adminCtx, "update_packaging_run", { runId: run.id, startedAt: "2027-01-05T10:00:00Z" }))).toEqual([]);
    const changed = await labelProposal(adminCtx, "update_packaging_run", { runId: run.id, outputs: [{ skuId, qtyPlanned: 30 }] });
    expect(changed.find(r => r.field === "outputs[0].qtyPlanned")).toMatchObject({ value: 30, before: 24 });
    const review = (rows: typeof changed) => toProposalViewProps({
      command: "update_packaging_run", agentName: "Agent", description: "Update run", undo: "", status: "pending", failure: null, timeZone: "UTC", rows,
    });
    expect(review(changed).rows[1].quantity).toEqual({ was: "24 kegs", value: "30 kegs" });
    expect(review(emptied).rows[1].removed).toBe("24 kegs");
  });

  it("lists the output a run correction leaves out, and the barrels it had drawn", async () => {
    const run = await runCommand("schedule_packaging_run", { brandId, plannedOn: "2027-01-06", outputs: [{ skuId, qtyPlanned: 24 }] }, adminCtx) as { id: string };
    await admin.from("packaging_run_outputs").update({ qty_actual: 22 }).eq("run_id", run.id).throwOnError();
    await admin.from("packaging_runs").update({ bbl_drawn: 11 }).eq("id", run.id).throwOnError();
    const correct = (outputs: object[]) => labelProposal(adminCtx, "correct_packaging_run_outputs", {
      runId: run.id, previousCorrectionId: null, reason: "Recount", bblDrawn: 10, outputs, locationId, binId,
    });
    const emptied = await correct([]);
    expect(removed(emptied)).toEqual([{ removed: "Hazy IPA · keg 0.5 bbl", before: 22, value: null }]);
    expect(emptied.map(row => row.field).slice(-3)).toEqual(["removed[0]", "locationId", "binId"]);
    // The save keeps an output it is not given, at 0, so one already there loses nothing.
    await admin.from("packaging_run_outputs").update({ qty_actual: 0 }).eq("run_id", run.id).throwOnError();
    expect(removed(await correct([]))).toEqual([]);
    await admin.from("packaging_run_outputs").update({ qty_actual: 22 }).eq("run_id", run.id).throwOnError();
    const made = await ins("inventory_movements", { brewery_id: adminCtx.breweryId, sku_id: skuId, location_id: locationId, bin_id: binId, qty: 22, type: "production_in", created_by: adminCtx.userId });
    await admin.from("packaging_run_outputs").update({ movement_id: made.id }).eq("run_id", run.id).throwOnError();
    const changed = await correct([{ skuId, qtyActual: 20 }]);
    // The beer is in one bin, which the correction must name again.
    for (const field of ["locationId", "binId"]) {
      const place = changed.find(r => r.field === field)!;
      expect(place.before, field).toBe(place.value);
    }
    expect(changed.find(r => r.field === "outputs[0].qtyActual")).toMatchObject({ value: 20, before: 22 });
    expect(changed.find(r => r.field === "bblDrawn")).toMatchObject({ value: 10, before: 11 });
  });

  it("lists a packaging material a correction leaves out, and what a kept one used and lost", async () => {
    const run = await runCommand("schedule_packaging_run", { brandId, plannedOn: "2027-01-06", outputs: [{ skuId, qtyPlanned: 24 }] }, adminCtx) as { id: string };
    const record = await ins("packaging_material_records", { brewery_id: adminCtx.breweryId, run_id: run.id, planned: [], created_by: adminCtx.userId });
    const [caps, broken, untouched] = await Promise.all(["Spare caps", "Broken caps", "Untouched caps"].map(name => seedMaterial(adminCtx.breweryId, { name, category: "packaging", uom: "each" })));
    for (const [name, materialId, used, loss, unused] of [["Floor malt", floorMaltId, 30, 2, 0], ["Spare caps", caps, 24, 2, 6], ["Broken caps", broken, 0, 12, 0], ["Untouched caps", untouched, 0, 0, 0]] as const) {
      await ins("packaging_material_actuals", {
        brewery_id: adminCtx.breweryId, record_id: record.id, material_id: materialId, location_id: locationId, bin_id: binId, lot_id: null,
        material_name: name, unit: "each", location_name: "Main warehouse", bin_name: "Cold", qty_used: used, qty_loss: loss, qty_unused: unused,
      });
    }
    const rows = await labelProposal(adminCtx, "correct_packaging_material_record", {
      recordId: record.id, reason: "Recount", actuals: [{ materialId: floorMaltId, locationId, binId, lotId: null, used: 28, loss: 4, unused: 0 }],
    });
    // What was used and lost goes back into stock, and the unused note is dropped. A line with none of them loses nothing.
    expect(removed(rows).sort((a, b) => b.removed!.localeCompare(a.removed!))).toEqual([
      { removed: "Spare caps", before: "24 used, 2 lost, 6 unused", value: null }, { removed: "Broken caps", before: "0 used, 12 lost, 0 unused", value: null },
    ]);
    // A unit after the words would read as the last amount's alone.
    expect(rows.filter(r => r.removed && r.unit)).toEqual([]);
    expect(rows.find(r => r.field === "actuals[0].used")).toMatchObject({ value: 28, before: 30 });
    expect(rows.find(r => r.field === "actuals[0].loss")).toMatchObject({ value: 4, before: 2 });
  });

  it("lists the materials and child formats a format loses", async () => {
    const formats = await Promise.all(["Case of four", "Four-pack", "Single can"].map(name =>
      ins("formats", { brewery_id: adminCtx.breweryId, name, basis: "packaged", package_type: "can", bbl_per_unit: name === "Case of four" ? null : 0.01 })));
    const [parent, fourPack, single] = formats.map(format => format.id as string);
    const [carton, tape] = await Promise.all(["Carton", "Tape"].map(name => seedMaterial(adminCtx.breweryId, { name, category: "packaging", uom: "each" })));
    await runCommand("replace_format_bom", { formatId: parent, lines: [{ materialId: carton, qtyPerUnit: 1 }, { materialId: tape, qtyPerUnit: 2 }] }, adminCtx);
    await runCommand("replace_format_components", { formatId: parent, components: [{ childFormatId: fourPack, qty: 6 }, { childFormatId: single, qty: 1 }] }, adminCtx);

    // One read of the format serves both cards, each comparing its own list.
    const [bom, components] = await labelProposals(adminCtx, [
      { command: "replace_format_bom", input: { formatId: parent, lines: [{ materialId: carton, qtyPerUnit: 3, onBreak: "return_to_stock" }] } },
      { command: "replace_format_components", input: { formatId: parent, components: [{ childFormatId: fourPack, qty: 4 }] } },
    ]);
    expect(removed(bom)).toEqual([{ removed: "Tape", before: 2, value: null }]);
    expect(bom.find(r => r.field === "lines[0].qtyPerUnit")).toMatchObject({ value: 3, before: 1 });
    expect(bom.find(r => r.field === "lines[0].onBreak")).toMatchObject({ value: "return_to_stock", before: "consumed" });
    expect(removed(components)).toEqual([{ removed: "Single can", before: 1, value: null }]);
    expect(components.find(r => r.field === "components[0].qty")).toMatchObject({ value: 4, before: 6 });
  });

  it("lists a pull that Prep loses, and where a kept pull came from", async () => {
    const batch = await ins("batches", { brewery_id: adminCtx.breweryId, planned_on: "2027-01-07", planned_bbl: 10, created_by: adminCtx.userId });
    const hopsId = await seedMaterial(adminCtx.breweryId, { name: "Pulled hops", category: "hop" });
    const other = await seedLocation(adminCtx.breweryId, { name: "Annex" });
    const malt = { materialId: floorMaltId, locationId, binId, qty: 50 };
    await runCommand("save_batch_pulls", { batchId: batch.id, vesselId: null, lines: [malt, { ...malt, materialId: hopsId, qty: 4 }] }, adminCtx);
    const rows = await labelProposal(adminCtx, "save_batch_pulls", { batchId: batch.id, vesselId: null, lines: [{ ...malt, qty: 55, locationId: other.id, binId: other.binId }] });
    expect(removed(rows)).toEqual([{ removed: "Pulled hops", before: 4, value: null }]);
    expect(rows.find(r => r.field === "lines[0].qty")).toMatchObject({ value: 55, before: 50 });
    expect(rows.find(r => r.field === "lines[0].locationId")).toMatchObject({ value: "Annex", before: "Main warehouse" });
  });

  it("shows the recipe line a pull or an ingredient is cut from, and the tank a Prep save clears", async () => {
    const recipe = await runCommand("create_recipe", { name: "Card pale" }, adminCtx) as { id: string };
    const version = await runCommand("create_recipe_version", { recipeId: recipe.id, brewhouseEfficiency: 0.75, yeastAttenuation: 0.78,
      mashSchedule: [{ name: "Rest", kind: "infusion", tempF: 152, minutes: 60 }], ingredients: [{ materialId: floorMaltId, perBblQty: 60, stage: "mash" }] }, adminCtx) as { id: string };
    const ingredient = await admin.from("recipe_ingredients").select("id").eq("recipe_version_id", version.id).single().throwOnError();
    const vessel = await runCommand("upsert_vessel", { name: "FV planned", kind: "fermenter", capacityBbl: 10 }, adminCtx) as { id: string };
    const batch = await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 5, recipeVersionId: version.id }, adminCtx) as { id: string };
    await seedMovement(adminCtx.breweryId, { materialId: floorMaltId, locationId, binId, qty: 400, createdBy: adminCtx.userId });
    const malt = { materialId: floorMaltId, locationId, binId, qty: 300 };
    const linked = { ...malt, recipeIngredientId: ingredient.data!.id };
    const lineOfRecipe = { value: null, before: expect.stringContaining("Floor malt in Card pale") };

    await runCommand("save_batch_pulls", { batchId: batch.id, vesselId: vessel.id, lines: [linked] }, adminCtx);
    const pulls = await labelProposal(adminCtx, "save_batch_pulls", { batchId: batch.id, vesselId: null, lines: [malt] });
    expect(pulls.find(r => r.field === "lines[0].recipeIngredientId")).toMatchObject(lineOfRecipe);
    expect(pulls.find(r => r.field === "vesselId")).toMatchObject({ value: null, before: "FV planned" });

    const { record } = await runCommand("record_brew_day", {
      batchId: batch.id, vesselId: vessel.id, initialBbl: 5, brewedOn: "2026-10-01", actuals: [{ ...linked, stage: "mash" }],
    }, adminCtx) as { record: { id: string } };
    const brew = await labelProposal(adminCtx, "correct_brew_record", { recordId: record.id, reason: "Reweighed", initialBbl: 5, actuals: [{ ...malt, stage: "mash" }], process: {}, confirmEmpty: false });
    expect(brew.find(r => r.field === "actuals[0].recipeIngredientId")).toMatchObject(lineOfRecipe);
  });

  it("shows the readings a brew correction changes, clears or, sending none, keeps (#2715)", async () => {
    const vessel = await runCommand("upsert_vessel", { name: "FV readings", kind: "fermenter", capacityBbl: 10 }, adminCtx) as { id: string };
    const batch = await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 5 }, adminCtx) as { id: string };
    const { record } = await runCommand("record_brew_day", {
      batchId: batch.id, vesselId: vessel.id, initialBbl: 5, brewedOn: "2026-10-01", actuals: [], confirmEmpty: true, process: { targetMashPh: 5.35, boilMinutes: 60 },
    }, adminCtx) as { record: { id: string } };
    const card = async (input: object) => (await labelProposal(adminCtx, "correct_brew_record", { recordId: record.id, reason: "Dipped", initialBbl: 5, actuals: [], confirmEmpty: true, ...input }))
      .filter(row => row.field.startsWith("process")).map(({ field, value, before }) => ({ field, value, before }));
    expect(await card({})).toEqual([]);
    expect(await card({ process: { boilMinutes: 75, knockoutTempF: 66 } })).toEqual([
      { field: "process.knockoutTempF", value: 66, before: null },
      { field: "process.boilMinutes", value: 75, before: 60 },
      { field: "process.targetMashPh", value: null, before: 5.35 },
    ]);
    expect((await card({ process: {} })).filter(row => row.value === null).map(row => row.before).sort()).toEqual([5.35, 60]);
  });

  it("lists an ingredient a brew correction leaves out, and the knockout volume it had", async () => {
    const hopsId = await seedMaterial(adminCtx.breweryId, { name: "Kettle hops", category: "hop" });
    for (const [materialId, qty] of [[floorMaltId, 500], [hopsId, 20]] as const) await seedMovement(adminCtx.breweryId, { materialId, locationId, binId, qty, createdBy: adminCtx.userId });
    const vessel = await runCommand("upsert_vessel", { name: "FV card", kind: "fermenter", capacityBbl: 10 }, adminCtx) as { id: string };
    const batch = await runCommand("schedule_batch", { plannedOn: "2026-10-01", plannedBbl: 5 }, adminCtx) as { id: string };
    const malt = { materialId: floorMaltId, stage: "mash", locationId, binId, qty: 300 };
    const { record } = await runCommand("record_brew_day", {
      batchId: batch.id, vesselId: vessel.id, initialBbl: 5, brewedOn: "2026-10-01", actuals: [malt, { ...malt, materialId: hopsId, stage: "boil", qty: 3 }],
    }, adminCtx) as { record: { id: string } };
    const rows = await labelProposal(adminCtx, "correct_brew_record", { recordId: record.id, reason: "Reweighed", initialBbl: 4.5, actuals: [{ ...malt, qty: 310 }], process: {}, confirmEmpty: false });
    expect(removed(rows)).toEqual([{ removed: "Kettle hops", before: 3, value: null }]);
    expect(rows.find(r => r.field === "actuals[0].qty")).toMatchObject({ value: 310, before: 300 });
    expect(rows.find(r => r.field === "actuals[0].stage")).toMatchObject({ value: "mash", before: "mash" });
    expect(rows.find(r => r.field === "initialBbl")).toMatchObject({ value: 4.5, before: 5 });
  });

  it("lists a delivery or a transfer a route loses, and what stop a kept one was", async () => {
    const cellar = await seedLocation(adminCtx.breweryId, { name: "Cellar" });
    const shipment = await ins("shipments", { brewery_id: adminCtx.breweryId, order_id: orderId, created_by: adminCtx.userId });
    const transfer = await ins("stock_transfers", { brewery_id: adminCtx.breweryId, from_location_id: locationId, to_location_id: cellar.id, created_by: adminCtx.userId, status: "picked" });
    const route = await ins("routes", { brewery_id: adminCtx.breweryId, name: "North", delivery_date: "2027-01-08" });
    await ins("deliveries", { brewery_id: adminCtx.breweryId, route_id: route.id, shipment_id: shipment.id, stop_no: 1 });
    await ins("deliveries", { brewery_id: adminCtx.breweryId, route_id: route.id, stock_transfer_id: transfer.id, stop_no: 2 });
    const save = (stops: object[]) => labelProposal(adminCtx, "save_route", { id: route.id, name: "North", deliveryDate: "2027-01-08", stops });

    const kept = await save([{ stockTransferId: transfer.id.toUpperCase(), stopNo: 1 }]);
    expect(removed(kept)).toEqual([{ removed: expect.stringContaining(orderLabel), before: "Stop 1", value: null }]);
    expect(kept.find(r => r.field === "stops[0].stopNo")).toMatchObject({ value: 1, before: 2 });
    expect(removed(await save([{ shipmentId: shipment.id, stopNo: 1 }]))).toEqual([{ removed: expect.stringContaining("Cellar"), before: "Stop 2", value: null }]);
    // A new route replaces nothing.
    expect(removed(await labelProposal(adminCtx, "save_route", { deliveryDate: "2027-01-08", stops: [{ shipmentId: shipment.id, stopNo: 1 }] }))).toEqual([]);
  });

  it("compares nothing once the change is decided", async () => {
    const rows = await labelProposal(adminCtx, "update_draft_order", input(twoLineOrderId, 8), { before: false });
    expect(rows.some(r => "before" in r || r.removed !== undefined || r.record !== undefined)).toBe(false);
  });

  it("says the record is unread when it is not found or its read fails, instead of showing no removals", async () => {
    const missing = await labelProposal(adminCtx, "update_draft_order", input(crypto.randomUUID(), 8));
    expect(missing.find(r => r.field === "orderId")).toMatchObject({ record: "unread", warning: true });
    const fetch = globalThis.fetch;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation((...args) => String(args[0]).includes("order_lines")
      ? Promise.resolve(new Response(JSON.stringify({ code: "42501", message: "Lines unavailable" }), { status: 403, headers: { "Content-Type": "application/json" } }))
      : fetch(...args));
    const failed = await labelProposal(adminCtx, "update_draft_order", input(twoLineOrderId, 8));
    expect(failed.find(r => r.field === "orderId")).toMatchObject({ record: "unread", value: expect.stringContaining("Ridgeline Tap Room") });
  });

  it("reads two orders' lines in one query and keeps them apart", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const [one, two] = await labelProposals(adminCtx, [
      { command: "update_draft_order", input: input(orderId, 2) }, { command: "adjust_order_lines", input: input(twoLineOrderId, 2) },
    ]);
    expect(one.find(r => r.field === "lines[0].qty")).toMatchObject({ before: 1 });
    expect(two.find(r => r.field === "lines[0].qty")).toMatchObject({ before: 12 });
    expect(fetchSpy.mock.calls.filter(([url]) => /\/rest\/v1\/order(s|_lines)\b/.test(String(url)))).toHaveLength(1);
  });
});

describe("every command id field", () => {
  // Each read must be valid against the schema. A bad select would otherwise
  // pass unnoticed, because labelProposal turns a failed read into a warning.
  it.each(LABEL_KINDS)("%s has a read the database accepts", async kind => {
    await expect(readNames(adminCtx, kind, [crypto.randomUUID()], { customerId })).resolves.toBeInstanceOf(Map);
  });

  // These have a kind but no name MGR can read through ctx.db. They show as an
  // unrecognised record. A new id field that cannot resolve fails this test.
  const NO_NAME_TO_READ = [
    "approve_agent_proposal.proposalId", // Hidden from agents, so it never appears on a card.
    "decline_agent_proposal.proposalId", // Hidden from agents, so it never appears on a card.
    "portal_submit_quote.quoteId", // The quote sits in a private table with no read.
    "push_invoice_to_qbo.realmId", // External company identifier returned with the live tax choices.
    "set_notification_destination.externalDestinationId", // Slack holds the channel's name.
    "set_qbo_beer_sales_mapping.connectionId", // Admin-only confirmation is hidden from agents.
    "set_qbo_beer_sales_mapping.qboItemId", // QuickBooks holds the item's name.
    "set_qbo_customer_mapping.qboCustomerId", // QuickBooks holds the customer's name.
    "set_qbo_deposit_mapping.qboItemId", // QuickBooks holds the item's name.
    "set_qbo_one_way_fee_mapping.qboItemId",
    "set_qbo_purchase_account.qboAccountId", // QuickBooks holds the account's name.
    "set_qbo_vendor_mapping.qboVendorId", // QuickBooks holds the vendor's name.
    "snooze_notification.deliveryId", // notification_deliveries has no read for staff.
  ];

  it("resolves to a kind, or is on the reviewed list above", () => {
    const unresolved = listTools().filter(tool => tool.kind === "command").flatMap(command =>
      leafFields(command.inputSchema)
        .filter(field => isIdField(field.name) && idFieldKinds(command.name, field.name).length === 0)
        .map(field => `${command.name}.${field.name}`));
    expect([...new Set(unresolved)].sort()).toEqual(NO_NAME_TO_READ);
  });
});
