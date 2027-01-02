// lib/commands/landings.ts — the two reads behind the Beer and Work landings
// (Program 10 task 2). get_beer_overview counts what each Beer area has to say
// for itself; list_work unions Today's document tasks with open purchase orders and
// routes the caller's role may open, each tagged with the Work chip that
// filters it. Both read through the RLS-bound ctx.db. Landing counts omit
// areas a role may not open; scoped stock requires Tap board permission.
import { z } from "zod";
import { canRun, CommandError, completeRows, defineQuery, inChunks, PAGE_SIZE, runCommand, STAFF_ROLES, unwrap } from "./registry";
import type { TodayItem } from "./today";
import { breweryDate, formatDate } from "@/lib/date-format";
import { poNo } from "@/lib/mgr/doc-no";
import { plural } from "@/lib/mgr/plural";
import { purchaseOrderNext } from "@/lib/mgr/purchase-orders-view";
import { TODAY_STATE, todayAction } from "@/lib/mgr/today-view";
import { driverBlock, routeSummaryState, type RouteState } from "@/lib/mgr/fulfillment-workflow";
import { onlyRoles } from "@/lib/mgr/roles";
import type { StaffRole } from "./registry";

export type WorkKind = "orders" | "transfers" | "batches" | "runs" | "POs" | "routes";
/** `id` is the row's own identity: two rows can share an href (two open questions on one invoice). */
type OpenRoute = {
  id: string; name: string | null; delivery_date: string; departed_at: string | null;
  driver_user_id: string | null; deliveries: { count: number }[]; remaining: { count: number }[];
};
/** `orderId` is set when the row's subject is an order (not an invoice question or a refused delivery), so Work can open it in the order sheet.
 *  `customerName` is the customer or the destination taproom a Today row is for, when it has one.
 *  `routeState` is set on a route's own row, so Work can tell a late delivery from a truck still to return. */
export type WorkRow = { kind: WorkKind; id: string; orderId?: string; batchId?: string; customerName?: string; poNumber?: string; supplierName?: string; routeState?: RouteState; label: string; detail: string; href: string; verb: string; tone: "info" | "attention" | "success"; dueAt: string | null };

const KIND: Record<Exclude<TodayItem["reason"], "taproom_excess">, WorkKind> = {
  submitted_order: "orders", pick_due: "orders", ship_due: "orders", restock_due: "orders", delivery_next: "routes", refused_return: "routes", refused_credit: "orders", fermentation_reading_overdue: "batches", packaging_pending: "batches", ingredients_pending: "batches", brew_due: "batches", packaging_overdue: "runs", shipped_not_invoiced: "orders", invoice_question: "orders",
};
/** Each role's default Work chips; explicit chip choices are remembered on the client. */
const DEFAULT_WORK_KINDS: Record<StaffRole, readonly WorkKind[]> = {
  admin: ["orders", "transfers", "batches", "runs", "POs", "routes"],
  sales: ["orders"], warehouse: ["orders", "transfers", "POs", "routes"], brewer: ["batches", "runs", "POs"], taproom: [], pricing_manager: [],
};

/** Union the caller's defaults in the same stable order as the Work chips. */
export function defaultWorkKinds(roles: readonly (StaffRole | "customer")[]): WorkKind[] {
  return DEFAULT_WORK_KINDS.admin.filter(kind => roles.some(role =>
    role !== "customer" && DEFAULT_WORK_KINDS[role].includes(kind)));
}

const count = async (q: PromiseLike<{ count: number | null; error: { message: string; code?: string; details?: string } | null }>) =>
  (await unwrap(q.then(({ count, error }) => ({ data: count, error })))) ?? 0;

type SkuAtTaproom = { sku_id: string; location_id: string };
type PhysicalStock = SkuAtTaproom & { qty: number };
type TaproomStock = PhysicalStock & { par: number | null; on_order: number };

/** One row for each SKU at each taproom that has stock, a par or beer on order. The par is null when none is set. */
function taproomStockRows(stock: PhysicalStock[], pars: (SkuAtTaproom & { par_qty: number })[], onOrder: PhysicalStock[]): TaproomStock[] {
  const rows = new Map<string, TaproomStock>();
  const rowFor = ({ sku_id, location_id }: SkuAtTaproom) => {
    const key = `${sku_id}:${location_id}`;
    const row = rows.get(key) ?? { sku_id, location_id, qty: 0, par: null, on_order: 0 };
    rows.set(key, row);
    return row;
  };
  for (const beer of stock) rowFor(beer).qty = beer.qty;
  for (const beer of pars) rowFor(beer).par = beer.par_qty;
  for (const beer of onOrder) rowFor(beer).on_order = beer.qty;
  return [...rows.values()];
}

export function labeledTaproomStock(
  stock: (PhysicalStock | TaproomStock)[],
  skuNames: Map<string, string>,
  locationNames: Map<string, string>,
) {
  return stock.map((row) => {
    const sku = skuNames.get(row.sku_id);
    const location = locationNames.get(row.location_id);
    if (sku === undefined || location === undefined) {
      throw new CommandError("Stock changed while loading. Reload to review it.", 409, "conflict");
    }
    return { skuId: row.sku_id, locationId: row.location_id, sku, location, qty: Number(row.qty), ...("par" in row && { par: row.par, onOrder: row.on_order }) };
  });
}

defineQuery({
  name: "get_beer_overview",
  description: "Counts behind the Beer landing: finished-goods shortages, active taproom SKUs below par, kegs on tap, occupied tanks and kegs out at customers. Someone with only the taproom role gets taproomStock instead: on-hand stock, par (null when none is set or the SKU is inactive) and beer on order (submitted, confirmed and picked taproom orders plus submitted, picked and in-transit stock transfers) for each SKU at each taproom. Admin, Warehouse and Taproom may pass taproomLocationId to read only the labeled stock across every bin and lot of one owned taproom location, for the Tap board.",
  input: z.object({ taproomLocationId: z.string().uuid().optional().describe("Read stock at this owned taproom location instead of landing counts") }), roles: STAFF_ROLES,
  handler: async (ctx, i) => {
    const b = ctx.breweryId;
    if (i.taproomLocationId && !canRun(ctx, "list_open_taps")) {
      throw new CommandError("Tap board access is required to read this stock.", 403, "permission_denied");
    }
    if (i.taproomLocationId || onlyRoles(ctx.roles, ["taproom"])) {
      if (i.taproomLocationId) {
        const location = await unwrap(ctx.db.from("locations").select("id").eq("brewery_id", b)
          .eq("id", i.taproomLocationId).contains("uses", ["taproom"]).maybeSingle());
        if (!location) throw new CommandError("Choose a taproom location.", 400, "invalid_input");
      }
      const [onHand, pars, onOrder] = await Promise.all([
        completeRows("Stock", start => {
          let query = ctx.db.from("on_hand").select("sku_id, location_id, qty", { count: "exact" }).eq("brewery_id", b);
          if (i.taproomLocationId) query = query.eq("location_id", i.taproomLocationId);
          return query.order("sku_id").order("location_id").range(start, start + PAGE_SIZE - 1);
        }),
        // The Tap board needs physical stock only, not pars or incoming transfers.
        i.taproomLocationId ? null : completeRows("Taproom pars", start => ctx.db.from("taproom_pars").select("sku_id, location_id, par_qty, skus!inner()", { count: "exact" }).eq("skus.active", true)
          .eq("brewery_id", b).gt("par_qty", 0).order("sku_id").order("location_id").range(start, start + PAGE_SIZE - 1)),
        // Taproom cannot read orders or stock transfers, so the database adds up their lines.
        i.taproomLocationId ? null : completeRows("Beer on order", start => ctx.db.rpc("taproom_on_order", { p_brewery: b }, { count: "exact" })
          .order("sku_id").order("location_id").range(start, start + PAGE_SIZE - 1)),
      ]);
      const stock = pars && onOrder ? taproomStockRows(onHand, pars, onOrder) : onHand;
      // Resolve only referenced labels in bounded batches, through the same RLS boundary.
      async function names(table: "skus" | "locations", ids: string[]) {
        const rows = await inChunks(ids, async chunk => (await unwrap(ctx.db.from(table).select("id, name").eq("brewery_id", b).in("id", chunk))) ?? []);
        return new Map(rows.map(row => [row.id, row.name]));
      }
      const [skuNames, locationNames] = await Promise.all([
        names("skus", [...new Set(stock.map(s => s.sku_id))]),
        names("locations", [...new Set(stock.map(s => s.location_id))]),
      ]);
      return { taproomStock: labeledTaproomStock(stock, skuNames, locationNames) };
    }
    const [fgShortages, aggregates, openTaps, openOccupancies] = await Promise.all([
      count(ctx.db.from("atp").select("sku_id", { count: "exact", head: true }).eq("brewery_id", b).lt("qty", 0)),
      unwrap(ctx.db.rpc("get_beer_overview_aggregates", { p_brewery: b }).single()),
      count(ctx.db.from("tap_intervals").select("id", { count: "exact", head: true }).eq("brewery_id", b).is("closed_at", null)),
      count(ctx.db.from("occupancy_volumes").select("occupancy_id", { count: "exact", head: true }).eq("brewery_id", b).is("ended_at", null)),
    ]);
    return {
      fgShortages,
      taproomBelowPar: Number(aggregates!.taproom_below_par),
      openTaps,
      openOccupancies,
      kegsOut: Number(aggregates!.kegs_out),
    };
  },
});

/** A Work row's sort text: the brewery's day it is due, then its time when it has one; undated rows sort last.
 *  Today rows carry a UTC time and the others a plain day, which do not compare as they are.
 *  In one day, plain days lead. */
function dueKey(dueAt: string | null, timeZone: string): string {
  if (!dueAt) return "9999";
  const isPlainDay = dueAt.length === "YYYY-MM-DD".length;
  return isPlainDay ? dueAt : `${breweryDate(timeZone, new Date(dueAt))} ${dueAt}`;
}

defineQuery({
  name: "list_work",
  description: "Work queue: Today's tasks except taproom excess notices, plus open purchase orders and routes the caller may open, sorted by due date. Planned brews and open packaging runs appear from their planned day. Stock transfers are in their own list. Purchase-order rows include poNumber (formatted PO ID) and supplierName alongside the combined label.",
  input: z.object({}), roles: ["admin", "sales", "warehouse", "brewer"],
  handler: async (ctx): Promise<WorkRow[]> => {
    const [brewery, today, pos, routes] = await Promise.all([
      unwrap(ctx.db.from("staff_brewery").select("timezone").eq("id", ctx.breweryId).single()),
      runCommand("get_today", {}, ctx) as Promise<TodayItem[]>,
      canRun(ctx, "list_purchase_orders") ? runCommand("list_purchase_orders", {}, ctx) as Promise<{ id: string; po_no: number; status: string; expected_on: string | null; vendor_name: string | null }[]> : [],
      // The open routes list_routes lists (gated by its roles), with a stop count: Work never shows the
      // stops, so it does not read them (#759). Ordered like list_routes so same-day routes keep their order.
      canRun(ctx, "list_routes") ? completeRows("Open routes", (start) => ctx.db.from("routes")
        .select("id, name, delivery_date, departed_at, driver_user_id, deliveries(count), remaining:deliveries(count)", { count: "exact" })
        .is("remaining.delivered_at", null)
        .eq("brewery_id", ctx.breweryId).is("returned_at", null)
        .order("delivery_date").order("created_at").order("id").range(start, start + PAGE_SIZE - 1)) as unknown as Promise<OpenRoute[]> : [],
    ]);
    const canPlan = canRun(ctx, "save_route");
    const rows: WorkRow[] = [
      // A count discrepancy is a Today notice, not a transfer or other Work document.
      ...today.flatMap((t) => t.reason === "taproom_excess" ? [] : [{
        kind: KIND[t.reason], id: t.subjectId,
        ...(t.subjectType === "order" ? { orderId: t.subjectId } : {}),
        ...(t.customerName ? { customerName: t.customerName } : {}),
        label: t.safeLabel,
        ...(t.subjectType === "batch" ? { batchId: t.subjectId } : {}),
        detail: t.reason === "ingredients_pending" || t.reason === "brew_due" ? `${TODAY_STATE[t.reason]} · ${t.detail}` : t.detail,
        href: t.href, ...todayAction(t), dueAt: t.dueAt,
      }]),
      ...pos.map((p) => {
        const poNumber = poNo(p.po_no);
        const supplierName = p.vendor_name ?? "vendor";
        return {
          kind: "POs" as const, id: p.id, label: `${poNumber} · ${supplierName}`, poNumber, supplierName,
          detail: p.status.replace("_", " ") + (p.expected_on ? ` · due ${formatDate(p.expected_on)}` : ""),
          // list_purchase_orders returns only open orders, and every open order has a next step.
          href: `/purchase-orders/${p.id}`, ...purchaseOrderNext(p.status)!, dueAt: p.expected_on,
        };
      }),
      ...routes.map((r): WorkRow => {
        const count = r.deliveries[0]?.count ?? 0;
        const state = routeSummaryState(r, r.remaining[0].count > 0);
        let verb = "View route";
        if (canPlan) {
          if (!r.departed_at && !r.driver_user_id) verb = "Assign";
          else if (!r.departed_at && !count) verb = "Add stops";
          else if (!driverBlock(r.driver_user_id, ctx)) verb = state === "planned" ? "Depart" : state === "in_progress" ? "Resume" : "Return";
        }
        return {
          kind: "routes", id: r.id, label: r.name ?? "Route", detail: `${plural(count, "stop")} · ${formatDate(r.delivery_date)}`,
          href: `/routes/${r.id}`, verb, tone: "info", dueAt: r.delivery_date, routeState: state,
        };
      }),
    ];
    // Each key is made once: finding the brewery's day is too slow to repeat in every comparison.
    return rows.map(row => ({ row, due: dueKey(row.dueAt, brewery!.timezone!) }))
      .sort((a, b) => a.due.localeCompare(b.due)).map(({ row }) => row);
  },
});
