// lib/commands/today.ts — registered `get_today`: the role-filtered Today
// projection over due and late work, pending packaging and excess taproom counts.
// Packaging and count follow-ups stay out of the shared Slack scan.
// This layer maps columns and rechecks role visibility. No provider code enters it. Also
// get_first_run_state, the four facts the First-run checklist reads.
import { z } from "zod";
import { stopLabels } from "./delivery";
import { ORDER_PARTY } from "./orders";
import { canRun, completeRows, defineQuery, inChunks, PAGE_SIZE, runCommand, unwrap, type StaffRole, STAFF_ROLES } from "./registry";
import { hasAnyRole } from "@/lib/mgr/roles";
import type { LatePackagingSource } from "@/lib/mgr/late-packaging";
import { batNo, orderParty } from "@/lib/mgr/doc-no";
import { packageName } from "@/lib/mgr/brand-lines";
import { formatDate } from "@/lib/date-format";
import { bblExact } from "@/lib/volume";

export type TodayItem = {
  reason: "submitted_order" | "pick_due" | "ship_due" | "restock_due" | "delivery_next" | "refused_return" | "refused_credit" | "fermentation_reading_overdue" | "invoice_question" | "packaging_pending" | "ingredients_pending" | "brew_due" | "packaging_overdue" | "shipped_not_invoiced" | "taproom_excess";
  subjectType: "order" | "delivery" | "occupancy" | "invoice" | "brew_record" | "batch" | "packaging_run" | "taproom_count_line";
  subjectId: string;
  /** For a taproom_count_line, subjectId names the bucket; countId opens its receipt. */
  countId?: string;
  sourceVersion: string;
  safeLabel: string;
  /** Who the row is for: the customer, or "Taproom transfer to" and the taproom (orderParty).
   *  Staff pages show it (#1512). safeLabel stays free of names because chat payloads
   *  reuse it; the chat scan nulls this. */
  customerName: string | null;
  detail: string;
  /** An order's amount before tax, as its order page totals it (private.order_amount_cents);
   *  null for other subjects and for a taproom transfer, which is no customer charge. */
  amountCents: number | null;
  dueAt: string | null;
  href: string;
  recipientRoles: readonly StaffRole[];
  assignedUserId: string | null;
};

type Row = {
  reason: TodayItem["reason"]; subject_type: TodayItem["subjectType"]; subject_id: string; source_version: string;
  safe_label: string; customer_name: string | null; detail: string; amount_cents: number | null; due_at: string | null; href: string; recipient_roles: StaffRole[]; assigned_user_id: string | null;
};

defineQuery({
  name: "get_today",
  description: "Role-filtered work that is assigned, due, or overdue right now (submitted orders, picks, shipments and restocks due, the next delivery stop with its order or transfer, refused beer awaiting check-in or Return and credit, fermentation readings overdue outside brite tanks, planned brews and open packaging runs from their planned day, beer shipped Invoice on delivery with no invoice and no route, brew turns awaiting ingredient reconciliation even after completion, emptied tanks awaiting packaging reconciliation, buyer questions about invoices, excess stock reported on each taproom's latest count for Warehouse and Admin)",
  input: z.object({
    now: z.string().datetime({ offset: true }).optional(),
    occupancyId: z.string().uuid().optional().describe("Only the overdue fermentation reading for this occupancy"),
    readingsOnly: z.boolean().optional().describe("Only overdue fermentation readings, across all tanks unless occupancyId names one"),
  }),
  roles: STAFF_ROLES,
  handler: async (ctx, i): Promise<TodayItem[]> => {
    const clock = { p_brewery: ctx.breweryId, p_now: i.now ?? new Date().toISOString() };
    const readingsOnly = Boolean(i.readingsOnly || i.occupancyId);
    // Filter before the response cap, and page only the matching readings.
    const sharedRead = readingsOnly
      ? completeRows("Overdue readings", start => {
        const query = ctx.db.rpc("get_today_items", clock, { count: "exact" }).match({
          reason: "fermentation_reading_overdue", ...(i.occupancyId ? { subject_id: i.occupancyId } : {}),
        });
        return query.order("subject_id").range(start, start + PAGE_SIZE - 1);
      })
      : unwrap(ctx.db.rpc("get_today_items", clock));
    // A cellar-only read must not depend on unrelated Today work.
    const [shared, work, pending, excesses] = await Promise.all([
      sharedRead as Promise<Row[]>,
      readingsOnly ? Promise.resolve([]) : unwrap(ctx.db.rpc("get_due_work_items", clock)) as Promise<Row[]>,
      !readingsOnly && hasAnyRole(ctx.roles, ["admin", "brewer"])
        ? runCommand("list_late_packaging_sources", {}, ctx) as Promise<LatePackagingSource[]>
        : Promise.resolve([]),
      !readingsOnly && hasAnyRole(ctx.roles, ["admin", "warehouse"])
        ? unwrap(ctx.db.rpc("get_taproom_excesses", { p_brewery: ctx.breweryId }))
        : [],
    ]);
    // Each read is already earliest due first with undated rows last; keep that order across both.
    const rows = [...shared, ...work].sort((a, b) => (a.due_at ?? "9999").localeCompare(b.due_at ?? "9999"));
    // A taproom order has no customer, so it goes by the taproom it is for, in the words the Orders list uses.
    const unnamedOrders = rows.filter((r) => r.subject_type === "order" && !r.customer_name).map((r) => r.subject_id);
    // The next stop says which order or transfer it is. Slack reads the shared rows itself, so these names stay out of it.
    const nextStops = rows.filter((r) => r.reason === "delivery_next").map((r) => r.subject_id);
    const [orders, stops] = await Promise.all([
      inChunks(unnamedOrders, async (chunk) =>
        (await unwrap(ctx.db.from("orders").select(`id, ${ORDER_PARTY}`).eq("brewery_id", ctx.breweryId).in("id", chunk).limit(chunk.length)))!),
      stopLabels(ctx, nextStops),
    ]);
    const parties = new Map(orders.map((order) => [order.id, orderParty(order)]));
    // Uninvoiced beer links to Add to route; someone who cannot plan routes gets the order instead.
    const hrefFor = (r: Row) => r.reason === "shipped_not_invoiced" && !canRun(ctx, "save_route") ? `/orders/${r.subject_id}` : r.href;
    const items: TodayItem[] = rows.map((r) => ({
      reason: r.reason, subjectType: r.subject_type, subjectId: r.subject_id, sourceVersion: r.source_version,
      safeLabel: r.safe_label, customerName: r.customer_name ?? parties.get(r.subject_id) ?? null,
      detail: r.reason === "delivery_next" ? [r.detail, stops.get(r.subject_id)].filter(Boolean).join(" · ") : r.detail,
      amountCents: r.amount_cents, dueAt: r.due_at, href: hrefFor(r), recipientRoles: r.recipient_roles,
      assignedUserId: r.assigned_user_id,
    }));
    for (const row of excesses!) {
      items.push({
        reason: "taproom_excess", subjectType: "taproom_count_line", subjectId: row.line_id, countId: row.count_id,
        sourceVersion: row.line_id, customerName: null, amountCents: null, dueAt: null,
        safeLabel: `${row.brand_name} · ${packageName(row.brand_name, row.sku_name)}`,
        detail: [row.location_name, row.bin_name, row.lot_code ? `Lot ${row.lot_code}` : "Untracked",
          `recorded ${row.recorded}, counted ${row.counted}`, formatDate(row.counted_on)].join(" · "),
        href: `/taproom?location=${row.location_id}&count=${row.count_id}#saved-count`,
        recipientRoles: ["admin", "warehouse"], assignedUserId: null,
      });
    }
    for (const source of pending) {
      items.push({
        reason: "packaging_pending",
        subjectType: "occupancy",
        subjectId: source.occupancyId,
        sourceVersion: JSON.stringify([source.endedOn, source.availableBbl, source.runId]),
        safeLabel: source.vesselName,
        customerName: null,
        detail: `${batNo(source.batchNo)} · emptied ${formatDate(source.endedOn)} · ${bblExact(source.availableBbl, 3)} awaiting reconciliation`,
        amountCents: null,
        dueAt: null,
        href: "/packaging#pending-reconciliation",
        recipientRoles: ["admin", "brewer"],
        assignedUserId: null,
      });
    }
    return items.filter((it) => hasAnyRole(ctx.roles, ["admin"]) || (hasAnyRole(ctx.roles, it.recipientRoles) && (!it.assignedUserId || it.assignedUserId === ctx.userId)));
  },
});

/** What the First-run checklist has left to do (Program 10 task 6). */
defineQuery({
  name: "get_first_run_state",
  description: "Whether the brewery has a location, a brand, any inventory movement, and someone besides the owner who has joined, not only been invited; Today shows the First-run checklist until a location and a brand exist",
  input: z.object({}), roles: STAFF_ROLES,
  handler: async (ctx) => {
    // Existence, not arithmetic: an exact count scans every row of a table that
    // grows without bound (inventory_movements), and this runs on every Today
    // render until setup finishes. LIMIT stops the planner at the first row.
    const has = async (table: "locations" | "brands" | "inventory_movements") => {
      const data = await unwrap(ctx.db.from(table).select("brewery_id").eq("brewery_id", ctx.breweryId).limit(1));
      return (data?.length ?? 0) > 0;
    };
    const [hasLocation, hasBrand, hasMovement, hasStaff] = await Promise.all([
      has("locations"), has("brands"), has("inventory_movements"),
      unwrap(ctx.db.rpc("has_joined_staff", { p_brewery: ctx.breweryId })),
    ]);
    return { hasLocation, hasBrand, hasMovement, hasStaff };
  },
});
