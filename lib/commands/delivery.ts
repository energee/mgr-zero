// lib/commands/delivery.ts — delivery routes (Program 8). A route is a date,
// a driver and ordered stops; a stop is a shipped customer shipment or a
// picked stock transfer (locations spec Decision 4). save_route writes the
// header and replaces the stops in one RPC; confirm_delivery stays in
// orders.ts (Program 1) and stamps transfer stops without invoicing.
// correct_refused_delivery is the only change to a closed customer stop.
import { lineLabel, type BrandedSku } from "@/lib/mgr/brand-lines";
import { z } from "zod";
import { docNo, trfNo } from "@/lib/mgr/doc-no";
import { SIZE_LABEL } from "@/lib/mgr/keg-labels";
import { fromTicks, toTicks } from "@/lib/mgr/quantity-input";
import { outputWords, packageUnit, type PackagedOutput } from "@/lib/mgr/packaging-runs-view";
import { shipToAddress, type ShipToAddressParts } from "@/lib/mgr/ship-to-view";
import { hasAnyRole } from "@/lib/mgr/roles";
import { ROUTE_STATUSES } from "@/lib/mgr/routes-view";
import type { TeamMember } from "./invites";
import { isoDate, breweryToday, completeRows, defineCommand, defineQuery, inChunks, PAGE_SIZE, rows, runCommand, unwrap, type Ctx } from "./registry";
import type { DeliveryOutcome } from "@/lib/mgr/order-status";

const ROLES = ["admin", "warehouse"] as const;
const READ = ["admin", "warehouse", "sales"] as const;

const stop = z.object({ shipmentId: z.string().uuid().optional(), stockTransferId: z.string().uuid().optional(), stopNo: z.number().int().positive() });

defineCommand({
  name: "save_route", description: "Create or edit a delivery route and replace its stops (shipments or stock transfers) in one step; a pickup or taproom transfer order is refused as a stop; delivered stops must be kept and a departed route cannot change; an edit must send expected, the plan it changes",
  compensation: "Reverse an edit with save_route and the previous values before departure; a route cannot be deleted.",
  roles: [...ROLES],
  input: z.object({
    id: z.string().uuid().optional().describe("The route to edit; omit to create one"), name: z.string().optional().describe("The route's name"), deliveryDate: isoDate,
    driverUserId: z.string().uuid().optional(), vehicle: z.string().optional(), note: z.string().optional(), stops: z.array(stop),
    // Optional in the schema only so a completed request from before this check still replays.
    expected: z.object({
      deliveryDate: isoDate, driverUserId: z.string().uuid().nullable(),
      stops: z.record(z.string().uuid(), z.number().int()).describe("Every stop's shipment or stock transfer ID to its stop number"),
    }).optional().describe("The saved plan as list_routes last returned it, required with id; the save is refused if the plan has changed since"),
  }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("save_route", {
    p_brewery: ctx.breweryId, p_id: i.id ?? null, p_name: i.name ?? null, p_delivery_date: i.deliveryDate, p_driver: i.driverUserId ?? null,
    p_vehicle: i.vehicle ?? null, p_note: i.note ?? null,
    p_stops: i.stops.map((s) => ({ shipment_id: s.shipmentId ?? null, stock_transfer_id: s.stockTransferId ?? null, stop_no: s.stopNo })),
    p_request_id: execution.requestId,
    p_expected: i.expected && { delivery_date: i.expected.deliveryDate, driver: i.expected.driverUserId, stops: i.expected.stops },
  })),
});

type ShipmentRow = { id: string; invoice_timing: "now" | "on_delivery"; orders: {
  id: string; order_no: number | null; note: string | null; customers: { id: string; name: string } | null;
  ship_tos: (ShipToAddressParts & { label: string }) | null;
} };
type TransferRow = { id: string; transfer_no: number | null; to_location: { name: string } | null };
type RouteRow = { id: string; name: string | null; delivery_date: string; driver_user_id: string | null; vehicle: string | null; note: string | null; departed_at: string | null; returned_at: string | null };
export type DeliveryRow = { id: string; route_id: string; stop_no: number; outcome?: DeliveryOutcome | null; outstanding_qty?: number; needs_credit?: boolean; invoice_timing: "now" | "on_delivery" | null; delivered_at: string | null; shipment_id: string | null; stock_transfer_id: string | null; customer_id?: string | null };
/** A document a stop can deliver, with its one line of copy: "ORD-0012 · Ridgeline · Dock" / "TRF-0003 · Storage".
 *  not_invoiced: an On delivery shipment that shipped something, whose invoice confirm_delivery raises at its stop. */
export type StopDoc = { id: string; label: string; detail: string; kind: "shipment" | "transfer"; not_invoiced?: boolean };

/** A stop with the document it delivers embedded, so its label never depends on a brewery-wide read. */
type StopRow = DeliveryRow & { shipments: ShipmentRow | null; stock_transfers: TransferRow | null };
// Inner-joined (every shipment has one order) so the unrouted read can filter on orders.pickup and orders.kind.
const SHIPMENT_LABEL = "orders!inner(id, order_no, note, customers(id, name), ship_tos(label, address1, address2, city, country))";
const TRANSFER_LABEL = "transfer_no, to_location:locations!stock_transfers_to_location_id_brewery_id_fkey(name)";

const STOP_DOCS = `shipments(id, invoice_timing, ${SHIPMENT_LABEL}), stock_transfers(id, ${TRANSFER_LABEL})`;
const stopLabel = ({ shipments, stock_transfers }: Pick<StopRow, "shipments" | "stock_transfers">) => shipments ? shipmentDoc(shipments).label : stock_transfers ? transferDoc(stock_transfers).label : "Stop";

/** Each stop's document, named as its route names it. */
export async function stopLabels(ctx: Ctx, deliveryIds: string[]): Promise<Map<string, string>> {
  const stops = await inChunks(deliveryIds, async chunk => (await unwrap(ctx.db.from("deliveries").select(`id, ${STOP_DOCS}`)
    .eq("brewery_id", ctx.breweryId).in("id", chunk).limit(chunk.length))) ?? []) as unknown as StopRow[];
  return new Map(stops.map(stop => [stop.id, stopLabel(stop)]));
}

type LoadLine = {
  qty: number | null;
  skus: { formats: Parameters<typeof packageUnit>[0] } | null;
  keg_pool_id?: string | null;
  materials?: { name: string; base_uom: string } | null;
};

function stopLoad(lines: LoadLine[] = []) {
  const counts = new Map<PackagedOutput["unit"], number>();
  const materials: string[] = [];
  let emptyKegs = 0;
  for (const line of lines) {
    if (line.materials) {
      materials.push(`${line.qty} ${line.materials.base_uom} ${line.materials.name}`);
      continue;
    }
    if (line.keg_pool_id) {
      emptyKegs += Number(line.qty);
      continue;
    }
    const unit = packageUnit(line.skus?.formats ?? null);
    counts.set(unit, (counts.get(unit) ?? 0) + toTicks(Number(line.qty)));
  }
  const packages = outputWords(Array.from(counts, ([unit, ticks]) => ({ unit, qty: fromTicks(ticks) })));
  const empties = emptyKegs ? `${emptyKegs} empty ${emptyKegs === 1 ? "keg" : "kegs"}` : undefined;
  return [packages, empties, ...materials].filter(Boolean).join(" · ");
}

function shipmentDoc({ id, orders, invoice_timing }: ShipmentRow, lines?: LoadLine[]): StopDoc {
  const destination = orders.ship_tos;
  const address = destination ? shipToAddress({ ...destination, address1: destination.address1 || "No address" }) : "No address";
  return {
    id, kind: "shipment",
    label: [docNo("ORD", orders.order_no, "Order"), orders.customers?.name, destination?.label].filter(Boolean).join(" · "),
    detail: [address, stopLoad(lines), orders.note?.trim()].filter(Boolean).join(" · "),
    not_invoiced: invoice_timing === "on_delivery" && !!lines?.length,
  };
}

function transferDoc(t: TransferRow, lines?: LoadLine[]): StopDoc {
  return { id: t.id, kind: "transfer", label: [trfNo(t.transfer_no), t.to_location?.name].filter(Boolean).join(" · "), detail: stopLoad(lines) };
}

defineQuery({
  name: "list_routes", description: "Delivery routes (one route by id, one day, or by status: open, the default, is every route not yet returned; returned is every returned route, newest first) with their stops and their driver's roster email (null when no driver is assigned or the driver has left the team); whether any route has been returned; the shipped wholesale orders and picked transfers on no route (not_invoiced marks an order that is invoiced on delivery); detail on unassigned documents and open stops gives shipped or picked quantities and any order address and note; and the members who may drive, with their emails",
  roles: [...READ],
  input: z.object({ id: z.string().uuid().optional().describe("Only this route"), date: isoDate.optional().describe("Only routes running on this day"), status: z.enum(ROUTE_STATUSES).optional().describe("open, the default, is every route not yet returned; returned is every returned route") }),
  handler: async (ctx, i) => {
    const returned = i.status === "returned";
    let q = ctx.db.from("routes").select("*", { count: "exact" }).eq("brewery_id", ctx.breweryId)
      .order("delivery_date", { ascending: !returned }).order("created_at", { ascending: !returned }).order("id", { ascending: !returned });
    if (i.id) q = q.eq("id", i.id);
    else if (i.date) q = q.eq("delivery_date", i.date);
    else if (returned) q = q.not("returned_at", "is", null);
    else q = q.is("returned_at", null);
    // Read only what the page shows: the listed routes' stops, and the documents on no route (an
    // anti-join on deliveries), each read whole by completeRows however many pages it spans (#473).
    // ponytail: a carrier-shipped order still waits in "unassigned" until someone routes it; a
    // shipment-level "handed to carrier" state is the upgrade path once that list outgrows one screen.
    // A pickup order (orders.pickup) is the customer collecting it, so it never waits here.
    // Nor does a taproom_transfer order: Complete transfer already put its beer in the taproom.
    const [routes, shipments, transfers, team, today, returnedRoutes] = await Promise.all([
      completeRows<RouteRow>("Routes", start => q.range(start, start + PAGE_SIZE - 1)),
      completeRows("Unrouted shipments", (start) => ctx.db.from("shipments").select(`id, invoice_timing, ${SHIPMENT_LABEL}, deliveries(id)`, { count: "exact" })
        .eq("brewery_id", ctx.breweryId).is("deliveries", null).eq("orders.pickup", false).eq("orders.kind", "wholesale").order("id").range(start, start + PAGE_SIZE - 1)) as unknown as Promise<ShipmentRow[]>,
      completeRows("Unrouted transfers", (start) => ctx.db.from("stock_transfers").select(`id, ${TRANSFER_LABEL}, deliveries(id)`, { count: "exact" })
        .eq("brewery_id", ctx.breweryId).in("status", ["picked", "in_transit"]).is("deliveries", null).order("id").range(start, start + PAGE_SIZE - 1)) as unknown as Promise<TransferRow[]>,
      // The roster names each driver by email (#1124). Emails live in auth.users, which this client
      // cannot read, so they come from the list_team_members RPC; it lists only current members.
      runCommand("list_team_members", {}, ctx) as Promise<TeamMember[]>,
      breweryToday(ctx),
      // An empty Open list names Returned when routes were returned, instead of "No routes yet" (#1486).
      rows<{ id: string }>(ctx.db.from("routes").select("id").eq("brewery_id", ctx.breweryId).not("returned_at", "is", null).limit(1)),
    ]);
    const routeIds = routes.map((r) => r.id);
    const [deliveries, outstanding] = await Promise.all([inChunks(routeIds, (chunk) => completeRows("Route stops", (start) => ctx.db.from("deliveries")
      .select(`*, ${STOP_DOCS}`, { count: "exact" })
      .eq("brewery_id", ctx.breweryId).in("route_id", chunk).order("id").range(start, start + PAGE_SIZE - 1)) as unknown as Promise<StopRow[]>),
    inChunks(routeIds, (chunk) => completeRows("Route returns", (start) => ctx.db.from("refused_delivery_returns")
      .select("delivery_id, outstanding_qty, needs_credit", { count: "exact" }).eq("brewery_id", ctx.breweryId).in("route_id", chunk).gt("outstanding_qty", 0)
      .order("order_line_id").range(start, start + PAGE_SIZE - 1)))]);
    // Only waiting documents and open stops need loads. Page the actual shipped or picked
    // lines separately: a nested PostgREST result can silently truncate a large load.
    const orderIds = shipments.map(s => s.orders.id);
    const transferIds = transfers.map(t => t.id);
    for (const stop of deliveries) {
      if (stop.delivered_at) continue;
      if (stop.shipments) orderIds.push(stop.shipments.orders.id);
      if (stop.stock_transfers) transferIds.push(stop.stock_transfers.id);
    }
    const [shipped, picked] = await Promise.all([
      inChunks(orderIds, ids => completeRows("Shipped route lines", start => ctx.db.from("order_lines")
        .select("order_id, qty:qty_shipped, skus(formats(package_type, units_per_case))", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).in("order_id", ids).gt("qty_shipped", 0).order("id").range(start, start + PAGE_SIZE - 1))),
      inChunks(transferIds, ids => completeRows("Picked route lines", start => ctx.db.from("stock_transfer_lines")
        .select("transfer_id, qty:qty_picked, skus(formats(package_type, units_per_case)), keg_pool_id, materials(name, base_uom)", { count: "exact" })
        .eq("brewery_id", ctx.breweryId).in("transfer_id", ids).gt("qty_picked", 0).order("id").range(start, start + PAGE_SIZE - 1))),
    ]);
    const byOrder = Map.groupBy(shipped, line => line.order_id);
    const byTransfer = Map.groupBy(picked, line => line.transfer_id);
    const shipment = (s: ShipmentRow) => shipmentDoc(s, byOrder.get(s.orders.id));
    const transfer = (t: TransferRow) => transferDoc(t, byTransfer.get(t.id));
    const outstandingByStop = new Map<string | null, number>();
    const creditByStop = new Map(outstanding.map(r => [r.delivery_id, r.needs_credit]));
    for (const r of outstanding) outstandingByStop.set(r.delivery_id, fromTicks(toTicks(outstandingByStop.get(r.delivery_id) ?? 0) + toTicks(Number(r.outstanding_qty))));
    deliveries.sort((a, b) => a.stop_no - b.stop_no);
    const stopsByRoute = Map.groupBy(deliveries, (d) => d.route_id);
    const emails = new Map(team.map((m) => [m.userId, m.email]));
    return {
      routes: routes.map((r) => ({
        ...r,
        driver_email: r.driver_user_id ? emails.get(r.driver_user_id) ?? null : null,
        stops: (stopsByRoute.get(r.id) ?? []).map(({ shipments: sh, stock_transfers: tr, ...d }) => {
          const doc = sh ? shipment(sh) : tr ? transfer(tr) : null;
          return { ...d, outstanding_qty: outstandingByStop.get(d.id) ?? 0, needs_credit: creditByStop.get(d.id) ?? false,
            invoice_timing: sh?.invoice_timing ?? null, customer_id: sh?.orders.customers?.id ?? null,
            label: doc?.label ?? "Stop", detail: d.delivered_at ? undefined : doc?.detail };
        }),
      })),
      anyReturned: returnedRoutes.length > 0,
      unassigned: [...shipments.map(shipment), ...transfers.map(transfer)],
      drivers: team.filter((m) => hasAnyRole(m.roles, ROLES))
        .map((m) => ({ user_id: m.userId, email: m.email, roles: m.roles })),
      today,
    };
  },
});

defineQuery({
  name: "get_delivery_stop", description: "One delivery stop: route, ship-to or destination, the order's note, its lines (shipped or picked quantities; an order line is named Brand · Format with its brand's alias apart, and says how much was refused and how much of that an Admin corrected to delivered), those corrections, invoice timing, whether it is signed, and the names that signed earlier deliveries to its ship-to, newest first",
  roles: [...READ],
  input: z.object({ deliveryId: z.string().uuid().describe("The delivery stop to read") }),
  handler: async (ctx, i) => {
    const delivery = await unwrap(ctx.db.from("deliveries")
      .select("id, stop_no, delivered_at, signed_by, outcome, refusal_reason, refusal_note, routes(id, name, delivery_date, driver_user_id, departed_at), shipments(id, invoice_timing, orders(id, order_no, note, ship_to_id, customers(id, name), ship_tos(label, country, address1, address2, city, state, zip))), stock_transfers(id, transfer_no, status, to_location:locations!stock_transfers_to_location_id_brewery_id_fkey(name))")
      .eq("id", i.deliveryId).single());
    // to-one embeds come back as objects; without generated types supabase-js says array
    const { shipments, stock_transfers } = delivery as unknown as { shipments: { id: string; orders: { id: string; ship_to_id: string | null } } | null; stock_transfers: { id: string } | null };
    // lines are {id, name, qty} whichever document the stop delivers
    if (shipments) {
      const shipToId = shipments.orders.ship_to_id;
      const [lines, invoice, signed, corrected, refusal] = await Promise.all([
        completeRows("Shipment lines", start => ctx.db.from("order_lines")
          .select("id, qty_shipped, qty_refused, qty_refusal_corrected, skus(name, brands(name, alias), formats(name))", { count: "exact" })
          .eq("order_id", shipments.orders.id).gt("qty_shipped", 0).order("id").range(start, start + PAGE_SIZE - 1)
        ) as unknown as Promise<{ id: string; qty_shipped: number; qty_refused: number; qty_refusal_corrected: number; skus: BrandedSku }[]>,
        unwrap(ctx.db.from("invoices").select("id, invoice_no").eq("shipment_id", shipments.id).eq("kind", "invoice").maybeSingle()),
        // Received by suggestions (#1505): the latest signatures at this ship-to; 50 is ample for a handful of names.
        shipToId ? rows<{ signed_by: string }>(ctx.db.from("deliveries").select("signed_by, shipments!inner(orders!inner(ship_to_id))")
          .eq("brewery_id", ctx.breweryId).eq("shipments.orders.ship_to_id", shipToId).not("signed_by", "is", null).neq("signed_by", "")
          .order("delivered_at", { ascending: false }).limit(50)) : [],
        completeRows("Refusal corrections", start => ctx.db.from("order_events").select("id, created_at, payload", { count: "exact" })
          .eq("order_id", shipments.orders.id).eq("event", "refusal_corrected").order("created_at").order("id").range(start, start + PAGE_SIZE - 1)
        ) as unknown as Promise<{ id: string; created_at: string; payload: RefusalCorrection }[]>,
        unwrap(ctx.db.from("refused_delivery_returns").select("needs_credit").eq("delivery_id", i.deliveryId).limit(1).maybeSingle()),
      ]);
      const signers = [...new Set(signed.map((d) => d.signed_by))];
      return {
        delivery: { ...delivery, needs_credit: refusal?.needs_credit ?? false }, invoice, signers,
        lines: lines.map((l) => ({ id: l.id, ...lineLabel(l.skus), qty: Number(l.qty_shipped), refused: Number(l.qty_refused), corrected: Number(l.qty_refusal_corrected) })),
        corrections: corrected.map(({ id, created_at, payload }) => ({ id, created_at, reason: payload.reason, lines: payload.lines })),
      };
    }
    const picked = await completeRows("Transfer lines", start => ctx.db.from("stock_transfer_lines")
      .select("id, qty_picked, keg_size, skus(name), materials(name), keg_pools(name)", { count: "exact" })
      .eq("transfer_id", stock_transfers!.id).order("seq").range(start, start + PAGE_SIZE - 1)
    ) as unknown as { id: string; qty_picked: number | null; keg_size: string | null; skus: { name: string } | null; materials: { name: string } | null; keg_pools: { name: string } | null }[];
    return { delivery, lines: picked.map((l) => ({ id: l.id, name: l.keg_pools ? `${l.keg_pools.name} · ${SIZE_LABEL[l.keg_size!]}` : (l.skus ?? l.materials)?.name ?? "Line", qty: Number(l.qty_picked ?? 0) })), invoice: null, signers: [], corrections: [] };
  },
});

/** One correction as its refusal_corrected order event stores it. */
type RefusalCorrection = { reason: string; lines: { order_line_id: string; qty: number }[] };

const routeInput = z.object({ routeId: z.string().uuid() });

defineCommand({
  name: "depart_route", description: "Stamp the route's departure as its driver or an admin; needs at least one stop, and its transfer stops become in transit",
  compensation: "Cannot be undone; leave_delivery_for_later takes off a stop that was not attempted.",
  roles: [...ROLES], input: routeInput,
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("depart_route", { p_route: i.routeId, p_request_id: execution.requestId })),
});

defineCommand({
  name: "leave_delivery_for_later", description: "Take an open stop off a departed route when it could not be attempted; its shipment or transfer becomes unassigned without refusal, invoicing, or restocking",
  compensation: "Reverse by adding the stop to another route with save_route.",
  roles: [...ROLES], input: z.object({ routeId: z.string().uuid(), deliveryId: z.string().uuid().describe("The open stop to take off the route") }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("leave_delivery_for_later", {
    p_route: i.routeId, p_delivery: i.deliveryId, p_request_id: execution.requestId,
  })),
});

defineCommand({
  name: "return_route", description: "Stamp the route's return as its driver or an admin, once it has departed and every stop has an outcome",
  compensation: "Cannot be undone; a returned route stays closed.",
  roles: [...ROLES], input: routeInput,
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("return_route", { p_route: i.routeId, p_request_id: execution.requestId })),
});

defineCommand({
  name: "check_in_refused_return", description: "Physically check in refused beer that needs no credit: on-delivery shipments or voided, deleted or written-off invoices. Live invoices billed at ship require Return and credit. Full returnable kegs post Returned shells up to the customer's recorded holding for that pool and size, without blocking beer check-in; damaged quantities post loss",
  compensation: "Cannot be undone; no command reverses a refused-beer check-in.",
  roles: [...ROLES],
  input: z.object({ deliveryId: z.string().uuid().describe("The delivery stop the refused beer came back from"), locationId: z.string().uuid(), lines: z.array(z.object({
    orderLineId: z.string().uuid(), sources: z.array(z.object({ movementId: z.string().uuid(), binId: z.string().uuid(), qty: z.number().positive().multipleOf(0.01).describe("Units checked in from this shipped movement, up to two decimals; kegs must be whole"), damaged: z.boolean() })).min(1),
  })).min(1) }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("check_in_refused_return", {
    p_delivery: i.deliveryId, p_location: i.locationId, p_request_id: execution.requestId,
    p_lines: i.lines.map((l) => ({ order_line_id: l.orderLineId, sources: l.sources.map((s) => ({ movement_id: s.movementId, bin_id: s.binId, qty: s.qty, damaged: s.damaged })) })),
  })),
});

defineCommand({
  name: "correct_refused_delivery", description: "Record that beer marked refused on a finished customer stop was really delivered. It takes only refused beer not yet checked in, credited or on a reorder that has not shipped, moves no stock, and keeps the driver's outcome on record. An invoice issued at shipment never changes, so nothing is billed when it was written off, voided or deleted. A shipment invoiced on delivery bills it on that stop's invoice at the order's prices; one that was sent to QuickBooks, paid, credited, written off or in a filed period is refused",
  compensation: "Cannot be undone; take beer that came back with return_shipment on the stop's invoice.",
  roles: ["admin"], requiresConfirmation: true,
  input: z.object({ deliveryId: z.string().uuid().describe("The finished stop"), lines: z.array(z.object({
    orderLineId: z.string().uuid(), qty: z.number().positive().multipleOf(0.01).describe("Refused units that were really delivered, to two decimal places; kegs must be whole"),
  })).min(1), reason: z.string().trim().min(1).max(500).describe("Why the refusal was wrong") }),
  handler: (ctx, i, execution) => unwrap(ctx.db.rpc("correct_refused_delivery", {
    p_delivery: i.deliveryId, p_lines: i.lines.map((l) => ({ order_line_id: l.orderLineId, qty: l.qty })), p_reason: i.reason, p_request_id: execution.requestId,
  })),
});

defineQuery({
  name: "list_refused_returns", description: "Outstanding refused beer, including returned routes, awaiting physical check-in or Return and credit",
  roles: [...READ], input: z.object({ deliveryId: z.string().uuid().optional().describe("Only this delivery stop"), routeId: z.string().uuid().optional() }),
  handler: (ctx, i) => completeRows("Refused beer", (start) => {
    let q = ctx.db.from("refused_delivery_returns").select("*", { count: "exact" }).eq("brewery_id", ctx.breweryId).gt("outstanding_qty", 0);
    if (i.deliveryId) q = q.eq("delivery_id", i.deliveryId);
    if (i.routeId) q = q.eq("route_id", i.routeId);
    return q.order("order_line_id").range(start, start + PAGE_SIZE - 1);
  }),
});
