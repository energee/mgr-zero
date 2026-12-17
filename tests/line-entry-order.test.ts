// tests/line-entry-order.test.ts — a document's lines read back in the order
// they were entered: purchase order lines, a receipt's counted lines, the
// QuickBooks Bill made from that receipt, and stock transfer lines. Eight lines
// each, so a random order matching by luck is 1 in 40,320.
import { beforeAll, expect, it } from "vitest";
import { admin, makeBrewery, makeStaffCtx, seedLocation } from "./helpers";
import { runCommand } from "@/lib/commands/registry";
import "@/lib/commands/all";

let ctx: Awaited<ReturnType<typeof makeStaffCtx>>;
let brewery: { id: string };
let materialIds: string[];
beforeAll(async () => {
  brewery = await makeBrewery();
  ctx = await makeStaffCtx(brewery.id, "warehouse");
  materialIds = [];
  for (const name of ["Hop H", "Hop G", "Hop F", "Hop E", "Hop D", "Hop C", "Hop B", "Hop A"]) {
    const material = await runCommand("upsert_material", { name, category: "hop", baseUom: "lb", purchaseUom: "lb" }, ctx) as { id: string };
    materialIds.push(material.id);
  }
});

type Detail = { lines: { id: string; material_id: string }[]; receipts: { receipt_lines: { po_line_id: string }[] }[] };
async function orderedPo(): Promise<{ id: string }> {
  const vendor = await runCommand("upsert_vendor", { name: `Entry order supplier ${crypto.randomUUID()}` }, ctx) as { id: string };
  return await runCommand("create_purchase_order", {
    vendorId: vendor.id, lines: materialIds.map(materialId => ({ materialId, qtyOrdered: 1, unitCostCents: 100 })),
  }, ctx) as { id: string };
}

it("reads purchase order lines in entry order", async () => {
  const po = await orderedPo();
  const detail = await runCommand("get_purchase_order", { poId: po.id }, ctx) as Detail;
  expect(detail.lines.map(line => line.material_id)).toEqual(materialIds);
});

it("reads a receipt's lines in the order they were counted", async () => {
  const dock = await seedLocation(brewery.id, { name: "Entry order dock" });
  const po = await orderedPo();
  await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, ctx);
  const ordered = await runCommand("get_purchase_order", { poId: po.id }, ctx) as Detail;
  // Counted against the order's lines reversed, so the receipt has an entry order of its own.
  const counted = ordered.lines.map(line => line.id).reverse();
  await runCommand("receive_purchase_order", {
    poId: po.id, locationId: dock.id, binId: dock.binId, receivedOn: "2026-12-16",
    lines: counted.map(poLineId => ({ poLineId, qtyCounted: 1, lotCode: `LOT-${poLineId.slice(0, 8)}` })),
  }, ctx);
  const received = await runCommand("get_purchase_order", { poId: po.id }, ctx) as Detail;
  expect(received.receipts[0].receipt_lines.map(line => line.po_line_id)).toEqual(counted);
});

it("lists a QuickBooks Bill's lines in the order the receipt was counted", async () => {
  const books = await makeStaffCtx(brewery.id, ["warehouse", "admin"]);
  const dock = await seedLocation(brewery.id, { name: "Entry order bill dock" });
  const po = await orderedPo();
  await runCommand("send_purchase_order", { poId: po.id, sentVia: "external" }, ctx);
  const ordered = await runCommand("get_purchase_order", { poId: po.id }, ctx) as Detail & { vendor_id: string };
  // Counted in reverse of the order, as in the receipt test above: Hop A first, Hop H last.
  const receipt = await runCommand("receive_purchase_order", {
    poId: po.id, locationId: dock.id, binId: dock.binId, receivedOn: "2026-12-16",
    lines: ordered.lines.map(line => line.id).reverse().map(poLineId => ({ poLineId, qtyCounted: 1, lotCode: `LOT-${poLineId.slice(0, 8)}` })),
  }, ctx) as { receipt_id: string };
  const connection = await admin.from("qbo_connections").insert({
    brewery_id: brewery.id, realm_id: `entry-order-${crypto.randomUUID()}`, realm_label: "Entry order books", state: "connected",
  });
  if (connection.error) throw connection.error;
  await runCommand("set_qbo_vendor_mapping", { vendorId: ordered.vendor_id, qboVendorId: "entry-order-vendor" }, books);
  await runCommand("set_qbo_purchase_account", { qboAccountId: "entry-order-account" }, books);

  const started = await books.db.rpc("start_qbo_receipt_bill", {
    p_brewery: brewery.id, p_receipt: receipt.receipt_id, p_request_id: crypto.randomUUID(),
  });
  if (started.error) throw started.error;
  const bill = JSON.parse((started.data as { requestBody: string }).requestBody) as { Line: { Description: string }[] };
  expect(bill.Line.map(line => line.Description.split(" · ")[0]))
    .toEqual(["Hop A", "Hop B", "Hop C", "Hop D", "Hop E", "Hop F", "Hop G", "Hop H"]);
});

it("reads stock transfer lines in entry order", async () => {
  const from = await seedLocation(brewery.id, { name: "Entry order source" });
  const to = await seedLocation(brewery.id, { name: "Entry order destination" });
  const transfer = await runCommand("create_stock_transfer", {
    fromLocationId: from.id, toLocationId: to.id,
    lines: materialIds.map(materialId => ({ materialId, qty: 1, fromBinId: from.binId, toBinId: to.binId })),
  }, ctx) as { transferId: string };
  const detail = await runCommand("get_stock_transfer", { transferId: transfer.transferId }, ctx) as { lines: { material_id: string }[] };
  expect(detail.lines.map(line => line.material_id)).toEqual(materialIds);
});
