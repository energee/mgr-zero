// lib/commands/orders.ts — order lifecycle commands. Every mutation delegates
// to one plpgsql function (00001_baseline.sql, iron rule 5); this layer does
// zod validation, role gating, and camelCase→p_* argument mapping.
import { historyInput, historyResult, newestFirst, numberedHistorySchema, readHistory, type HistoryRow } from "./history";
import { z } from "zod";
import { afterResponse } from "./after-response";
import { qboStaffInvoiceLink, type QboInvoiceIdentity, type QboPushedIdentity, type QboStaffConnection } from "@/lib/mgr/qbo-ui";
import type { Ctx } from "./registry";
import { invoiceCurrentTotalCents } from "@/lib/mgr/invoice-state";
import { ORDER_FILTERS, salesRoles, warehouseRoles } from "@/lib/mgr/order-status";
import { adjustedSkuIds, orderLineCents } from "@/lib/mgr/order-view";
import { OPEN_STOCK_TRANSFER_STATUSES, stockTransferOpenQty } from "@/lib/mgr/fulfillment-workflow";
import { fromTicks, PG_INT_MAX, toTicks } from "@/lib/mgr/quantity-input";
import { hasAnyRole } from "@/lib/mgr/roles";
import { ORDER_CHANGE_FILTERS, ORDER_CHANGE_REASONS, PAYMENT_METHODS, REFUSAL_REASONS, type PaymentMethod } from "@/lib/mgr/enums";
import { breweryToday, cents, isoDate, completeRows, defineCommand, defineQuery, inChunks, PAGE_SIZE, unwrap, runCommand, CommandError } from "./registry";

const lines = z.array(z.object({ skuId: z.string().uuid(), qty: z.number().positive().multipleOf(0.01).describe("Units of the SKU on this line; a whole number unless the brewery allows fractional quantities (then to two decimal places), and always whole for kegs") })).min(1)
  // order_lines holds one row per SKU. A uuid in two letter cases is one SKU, as the database compares them.
  .refine(ls => new Set(ls.map(l => l.skuId.toLowerCase())).size === ls.length, "Give each SKU one line");
/** An order's line IDs and ordered quantities as the caller last read them. */
const expectedLines = z.record(z.string().uuid(), z.number().positive());
const readRoles = ["admin", "sales", "warehouse"] as const;
/** The ordered quantity a count was made against, so a line changed since is not picked or shipped by an old count. */
const reviewedOrdered = z.number().positive().optional().describe("The line's qty_ordered from get_order; the save is refused if it has changed since; omit to save without the check");
const toLines = (ls: z.infer<typeof lines>) => ls.map(l => ({ sku_id: l.skuId, qty: l.qty }));

defineCommand({
  name: "create_order", description: "Create a draft order (wholesale or taproom transfer) with price-snapshot lines",
  compensation: "Reverse with cancel_order.",
  roles: [...salesRoles],
  input: z.object({
    kind: z.enum(["wholesale", "taproom_transfer"]).describe("wholesale sells to a customer; taproom_transfer moves stock to a taproom"),
    customerId: z.string().uuid().optional(), shipToId: z.string().uuid().optional(),
    fromLocationId: z.string().uuid(), toLocationId: z.string().uuid().optional(),
    requestedShipDate: isoDate.optional(), poNumber: z.string().optional(), note: z.string().optional(),
    // A pickup is collected at the brewery: never put on a route, invoiced when it ships.
    pickup: z.boolean().optional(),
    lines,
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("create_order", {
    p_brewery: ctx.breweryId, p_kind: i.kind, p_customer: i.customerId ?? null, p_ship_to: i.shipToId ?? null,
    p_from_location: i.fromLocationId, p_to_location: i.toLocationId ?? null,
    p_requested: i.requestedShipDate ?? null, p_po: i.poNumber ?? null, p_note: i.note ?? null,
    p_lines: toLines(i.lines), p_request_id: execution.requestId, p_pickup: i.pickup ?? false,
  })),
});

defineCommand({
  name: "update_draft_order", description: "Replace a draft order's header fields and lines",
  compensation: "Reverse with update_draft_order and the previous values; it captures current prices again.",
  roles: [...salesRoles],
  input: z.object({
    orderId: z.string().uuid(), shipToId: z.string().uuid().optional(),
    // Omitted preserves the saved date; explicit null clears it via the existing RPC.
    requestedShipDate: isoDate.nullable().optional(), poNumber: z.string().optional(), note: z.string().optional(),
    // Omitted keeps the saved pickup flag.
    pickup: z.boolean().optional(),
    expectedLines: expectedLines.optional().describe("The draft's order-line ID to ordered quantity map from get_order; the save is refused if the draft was saved again since; omit to save without the check"),
    lines,
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("update_draft_order", {
    p_order: i.orderId, p_ship_to: i.shipToId ?? null, p_requested: i.requestedShipDate ?? null,
    p_po: i.poNumber ?? null, p_note: i.note ?? null, p_lines: toLines(i.lines), p_request_id: execution.requestId,
    p_clear_requested: i.requestedShipDate === null, p_pickup: i.pickup ?? null, p_expected_lines: i.expectedLines,
  })),
});

defineCommand({
  name: "submit_order", description: "Submit a draft order for confirmation; it holds no allocations until confirm_order",
  compensation: "Cannot return to draft; reverse with cancel_order.",
  roles: [...salesRoles],
  input: z.object({ orderId: z.string().uuid() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("submit_order", { p_order: i.orderId, p_request_id: execution.requestId })),
});

defineCommand({
  name: "confirm_order", description: "Confirm a submitted order; creates allocations and returns ATP soft warnings",
  compensation: "Cannot return to submitted; reverse with cancel_order, which releases its allocations.",
  roles: [...salesRoles],
  input: z.object({
    orderId: z.string().uuid(),
    expectedLines: expectedLines.optional().describe("The reviewed order-line ID to ordered quantity map from get_order; the confirm is refused if a line has changed since; omit to confirm without the check"),
  }),
  handler: async (ctx, i, execution) => {
    const result = await unwrap(ctx.db.rpc("confirm_order", { p_order: i.orderId, p_request_id: execution.requestId, p_expected_lines: i.expectedLines }));
    sendConfirmationEmailSoon();
    return result;
  },
});

// Confirming queues the buyer email (private.order_email_deliveries); send it once the
// response is out instead of waiting for the hourly hosted-jobs worker, which
// stays the retry path. The worker logs its own sanitized failure, so the rejection is
// dropped here. Skipping is safe because the row stays queued for the scheduled worker.
// The worker is imported lazily because it is "server-only", which plain bun scripts
// loading the commands cannot resolve.
function sendConfirmationEmailSoon() {
  afterResponse(() => import("@/lib/email/jobs").then(jobs => jobs.runOrderEmailBatch()).catch(() => undefined));
}

defineCommand({
  name: "adjust_order_lines", description: "Replace lines on a submitted/confirmed/picked order; a submitted order holds no allocations until confirm, otherwise re-syncs allocations and returnable-keg deposits; on a picked order, an added or raised line sends it back to confirmed for a re-pick, and staged excess flags a restock; returns ATP soft warnings",
  compensation: "Reverse with adjust_order_lines and the previous lines; a line added back takes the current price.",
  roles: [...salesRoles], requiresConfirmation: true,
  // Keep raw reasons replayable; the RPC trims and validates new writes after its request lookup.
  // A confirmed or picked order needs reasonCode (reason is then its optional note, required for
  // other); a submitted one takes reason alone. Omitting reasonCode sends the RPC the same
  // payload as before codes existed, so old requests replay unchanged.
  // The RPC owns which one the order's status needs; here a caller only learns it sent neither.
  input: z.object({
    orderId: z.string().uuid(),
    expectedLines: expectedLines.optional().describe("The complete reviewed order-line ID to ordered quantity map from get_order; required for a new adjustment, omitted only to replay a completed legacy request"),
    reasonCode: z.enum(ORDER_CHANGE_REASONS).optional().describe("Why a confirmed or picked order changed; required after confirm, refused before it"),
    reason: z.string().optional().describe("Why the lines changed; with reasonCode, an optional note (required for other)"),
    lines,
  }).refine(i => i.reasonCode !== undefined || (i.reason ?? "").length > 0, { path: ["reason"], message: "Give a reason or a reason code" }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("adjust_order_lines", {
    p_order: i.orderId, p_lines: toLines(i.lines), p_reason: i.reason ?? null, p_request_id: execution.requestId, p_reason_code: i.reasonCode,
    p_expected_lines: i.expectedLines,
  })),
});

defineCommand({
  name: "set_order_pickup", description: "Set pickup or delivery on an unshipped wholesale order without changing lines, prices or allocations; pickups are invoiced when shipped and never routed",
  compensation: "Reverse with set_order_pickup and the opposite value.",
  roles: [...salesRoles],
  input: z.object({ orderId: z.string().uuid(), pickup: z.boolean() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_order_pickup", {
    p_order: i.orderId, p_pickup: i.pickup, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "set_order_date_and_po", description: "Set the requested ship date, customer PO, ship-to and note of a submitted, confirmed or picked order without changing lines, prices or allocations; an omitted field keeps its saved value; the ship-to sets the destination state or country recorded when the order ships, and the address on the QuickBooks invoice, which automatic sales tax uses; an order for an unpackaged release cannot move before its ship date; change drafts with update_draft_order",
  compensation: "Reverse with set_order_date_and_po and the previous order details.",
  roles: [...salesRoles],
  input: z.object({
    orderId: z.string().uuid(),
    requestedShipDate: isoDate.nullable().optional().describe("The new requested ship date; null clears it"),
    poNumber: z.string().optional().describe("The new customer PO; blank clears it; a taproom transfer has none"),
    shipToId: z.string().uuid().optional().describe("Another ship-to of the same customer; a taproom transfer has none"),
    note: z.string().optional().describe("The new order note; blank clears it"),
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("set_order_date_and_po", {
    p_order: i.orderId, p_requested: i.requestedShipDate ?? null, p_clear_requested: i.requestedShipDate === null, p_po: i.poNumber ?? null,
    p_ship_to: i.shipToId ?? null, p_note: i.note ?? null, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "cancel_order", description: "Cancel an unshipped order and release its allocations; Warehouse may cancel only a taproom transfer",
  compensation: "Cannot be undone; a cancelled order is final, so start again with create_order, or create_replenishment_order for a taproom transfer.",
  // The RPC refuses Warehouse on a customer's order.
  roles: ["admin", "sales", "warehouse"], requiresConfirmation: true,
  input: z.object({ orderId: z.string().uuid(), reason: z.string().min(1).describe("Why the order is cancelled") }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("cancel_order", { p_order: i.orderId, p_reason: i.reason, p_request_id: execution.requestId })),
});

defineCommand({
  name: "confirm_restock", description: "Confirm staged quantities were put back; clears needs_restock; no ledger movement",
  compensation: "Cannot be undone; on an unshipped order, count the line again with record_pick.",
  roles: [...warehouseRoles],
  input: z.object({ orderId: z.string().uuid() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("confirm_restock", { p_order: i.orderId, p_request_id: execution.requestId })),
});

defineCommand({
  name: "resolve_short_pick", description: "Resolve one line counted below ordered after any pending put-back by adjusting the order down to the count; the missing quantity is cancelled, not backordered",
  compensation: "Reverse by raising the line with adjust_order_lines, then picking it again.",
  roles: [...warehouseRoles],
  input: z.object({
    orderId: z.string().uuid(), lineId: z.string().uuid().describe("The short order line"), qtyPicked: z.number().nonnegative().multipleOf(0.01).describe("Units counted; a whole number unless the brewery allows fractional quantities (then to two decimal places), and always whole for kegs"),
    ordered: reviewedOrdered,
    reason: z.string().trim().min(1).describe("Why the line came up short"), resolution: z.literal("adjust_down"),
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("resolve_short_pick", {
    p_order: i.orderId, p_line: i.lineId, p_qty_picked: i.qtyPicked, p_reason: i.reason, p_resolution: i.resolution, p_request_id: execution.requestId,
    p_qty_ordered: i.ordered,
  })),
});

defineCommand({
  name: "confirm_delivery", description: "Close a stop with accepted and refused quantities; invoice only accepted goods on delivery, never restore stock",
  compensation: "Cannot be undone; correct the beer with check_in_refused_return or return_shipment, or a mistaken refusal with correct_refused_delivery (Admin).",
  roles: [...warehouseRoles], requiresConfirmation: true,
  input: z.object({ deliveryId: z.string().uuid().describe("The delivery stop to close"), signedBy: z.string().trim().optional(),
    refused: z.array(z.object({ orderLineId: z.string().uuid(), qty: z.number().positive().multipleOf(0.01).describe("Units refused, to two decimal places; kegs must be whole") })).default([]),
    // Compatibility only: SQL replays completed old closed refusals, then rejects fresh ones.
    reason: z.enum([...REFUSAL_REASONS, "closed"]).optional().describe("Why goods were refused; closed only replays an old request"),
    note: z.string().optional(), transferRefused: z.boolean().default(false),
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("confirm_delivery", {
    p_delivery: i.deliveryId, p_signed_by: i.signedBy ?? "", p_request_id: execution.requestId,
    p_refused: i.refused.map((l) => ({ order_line_id: l.orderLineId, qty: l.qty })),
    p_reason: i.reason ?? null, p_note: i.note ?? null, p_transfer_refused: i.transferRefused,
  })),
});

const pickLines = z.array(z.object({ lineId: z.string().uuid().describe("The order line picked"), qty: z.number().nonnegative().multipleOf(0.01).describe("Units of the SKU counted as picked; a whole number unless the brewery allows fractional quantities (then to two decimal places), and always whole for kegs"), ordered: reviewedOrdered })).min(1);

defineCommand({
  name: "record_pick", description: "Record picked quantities per line after any pending put-back; order becomes picked once all lines are counted",
  compensation: "Enter the right counts with record_pick before the order ships.",
  roles: [...warehouseRoles],
  input: z.object({ orderId: z.string().uuid(), picks: pickLines }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_pick", {
    p_order: i.orderId, p_picks: i.picks.map(p => ({ line_id: p.lineId, qty_picked: p.qty, qty_ordered: p.ordered })), p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "ship_order", description: "Ship a picked order (refused while any line has no picked count): movements + allocation fulfillment + invoice (now, or deferred to confirm_delivery), one transaction; anything held back below picked flags a restock, and a wholesale line shipped below ordered needs a shortReason (saved as the line's short reason); returnable keg lines on a wholesale order post Shipped shells and warn, never refuse, when shells are short; on a taproom transfer they post Transferred out and Transferred in, with no warning. With shippedOn the removal, the invoice made at shipping and the shells are dated that earlier day",
  compensation: "Cannot be undone; use return_shipment for sold beer, or create_stock_transfer to bring back a taproom transfer.",
  roles: [...warehouseRoles], requiresConfirmation: true,
  input: z.object({
    orderId: z.string().uuid(), carrier: z.string().optional(), tracking: z.string().optional(),
    ship: z.array(z.object({ lineId: z.string().uuid().describe("The order line shipped"), qty: z.number().nonnegative().multipleOf(0.01).describe("Units of the SKU shipped on this line; a whole number unless the brewery allows fractional quantities (then to two decimal places), and always whole for kegs"),
      sources: z.array(z.object({ binId: z.string().uuid(), lotId: z.string().uuid().nullable().describe("The finished-goods lot shipped; null for stock with no lot"), qty: z.number().positive().multipleOf(0.01).describe("Units shipped from this bin and lot"), toBinId: z.string().uuid().optional() })).optional(),
      shortReason: z.string().trim().min(1).optional(), ordered: reviewedOrdered,
      picked: z.number().nonnegative().optional().describe("The line's qty_picked from get_order, even when shipping less; the save is refused if it has changed since; omit to save without this check"),
    })).min(1), invoiceTiming: z.enum(["now", "on_delivery"]).default("now"),
    shippedOn: isoDate.optional().describe("The brewery-local day the beer left; left out means today. Wholesale orders only for an earlier day: not in the future, not before the books opened, after the end of every filed report period, and with the beer on hand that day and every day since"),
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("ship_order", {
    p_order: i.orderId, p_ship: i.ship.map(s => ({ line_id: s.lineId, qty_shipped: s.qty, qty_ordered: s.ordered, qty_picked: s.picked, ...(s.shortReason === undefined ? {} : { short_reason: s.shortReason }), ...(s.sources === undefined ? {} : { sources: s.sources.map(a => ({ bin_id: a.binId, lot_id: a.lotId, qty: a.qty, to_bin_id: a.toBinId ?? null })) }) })),
    p_carrier: i.carrier ?? null, p_tracking: i.tracking ?? null, p_invoice_timing: i.invoiceTiming, p_shipped_on: i.shippedOn, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "release_allocation", description: "Release one open reservation so its quantity returns to ATP",
  compensation: "Reserve again with adjust_order_lines for an order line, or set_standing_allocation for a standing hold.",
  roles: [...salesRoles],
  input: z.object({ allocationId: z.string().uuid() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("release_allocation", { p_allocation: i.allocationId, p_request_id: execution.requestId })),
});

defineQuery({
  name: "get_shortfalls", description: "SKUs whose available-to-promise is negative, with on-hand, kegs on tap and open reservations",
  roles: [...readRoles],
  input: z.object({ skuId: z.string().uuid().optional() }),
  handler: async (ctx, i) => {
    // Read all rows being summed, not just PostgREST's first 1,000. Filtering
    // precedes pagination; deterministic keys keep each page disjoint.
    const [atp, onHand, allocs] = await Promise.all([
      completeRows("Reservations", start => {
        let q = ctx.db.from("atp").select("sku_id, qty, on_tap", { count: "exact" }).eq("brewery_id", ctx.breweryId).lt("qty", 0);
        if (i.skuId) q = q.eq("sku_id", i.skuId);
        return q.order("sku_id").range(start, start + PAGE_SIZE - 1);
      }),
      completeRows("Reservations", start => {
        let q = ctx.db.from("on_hand").select("sku_id, location_id, qty", { count: "exact" }).eq("brewery_id", ctx.breweryId);
        if (i.skuId) q = q.eq("sku_id", i.skuId);
        return q.order("sku_id").order("location_id").range(start, start + PAGE_SIZE - 1);
      }),
      completeRows("Reservations", start => {
        let q = ctx.db.from("allocations").select("id, sku_id, qty, source, ref", { count: "exact" }).eq("brewery_id", ctx.breweryId).eq("status", "open");
        if (i.skuId) q = q.eq("sku_id", i.skuId);
        return q.order("id").range(start, start + PAGE_SIZE - 1);
      }),
    ]);
    // Aggregate view lineage is not a reliable PostgREST relationship. Read
    // labels explicitly through the same tenant/RLS boundary in bounded batches.
    const refs = [...new Set(allocs.filter(a => a.source === "order_line").map(a => a.ref))];
    const [skus, lines] = await Promise.all([
      inChunks(atp.map(r => r.sku_id), async chunk => (await unwrap(ctx.db.from("skus").select("id, name").eq("brewery_id", ctx.breweryId).in("id", chunk))) ?? []),
      inChunks(refs, async chunk => (await unwrap(ctx.db.from("order_lines").select("id, order_id, orders(order_no)").eq("brewery_id", ctx.breweryId).in("id", chunk))) as unknown as { id: string; order_id: string; orders: { order_no: number } | null }[]),
    ]);
    const skuNames = new Map(skus.map(sku => [sku.id, sku.name]));
    const orderLines = new Map<string, { orderId: string; orderNo: number }>();
    for (const line of lines) if (line.orders) orderLines.set(line.id, { orderId: line.order_id, orderNo: line.orders.order_no });
    const sum = (rows: { sku_id: string; qty: number }[]) => rows.reduce((m, r) => m.set(r.sku_id, fromTicks(toTicks(m.get(r.sku_id) ?? 0) + toTicks(Number(r.qty)))), new Map<string, number>());
    const onHandBySku = sum(onHand), allocatedBySku = sum(allocs);
    const reservationsBySku = new Map<string, typeof allocs>();
    for (const allocation of allocs) {
      const rows = reservationsBySku.get(allocation.sku_id) ?? [];
      rows.push(allocation); reservationsBySku.set(allocation.sku_id, rows);
    }
    return atp.map(r => ({
      skuId: r.sku_id, skuName: skuNames.get(r.sku_id) ?? r.sku_id, atp: Number(r.qty),
      onHand: onHandBySku.get(r.sku_id) ?? 0, onTap: Number(r.on_tap), allocated: allocatedBySku.get(r.sku_id) ?? 0,
      reservations: (reservationsBySku.get(r.sku_id) ?? []).map(a => ({ id: a.id, source: a.source, ref: a.ref, qty: Number(a.qty), ...orderLines.get(a.ref) })),
    }));
  },
});

defineCommand({
  name: "return_shipment", description: "Return shipped beer at invoice prices and its destination, posting damaged beer to loss and full-keg shells as Returned up to the customer's recorded holding for that pool and size, without reducing the beer credit. Ordinary returns are limited to each line's qty_returnable. Use refusedDeliveryId for outstanding refusals billed at shipment only while the invoice is live and not written off, including the one-way keg fee. For voided, deleted or written-off invoices use check_in_refused_return without a credit. Deposit-only refunds need no location or reason; returnEmptyKegs optionally checks empties into locationId and binId with the refund atomically",
  compensation: "Cannot be undone; bill the beer again on a new order.",
  roles: [...salesRoles], requiresConfirmation: true,
  input: z.object({
    invoiceId: z.string().uuid(), refusedDeliveryId: z.string().uuid().optional(), locationId: z.string().uuid().optional(), reason: z.enum(["damaged", "wrong_item", "unsold"]).optional().describe("Why the beer came back; a deposit-only refund needs none"),
    returnEmptyKegs: z.boolean().default(false), binId: z.string().uuid().optional(),
    lines: z.array(z.object({ invoiceLineId: z.string().uuid(), qty: z.number().positive().multipleOf(0.01).describe("Units returned on this invoice line, to two decimals; kegs must be whole unless the remaining shipped source quantity, or older shipmentless invoice balance, is fractional"), sources: z.array(z.object({ movementId: z.string().uuid(), binId: z.string().uuid(), qty: z.number().positive().multipleOf(0.01).describe("Units returned from this shipped movement into this bin, to two decimals; kegs must be whole unless this source has a fractional remaining quantity") })).optional() })).min(1),
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("return_shipment", {
    p_invoice: i.invoiceId, p_lines: i.lines.map(l => ({ invoice_line_id: l.invoiceLineId, qty: l.qty, ...(l.sources === undefined ? {} : { sources: l.sources.map(a => ({ movement_id: a.movementId, bin_id: a.binId, qty: a.qty })) }) })),
    p_refused_delivery: i.refusedDeliveryId, p_location: i.locationId ?? null, p_reason: i.reason ?? null, p_return_empty: i.returnEmptyKegs, p_bin: i.binId ?? null, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "reorder_refused_delivery", description: "Create one editable draft for a shipped order's refused quantities, less any an Admin corrected to delivered, preserving customer, ship-to, fulfillment source, pickup, customer PO and note; capture current prices; a second reorder of the same order is refused",
  compensation: "Reverse with cancel_order on the new draft; the shipped order cannot be reordered a second time.",
  roles: [...salesRoles],
  input: z.object({ orderId: z.string().uuid() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("reorder_refused_delivery", { p_order: i.orderId, p_request_id: execution.requestId })),
});

defineCommand({
  name: "create_credit_memo", description: "Credit an invoice up to each line's qty_returnable: negative lines at original prices + return_in movements. Use return_shipment with refusedDeliveryId for refused beer. Full returnable kegs coming back with beer post Returned shells up to the customer's recorded holding for that pool and size, without reducing the beer credit; deposit-only refunds do not",
  compensation: "Cannot be undone; bill the beer again on a new order.",
  roles: [...salesRoles], requiresConfirmation: true,
  input: z.object({
    invoiceId: z.string().uuid(), locationId: z.string().uuid(), reason: z.string().min(1).describe("Why the invoice is credited"),
    lines: z.array(z.object({ invoiceLineId: z.string().uuid(), qty: z.number().positive().multipleOf(0.01).describe("Units returned on this invoice line, to two decimals; kegs must be whole unless the remaining shipped source quantity, or older shipmentless invoice balance, is fractional"), sources: z.array(z.object({ movementId: z.string().uuid(), binId: z.string().uuid(), qty: z.number().positive().multipleOf(0.01).describe("Units returned from this shipped movement into this bin, to two decimals; kegs must be whole unless this source has a fractional remaining quantity") })).optional() })).min(1),
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("create_credit_memo", {
    p_invoice: i.invoiceId, p_lines: i.lines.map(l => ({ invoice_line_id: l.invoiceLineId, qty: l.qty, ...(l.sources === undefined ? {} : { sources: l.sources.map(a => ({ movement_id: a.movementId, bin_id: a.binId, qty: a.qty })) }) })),
    p_location: i.locationId, p_reason: i.reason, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "create_replenishment_order", description: "Create a confirmed taproom transfer order from par-gap quantities",
  compensation: "Reverse with cancel_order.",
  roles: ["admin", "sales", "warehouse"],
  input: z.object({ fromLocationId: z.string().uuid(), toLocationId: z.string().uuid(), lines }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("create_replenishment_order", {
    p_from: i.fromLocationId, p_to: i.toLocationId, p_lines: toLines(i.lines), p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "record_historical_order", description: "Admin only: record an order picked up before the books opened as shipped, picked up and paid at the given prices; writes no stock or deposits, records each one-way keg line's sale channel fee on the line but bills no fee line, and its invoice is never sent to QuickBooks",
  compensation: "Cannot be undone; a historical order cannot be cancelled or returned.",
  roles: ["admin"],
  input: z.object({
    customerId: z.string().uuid(), shipToId: z.string().uuid(), pickedUpOn: isoDate, note: z.string().optional(),
    lines: z.array(z.object({ skuId: z.string().uuid(), qty: z.number().positive().multipleOf(0.01).describe("Units of the SKU picked up"), unitPriceCents: cents })).min(1),
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_historical_order", {
    p_brewery: ctx.breweryId, p_customer: i.customerId, p_ship_to: i.shipToId, p_picked_up_on: i.pickedUpOn,
    p_lines: i.lines.map(l => ({ sku_id: l.skuId, qty: l.qty, unit_price_cents: l.unitPriceCents })),
    p_note: i.note ?? null, p_request_id: execution.requestId,
  })),
});

// ---- queries ----

/** Who an order is for, as orderParty names it. */
export const ORDER_PARTY = "customers(name), to_location:locations!orders_to_location_id_brewery_id_fkey(name)";

defineQuery({
  name: "list_orders", description: "Orders newest-first with each one's customer or destination taproom and delivery stop outcome, optionally by status (delivered: shipped orders whose stop closed delivered or partly delivered) and customer. With customerId, each row also includes order_lines with qty_ordered and skus (name, brands.name and formats.name); without it, order_lines is omitted",
  roles: [...readRoles],
  input: numberedHistorySchema({ customerId: z.string().uuid().optional(), status: z.enum(ORDER_FILTERS).optional().describe("Only orders in this status; delivered means shipped with the stop closed delivered or partly delivered") }),
  handler: async (ctx, i) => {
    // Delivered is not an orders.status; it is a shipped order whose stop closed delivered or partial (#1483).
    const lines = i.customerId ? ", order_lines(qty_ordered, skus(name, brands(name), formats(name)))" : "";
    let q = ctx.db.from("orders").select((i.status === "delivered" ? `*, ${ORDER_PARTY}, shipments!inner(deliveries!inner(outcome))` : `*, ${ORDER_PARTY}, shipments(deliveries(outcome))`) + lines, { count: i.page === undefined ? undefined : "exact" })
      .eq("brewery_id", ctx.breweryId).limit(i.limit + 1);
    if (i.status === "delivered") q = q.eq("status", "shipped").in("shipments.deliveries.outcome", ["delivered", "partial"]);
    else if (i.status) q = q.eq("status", i.status);
    if (i.customerId) q = q.eq("customer_id", i.customerId);
    return readHistory(q, i);
  },
});

export type OrderCogs = {
  cost_cents: number;
  revenue_cents: number;
  uncosted_qty: number;
  margin_pct: number | null;
  /** True when the order has sale-removal ledger rows, even if every unit was returned. */
  has_sale_movements: boolean;
};

defineQuery({
  name: "get_order_cogs", description: "What the shipped beer on one order cost (frozen packaging-close cost of its lots, returns netted out), its revenue at the order-line prices, and the margin percent; margin is null while any shipped unit has no cost",
  roles: [...salesRoles],
  input: z.object({ orderId: z.string().uuid() }),
  handler: async (ctx, i): Promise<OrderCogs> => {
    const order = await unwrap(ctx.db.from("orders").select("id").eq("brewery_id", ctx.breweryId).eq("id", i.orderId).maybeSingle());
    if (!order) throw new CommandError("Order not found", 404, "not_found");
    const [costs, prices] = await Promise.all([
      completeRows("Order cost", start => ctx.db.from("order_line_cogs").select("sku_id, qty, cost_cents, uncosted_qty", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("order_id", i.orderId).order("sku_id").range(start, start + PAGE_SIZE - 1)),
      completeRows("Order lines", start => ctx.db.from("order_lines").select("sku_id, unit_price_cents", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("order_id", i.orderId).order("sku_id").range(start, start + PAGE_SIZE - 1)),
    ]);
    // Revenue prices the units still sold (shipped minus returned), not invoice lines: a deferred-invoice order has none yet.
    const price = new Map(prices.map(p => [p.sku_id, p.unit_price_cents]));
    const rows = costs;
    const cost_cents = rows.reduce((n, r) => n + Number(r.cost_cents), 0);
    const revenue_cents = rows.reduce((n, r) => n + orderLineCents(Number(r.qty), price.get(r.sku_id) ?? 0), 0);
    const uncosted_qty = rows.reduce((n, r) => n + Number(r.uncosted_qty), 0);
    // A partial cost must never read as a full one, so any uncosted unit withholds the margin.
    const margin_pct = uncosted_qty > 0 || revenue_cents <= 0 ? null : Math.round((revenue_cents - cost_cents) / revenue_cents * 1000) / 10;
    // The view retains each sale's SKU row after a full return; no rows means no sale stock was recorded.
    return { cost_cents: Math.round(cost_cents), revenue_cents, uncosted_qty: Math.round(uncosted_qty * 100) / 100, margin_pct, has_sale_movements: costs.length > 0 };
  },
});

defineQuery({
  name: "get_order", description: "One order with lines (each SKU with its brand name and alias, and format name, package facts and pallet fit, and its barrels per unit), keg deposits, events, the names of SKUs only the events mention, shipment with its invoice, brewery ATP, physical on-hand stock and open outgoing stock-transfer commitments at its fulfillment source",
  roles: [...readRoles],
  input: z.object({ orderId: z.string().uuid() }),
  handler: async (ctx, i) => {
    const [order, lines, events, shipment, deposits] = await Promise.all([
      unwrap(ctx.db.from("orders").select(`*, ${ORDER_PARTY}, sale_channels(name), ship_tos(label, country, city, state)`)
        .eq("brewery_id", ctx.breweryId).eq("id", i.orderId).single()),
      completeRows("Order lines", start => ctx.db.from("order_lines").select("*, skus(name, brands(name, alias), formats(name, package_type, keg_size, units_per_case, pallet_fit), format_volume:format_volumes(bbl_per_unit))", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("order_id", i.orderId).order("sku_id").range(start, start + PAGE_SIZE - 1)),
      completeRows("Order history", start => ctx.db.from("order_events").select("*", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("order_id", i.orderId).order("created_at").order("id").range(start, start + PAGE_SIZE - 1)),
      unwrap(ctx.db.from("shipments").select("*, deliveries(outcome), invoices(id, invoice_no)").eq("order_id", i.orderId).maybeSingle()),
      completeRows("Order deposits", start => ctx.db.from("order_deposit_lines")
        .select("id, order_line_id, description, qty_ordered, unit_price_cents, amount_cents", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("order_id", i.orderId).order("id").range(start, start + PAGE_SIZE - 1)),
    ]);
    if (!order) throw new CommandError("Order not found", 404, "not_found");
    // Both aggregate views have one row per selected key. Restrict each request
    // to this order's SKUs in bounded batches so PostgREST's row cap cannot turn
    // an omitted balance into a false zero on the confirmation screen.
    const skuIds = [...new Set(lines.map((line: { sku_id: string }) => line.sku_id))];
    // A SKU an adjustment removed is on no line now, so the history needs its name read here.
    const removedSkuIds = adjustedSkuIds(events).filter(id => !skuIds.includes(id));
    const [eventSkus, atp, sourceOnHand, outgoing] = await Promise.all([
      inChunks(removedSkuIds, async batch => (await unwrap(ctx.db.from("skus").select("id, name, brands(name, alias), formats(name)").eq("brewery_id", ctx.breweryId).in("id", batch).limit(batch.length))) ?? []),
      inChunks(skuIds, async batch => (await unwrap(ctx.db.from("atp").select("brewery_id, sku_id, qty").eq("brewery_id", ctx.breweryId).in("sku_id", batch))) ?? []),
      inChunks(skuIds, async batch => (await unwrap(ctx.db.from("on_hand").select("sku_id, qty").eq("brewery_id", ctx.breweryId)
        .eq("location_id", order.from_location_id).in("sku_id", batch))) ?? []),
      inChunks(skuIds, batch => completeRows("Outgoing beer transfers", start => ctx.db.from("stock_transfer_lines")
        .select("sku_id, qty, qty_picked, stock_transfers!inner(status)", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).in("sku_id", batch).eq("stock_transfers.from_location_id", order.from_location_id)
        .in("stock_transfers.status", OPEN_STOCK_TRANSFER_STATUSES).order("id").range(start, start + PAGE_SIZE - 1))),
    ]);
    const committedTicks = new Map<string, number>();
    for (const line of outgoing) {
      committedTicks.set(line.sku_id!, (committedTicks.get(line.sku_id!) ?? 0) + toTicks(stockTransferOpenQty(line)));
    }
    const sourceTransferCommitted = [...committedTicks].map(([sku_id, qty]) => ({ sku_id, qty: fromTicks(qty) }));
    return {
      order, events, eventSkus, shipment, atp, sourceOnHand, sourceTransferCommitted, deposits,
      // Undefined for a format with no volume yet, which the ledger preview leaves blank.
      lines: lines.map(line => ({ ...line, bbl_per_unit: line.skus?.format_volume?.bbl_per_unit ?? undefined })),
    };
  },
});

/** Changes made after confirm (Phase C of docs/plans/portal-release-windows.md): every
 *  lines_adjusted event with a reason code and every short pick, newest first. order_change_rows takes the
 *  filters as arguments, so they apply before rows are built. */
defineQuery({
  name: "list_order_changes", description: "Changes made to confirmed or picked orders, short picks included, newest first, one page at a time: each with its order, customer, staff member, reason code, note and per-SKU quantity change (empty for an older short pick, which did not record it); filter by reason code, staff member or customer",
  roles: [...salesRoles],
  input: z.object({
    ...historyInput,
    reasonCode: z.enum(ORDER_CHANGE_FILTERS).optional().describe("Only changes with this reason code; short_pick is a line the warehouse counted short"),
    staffId: z.string().uuid().optional().describe("Only changes this staff member made (user id)"),
    customerId: z.string().uuid().optional(),
  }),
  handler: async (ctx, i) => historyResult(await unwrap(newestFirst(ctx.db.rpc("order_change_rows", {
    p_brewery: ctx.breweryId, p_reason_code: i.reasonCode, p_actor: i.staffId, p_customer: i.customerId,
  }).select().limit(i.limit + 1), i.cursor)) as HistoryRow[], i.limit),
});

/** Buyer questions about invoices (Program 10 task 8): unanswered first. */
defineQuery({
  name: "list_invoice_questions", description: "Questions buyers raised from the portal about invoices, unanswered first; invoiceId narrows to one invoice",
  roles: [...salesRoles],
  input: z.object({ invoiceId: z.string().uuid().optional() }),
  handler: (ctx, i) => {
    let q = ctx.db.from("invoice_questions").select("*, invoices(invoice_no), customers(name)").eq("brewery_id", ctx.breweryId);
    if (i.invoiceId) q = q.eq("invoice_id", i.invoiceId);
    return unwrap(q.order("answered_at", { ascending: true, nullsFirst: true }).order("created_at", { ascending: false }).order("id"));
  },
});

defineCommand({
  name: "resolve_invoice_question", description: "Mark a buyer's invoice question answered (the reply happens off-system); clears its sales Today row",
  compensation: "Cannot be undone; the buyer can ask again with raise_invoice_question.",
  roles: [...salesRoles],
  input: z.object({ questionId: z.string().uuid() }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("resolve_invoice_question", { p_brewery: ctx.breweryId, p_question: i.questionId, p_request_id: execution.requestId })),
});

// Payments recorded in MGR (#1045, docs/plans/invoice-local-payments.md). The
// RPCs hold every rule: only an invoice QuickBooks never received, no more
// than the balance, no future received date in the brewery's zone.
defineCommand({
  name: "record_invoice_payment", description: "Record a payment received outside QuickBooks on an invoice QuickBooks never received; paid in full marks the invoice paid on the latest received day of its payments; returns the remaining balance",
  compensation: "Reverse with void_invoice_payment.",
  roles: [...salesRoles],
  input: z.object({
    invoiceId: z.string().uuid(), amountCents: z.number().int().positive().max(PG_INT_MAX), receivedOn: isoDate,
    method: z.enum(PAYMENT_METHODS), reference: z.string().trim().max(200).optional(),
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("record_invoice_payment", {
    p_brewery: ctx.breweryId, p_invoice: i.invoiceId, p_amount_cents: i.amountCents, p_received_on: i.receivedOn,
    p_method: i.method, p_reference: i.reference ?? null, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "void_invoice_payment", description: "Void a payment recorded in MGR with a reason, the only correction; the payment row is kept, and an invoice that drops below its total is no longer paid; returns the balance",
  compensation: "Cannot be undone; enter the payment again with record_invoice_payment.",
  roles: [...salesRoles], requiresConfirmation: true,
  input: z.object({ paymentId: z.string().uuid(), reason: z.string().trim().min(1).max(500).describe("Why the payment is voided") }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("void_invoice_payment", {
    p_brewery: ctx.breweryId, p_payment: i.paymentId, p_reason: i.reason, p_request_id: execution.requestId,
  })),
});

defineQuery({
  name: "daily_pick_sheet", description: "Confirmed/picked orders grouped by requested ship date with lines (each SKU with its brand name and alias, and format name)",
  roles: [...readRoles],
  input: z.object({ date: isoDate.optional().describe("Only orders requested to ship on this day") }),
  // Paged past PostgREST's 1000-row cap (#759); without a date this is every
  // confirmed/picked order. id breaks ship-date ties so pages never overlap.
  handler: (ctx, i) => completeRows("Pick sheet", start => {
    let q = ctx.db.from("orders")
      .select(`*, ${ORDER_PARTY}, order_lines(*, skus(name, brands(name, alias), formats(name)))`, { count: "exact" })
      .eq("brewery_id", ctx.breweryId).in("status", ["confirmed", "picked"]);
    if (i.date) q = q.eq("requested_ship_date", i.date);
    return q.order("requested_ship_date", { ascending: true }).order("id").range(start, start + PAGE_SIZE - 1);
  }),
});

// Both invoice reads use the same current connection and exact successful push provenance.
async function invoiceStaffLinks(ctx: Ctx, invoices: (QboInvoiceIdentity & { id: string })[]) {
  if (!invoices.length || !hasAnyRole(ctx.roles, ["admin", "sales"])) return new Map(invoices.map(invoice => [invoice.id, null]));
  const connection = await runCommand("get_qbo_connection", {}, ctx) as QboStaffConnection;
  const pushes = connection.connected && connection.connectionId && connection.realmId
    ? await completeRows("Invoice provider identities", start => ctx.db.from("qbo_pushes")
      .select("id,invoice_id,connection_id,realm_id,qbo_entity_id", { count: "exact" })
      .eq("brewery_id", ctx.breweryId).eq("connection_id", connection.connectionId!).eq("realm_id", connection.realmId!)
      .eq("status", "pushed").eq("entity_type", "Invoice").in("invoice_id", invoices.map(invoice => invoice.id))
      .order("id").range(start, start + PAGE_SIZE - 1)) as (QboPushedIdentity & { invoice_id: string })[] : [];
  const pushByEntity = new Map(pushes.map(push => [`${push.invoice_id}:${push.qbo_entity_id}`, push]));
  return new Map(invoices.map(invoice => [invoice.id, qboStaffInvoiceLink(invoice, ctx.roles, connection,
    pushByEntity.get(`${invoice.id}:${invoice.qbo_invoice_id}`))]));
}

type InvoicePushFacts = { has_pending_push: boolean; was_pushed: boolean; never_sent: boolean };

/** Each invoice's pending and successful QuickBooks pushes, by invoice id, and
 *  whether MGR knows it never sent the pending one; an invoice with neither
 *  push is absent. Read through invoice_push_facts, because
 *  qbo_pushes is readable by Admin and Sales only and Warehouse also reads
 *  invoices: without the facts, a pending or earlier-pushed invoice would look
 *  ledger-owned to Warehouse (invoiceLedgerOwnsBalance, #1045). */
async function invoicePushFacts(ctx: Ctx, invoiceIds: string[]) {
  const rows = await unwrap(ctx.db.rpc("invoice_push_facts", { p_brewery: ctx.breweryId, p_invoices: invoiceIds }));
  // A set-returning RPC answers [] for no rows; data is null only beside an error, which unwrap threw.
  return new Map<string, InvoicePushFacts>(rows!.map(({ invoice_id, ...facts }) => [invoice_id, facts]));
}

defineQuery({
  name: "list_invoices", description: "Invoices and credit memos with current total plus frozen local subtotal and the sum of payments recorded in MGR, newest first; optionally only unpaid invoices, overdue invoices or documents not sent to QuickBooks. Overdue includes only known positive balances due before today in the brewery's time zone. Unpaid also includes unknown QuickBooks balances until marked paid.",
  roles: [...readRoles],
  input: numberedHistorySchema({
    customerId: z.string().uuid().optional(),
    status: z.enum(["unpaid", "overdue", "unsent"]).optional().describe("unpaid: invoices not written off, voided or deleted, with a positive QuickBooks balance or, when not marked paid, a positive local balance or unknown provider-owned balance. overdue: unpaid invoices with a known positive balance due before today in the brewery's time zone. unsent: invoices and credit memos never pushed, with a failed push, or with an unconfirmed push, not written off and with no payment recorded in MGR. A credit memo is also left out when the sale it credits has such a payment or was written off, voided or deleted, unless its own push is unconfirmed"),
  }),
  handler: async (ctx, i) => {
    let q = ctx.db.from("invoices").select("*, has_qbo_credit_push, customers(name)", { count: i.page === undefined ? undefined : "exact" }).eq("brewery_id", ctx.breweryId).limit(i.limit + 1);
    if (i.customerId) q = q.eq("customer_id", i.customerId);
    // The computed field reuses ledger totals and push ownership before either paging mode.
    if (i.status === "unpaid" || i.status === "overdue") q = q.eq("kind", "invoice").is("written_off_at", null).eq("qbo_remote_state", "live")
      // The part of invoice_has_unpaid_balance that needs only this row, so Postgres skips the function for paid invoices.
      .or("qbo_balance_cents.gt.0,and(qbo_balance_cents.is.null,paid_at.is.null)")
      .eq("invoice_has_unpaid_balance", true);
    if (i.status === "overdue") q = q.lt("due_on", await breweryToday(ctx)).eq("invoice_balance_unknown", false);
    // The computed fields hold the payments and the credited sales for which start_qbo_push refuses a document.
    // A credit memo with a pending push has no block: that push can still be retried, so it stays listed.
    if (i.status === "unsent") q = q.in("qbo_sync_status", ["pending", "push_failed"]).is("written_off_at", null)
      .eq("invoice_has_mgr_payment", false).is("credited_sale_block", null);
    const page = await readHistory<HistoryRow & QboInvoiceIdentity & { qbo_total_cents: number | null }>(q, i);
    const invoices = page.rows;
    const ids = invoices.map(inv => inv.id);
    const staffLinksPromise = invoiceStaffLinks(ctx, invoices);
    const [totals, pushes] = ids.length ? await Promise.all([
      unwrap(ctx.db.from("invoice_totals").select("invoice_id, subtotal_cents, local_paid_cents, local_credit_cents").in("invoice_id", ids)) as PromiseLike<{ invoice_id: string; subtotal_cents: number; local_paid_cents: number; local_credit_cents: number }[]>,
      invoicePushFacts(ctx, ids),
    ]) : [[], new Map<string, InvoicePushFacts>()];
    const staffLinks = await staffLinksPromise;
    const totalsById = new Map(totals.map(t => [t.invoice_id, t]));
    return { ...page, rows: invoices.map(inv => {
      const { subtotal_cents = 0, local_paid_cents = 0, local_credit_cents = 0 } = totalsById.get(inv.id) ?? {};
      const push = pushes.get(inv.id);
      return { ...inv, subtotal_cents, total_cents: invoiceCurrentTotalCents(inv, subtotal_cents), local_paid_cents, local_credit_cents,
        has_pending_qbo_push: push?.has_pending_push ?? false, was_pushed_to_qbo: push?.was_pushed ?? false, qbo_push_never_sent: push?.never_sent ?? false, quickbooks_link: staffLinks.get(inv.id) ?? null };
    }) };
  },
});

/** Follow the original line in either direction. A memo can cover several lines of one sale. */
async function invoiceRelations(ctx: Ctx, kind: QboInvoiceIdentity["kind"], lines: { id: string | null; credited_invoice_line_id: string | null }[]) {
  const memo = kind === "credit_memo";
  const ids = lines.flatMap(line => (memo ? line.credited_invoice_line_id : line.id) ?? []);
  const matches = await inChunks(ids, batch => completeRows("Related invoice lines", start => ctx.db.from("invoice_lines")
    .select("id, invoices!inner(id, invoice_no, kind)", { count: "exact" }).eq("brewery_id", ctx.breweryId)
    .in(memo ? "id" : "credited_invoice_line_id", batch).order("id").range(start, start + PAGE_SIZE - 1)));
  const documents = new Map(matches.map(({ invoices }) => [invoices.id, invoices]));
  return [...documents.values()].sort((a, b) => (a.invoice_no ?? Infinity) - (b.invoice_no ?? Infinity));
}

defineQuery({
  name: "get_invoice", description: "One invoice with its lines (each SKU with its brand and format), the order it bills, the brewery's name and the address it prints on invoices, recorded payments and the customer's last unvoided payment method. relatedDocuments lists the id, kind and invoice_no of each linked credit memo or, for a credit memo, the invoice it credits. Each line includes qty_creditable after prior credits and qty_returnable for ordinary returns, excluding outstanding refusals billed at shipment. On a credit memo, creditedSalePaid is true when the sale it credits has an unvoided payment recorded in MGR, and creditedSaleClosed when that sale was written off, voided or deleted; either blocks a new QuickBooks push of the memo. Both are false while hasPendingPush is true, because that push can still be retried. pushNeverSent is true when MGR knows it sent QuickBooks nothing for that pending push, so start_over_invoice_push can close it",
  roles: [...readRoles],
  input: z.object({ invoiceId: z.string().uuid() }),
  handler: async (ctx, i) => {
    const [invoice, invLines, pushes, paymentRows, totals] = await Promise.all([
      unwrap(ctx.db.from("invoices").select("*, has_qbo_credit_push, credited_sale_block, breweries(name, invoice_address), customers(id,name,qbo_customer_id,qbo_realm_id), shipments(orders(id, order_no), deliveries(id))").eq("id", i.invoiceId).eq("brewery_id", ctx.breweryId).single()),
      completeRows("Invoice lines", start => ctx.db.from("invoice_lines_with_returns").select("*, skus(name, brands(name, alias), formats(name, package_type)), order_lines(sku_id)", { count: "exact" })
        .eq("invoice_id", i.invoiceId).eq("brewery_id", ctx.breweryId).order("kind").order("id").range(start, start + PAGE_SIZE - 1)),
      invoicePushFacts(ctx, [i.invoiceId]),
      // A void is its own row. PostgREST embeds it as one object or null, since
      // (brewery_id, payment_id) is unique; the generated types still say an array.
      completeRows("Invoice payments", start => ctx.db.from("invoice_payments")
        .select("id, amount_cents, received_on, method, reference, invoice_payment_voids(reason)", { count: "exact" })
        .eq("invoice_id", i.invoiceId).eq("brewery_id", ctx.breweryId)
        .order("received_on", { ascending: false }).order("id").range(start, start + PAGE_SIZE - 1)),
      unwrap(ctx.db.from("invoice_totals").select("local_credit_cents").eq("invoice_id", i.invoiceId).eq("brewery_id", ctx.breweryId).single()),
    ]);
    if (!invoice) throw new Error("Invoice not found");
    const [staffLinks, relatedDocuments, lastPayment] = await Promise.all([
      invoiceStaffLinks(ctx, [invoice]),
      invoiceRelations(ctx, invoice.kind, invLines),
      // Record payment starts on the method this customer last paid with, on any invoice;
      // a voided payment was a mistake and never sets it (#1506).
      unwrap(ctx.db.from("invoice_payments").select("method, invoices!inner(customer_id), invoice_payment_voids(id)")
        .eq("brewery_id", ctx.breweryId).eq("invoices.customer_id", invoice.customer_id).is("invoice_payment_voids", null)
        .order("received_on", { ascending: false }).order("recorded_at", { ascending: false }).limit(1)),
    ]);
    const payments = paymentRows.map(({ invoice_payment_voids: voids, ...payment }) => ({ ...payment, void: voids as unknown as { reason: string } | null }));
    const push = pushes.get(invoice.id);
    return { invoice, lines: invLines, payments,
      localPaidCents: payments.reduce((sum, payment) => payment.void ? sum : sum + payment.amount_cents, 0),
      localCreditCents: totals!.local_credit_cents!, relatedDocuments,
      creditedSalePaid: invoice.credited_sale_block === "paid", creditedSaleClosed: invoice.credited_sale_block === "closed",
      hasPendingPush: push?.has_pending_push ?? false, wasPushedToQbo: push?.was_pushed ?? false, pushNeverSent: push?.never_sent ?? false,
      quickbooksLink: staffLinks.get(invoice.id) ?? null,
      lastPaymentMethod: (lastPayment as { method: PaymentMethod }[])[0]?.method ?? null };
  },
});

defineQuery({
  name: "replenishment_suggestions", description: "Per-taproom par gap for each active SKU with a par: par − on-hand − on order (submitted, confirmed and picked taproom orders plus submitted, picked and in-transit stock transfers to that taproom). Suggested quantities round up to whole units for kegs and where the brewery does not allow fractions. elsewhere is what each other location holds less what its open stock transfers will take, and available is what is still unpromised across the brewery, below zero when short",
  roles: [...readRoles],
  input: z.object({ locationId: z.string().uuid() }),
  handler: async (ctx, i) => {
    const [brewery, pars, openLines] = await Promise.all([
      unwrap(ctx.db.from("breweries").select("fractional_order_quantities").eq("id", ctx.breweryId).single()),
      // A SKU switched off in Catalog keeps its par row but is not restocked (#2878).
      completeRows("Taproom pars", start => ctx.db.from("taproom_pars")
        .select("sku_id, par_qty, skus!inner(name, formats(package_type))", { count: "exact" })
        .eq("skus.active", true).eq("brewery_id", ctx.breweryId).eq("location_id", i.locationId)
        .order("sku_id").range(start, start + PAGE_SIZE - 1)),
      completeRows("Open taproom orders", start => ctx.db.from("order_lines")
        .select("id, sku_id, qty_ordered, qty_picked, orders!inner()", { count: "exact" }).eq("brewery_id", ctx.breweryId)
        .eq("orders.kind", "taproom_transfer").eq("orders.to_location_id", i.locationId).in("orders.status", ["submitted", "confirmed", "picked"])
        .order("id").range(start, start + PAGE_SIZE - 1)),
    ]);
    const onOrderTicks = new Map<string, number>();
    const addIncoming = (skuId: string, qty: number) => onOrderTicks.set(skuId, (onOrderTicks.get(skuId) ?? 0) + toTicks(qty));
    // An order lowered after picking leaves the excess at the source.
    for (const line of openLines) addIncoming(line.sku_id, Math.min(line.qty_picked ?? line.qty_ordered, line.qty_ordered));
    const skuIds = pars.map(p => p.sku_id);
    const [transferLines, stock, unpromised] = await Promise.all([
      inChunks(skuIds, batch => completeRows("Open beer transfers", start => ctx.db.from("stock_transfer_lines")
        .select("sku_id, qty, qty_picked, stock_transfers!inner(status, from_location_id, to_location_id)", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).in("sku_id", batch)
        .in("stock_transfers.status", OPEN_STOCK_TRANSFER_STATUSES).order("id").range(start, start + PAGE_SIZE - 1))),
      inChunks(skuIds, batch => completeRows("Stock by location", start => ctx.db.from("on_hand")
        .select("sku_id, location_id, qty", { count: "exact" }).eq("brewery_id", ctx.breweryId).in("sku_id", batch)
        .order("sku_id").order("location_id").range(start, start + PAGE_SIZE - 1))),
      inChunks(skuIds, async batch => (await unwrap(ctx.db.from("atp").select("sku_id, qty").eq("brewery_id", ctx.breweryId).in("sku_id", batch))) ?? []),
    ]);
    const stockOf = Map.groupBy(stock, row => row.sku_id), availableOf = new Map(unpromised.map(row => [row.sku_id, row.qty]));
    // Open transfers stay on hand until receipt, but their source cannot send that beer twice.
    const leavingTicks = new Map<string, number>();
    const leavingKey = (locationId: string, skuId: string) => `${locationId}|${skuId}`;
    for (const line of transferLines) {
      const moving = stockTransferOpenQty(line);
      if (line.stock_transfers.to_location_id === i.locationId) addIncoming(line.sku_id!, moving);
      const key = leavingKey(line.stock_transfers.from_location_id, line.sku_id!);
      leavingTicks.set(key, (leavingTicks.get(key) ?? 0) + toTicks(moving));
    }
    return pars.map(p => {
      const held = stockOf.get(p.sku_id) ?? [];
      const onHand = held.find(row => row.location_id === i.locationId)?.qty ?? 0;
      const elsewhere = held.filter(row => row.location_id !== i.locationId).map(row => ({
        locationId: row.location_id, qty: Math.max(0, fromTicks(toTicks(row.qty) - (leavingTicks.get(leavingKey(row.location_id, p.sku_id)) ?? 0))),
      }));
      const onOrder = onOrderTicks.get(p.sku_id) ?? 0;
      const gap = Math.max(0, fromTicks(toTicks(p.par_qty) - toTicks(onHand) - onOrder));
      const fractional = brewery!.fractional_order_quantities && p.skus.formats.package_type !== "keg";
      return { skuId: p.sku_id, sku: p.skus.name, par: p.par_qty, onHand, onOrder: fromTicks(onOrder), suggested: fractional ? gap : Math.ceil(gap),
        available: availableOf.get(p.sku_id) ?? 0, elsewhere };
    });
  },
});

export type ShipSources = { stock: import("./inventory").BinMoveStock[]; bins: { id: string; name: string; location_id: string }[]; destinationBins: { id: string; name: string; location_id: string }[] };
defineQuery({
  name: "get_order_ship_sources", description: "Recorded source bins and lots holding an order's SKUs at its source, for Pick and Ship; no customer recall contact data",
  roles: [...warehouseRoles], input: z.object({ orderId: z.string().uuid() }),
  handler: async (ctx, i) => {
    const order = await unwrap(ctx.db.from("orders").select("from_location_id,to_location_id,order_lines(sku_id)").eq("id", i.orderId).eq("brewery_id", ctx.breweryId).single());
    if (!order) throw new Error("Order not found");
    const [stock, bins, destinationBins] = await Promise.all([
      runCommand("get_bin_move_stock", { locationId: order.from_location_id }, ctx) as Promise<ShipSources["stock"]>,
      runCommand("list_bins", { locationId: order.from_location_id }, ctx) as Promise<ShipSources["bins"]>,
      order.to_location_id ? runCommand("list_bins", { locationId: order.to_location_id }, ctx) as Promise<ShipSources["bins"]> : [],
    ]);
    const skus = new Set(order.order_lines.map((l: { sku_id: string }) => l.sku_id));
    return { stock: stock.filter(s => s.kind === "sku" && skus.has(s.stock_id)), bins, destinationBins };
  },
});

type ShippedShell = { sku_id: string; order_line_id: string; pool_id: string; keg_size: string };
export type ReturnSource = { id: string; sku_id: string; qty: number; qty_returnable: number; package_type: "keg" | "can" | "bottle"; lot_id: string | null; location_id: string; lots: { code: string } | null; bins: { name: string } | null; shell?: ShippedShell };
defineQuery({
  name: "get_invoice_return_sources", description: "Shipped sources with beer left to return: qty_returnable is the shipped quantity less earlier returns, qty remains the original signed movement quantity, and fully returned sources are omitted; includes shell for returnable kegs recorded at shipment",
  roles: ["admin", "warehouse", "sales"], input: z.object({ invoiceId: z.string().uuid().optional(), deliveryId: z.string().uuid().optional().describe("The delivery stop whose shipment to read; send this or invoiceId") }).refine((i) => Boolean(i.invoiceId) !== Boolean(i.deliveryId), "Choose an invoice or delivery"),
  handler: async (ctx, i) => {
    const invoice = i.deliveryId
      ? await unwrap(ctx.db.from("deliveries").select("shipment_id").eq("id", i.deliveryId).eq("brewery_id", ctx.breweryId).single())
      : await unwrap(ctx.db.from("invoices").select("shipment_id").eq("id", i.invoiceId!).eq("brewery_id", ctx.breweryId).single());
    if (!invoice?.shipment_id) return [];
    const shipment = await unwrap(ctx.db.from("shipments").select("order_id").eq("id", invoice.shipment_id).single());
    if (!shipment) throw new Error("Shipment not found");
    const [sources, event] = await Promise.all([
      completeRows("Shipped sources", start => ctx.db.from("inventory_movements").select("id,sku_id,qty,package_type,lot_id,location_id,lots(code),bins(name)", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).eq("ref", shipment.order_id).eq("type", "sale_removal").order("id").range(start, start + PAGE_SIZE - 1)),
      unwrap(ctx.db.from("order_events").select("shells:payload->keg_shells")
        .eq("brewery_id", ctx.breweryId).eq("order_id", shipment.order_id).eq("event", "shipped").maybeSingle()),
    ]);
    const returns = await inChunks(sources.map(source => source.id), chunk => completeRows("Prior source returns", start => ctx.db.from("inventory_movements")
      .select("source_movement_id,qty", { count: "exact" }).eq("brewery_id", ctx.breweryId)
      .eq("type", "return_in").in("source_movement_id", chunk).order("id").range(start, start + PAGE_SIZE - 1)));
    const returned = new Map<string, number>();
    for (const movement of returns) {
      const id = movement.source_movement_id!;
      returned.set(id, (returned.get(id) ?? 0) + toTicks(Number(movement.qty)));
    }
    // Match return_keg_shells: legacy shipments have no snapshot, even if today's SKU uses a fleet.
    const shells = event?.shells as ShippedShell[] | null;
    const bySku = new Map(shells?.map(shell => [shell.sku_id, shell]));
    return sources.map(source => ({
      ...source,
      qty_returnable: fromTicks(-toTicks(Number(source.qty)) - (returned.get(source.id) ?? 0)),
      ...(bySku.has(source.sku_id!) ? { shell: bySku.get(source.sku_id!) } : {}),
    })).filter(source => source.qty_returnable > 0);
  },
});

defineQuery({
  name: "get_order_email_status", description: "Read buyer confirmation email states for an order; provider acceptance does not prove inbox delivery",
  roles: ["admin", "sales"],
  input: z.object({ orderId: z.string().uuid() }),
  handler: (ctx, i) => unwrap(ctx.db.rpc("get_order_email_status", { p_brewery: ctx.breweryId, p_order: i.orderId })),
});
