// lib/mgr/label-orders-view.ts — the Labels section of the Packaging page:
// list_label_needs rows (one per canning date and beer) folded into one row per
// date that has labels to order or a label order not yet received. The detail
// wording comes from docs/plans/label-orders.md.
import { formatDayHeader } from "@/lib/date-format";
import type { LabelNeedRow } from "@/lib/commands/purchasing";

export type LabelRowView = {
  /** The ISO packaging date. */
  key: string;
  /** "Wed, Dec 23". */
  title: string;
  detail: string;
  /** The order-by date has passed and the date's labels are still to order or to send. */
  late: boolean;
  /** Set when Create label order is offered: the date it drafts. */
  draftDate?: string;
  /** The date's draft, or the sent order that covers it. */
  po?: { text: string; href: string };
};

/** "Wed, Dec 23" for a date-only string: the calendar day, so read in UTC. */
const day = (date: string) => formatDayHeader(`${date}T00:00:00Z`, "UTC");
const count = (n: number) => n.toLocaleString("en-US");
const beers = (n: number) => `${n} ${n === 1 ? "beer" : "beers"}`;
const poLink = (text: string, id: string) => ({ text, href: `/purchase-orders/${id}` });

/** One date's row from that date's beers, or null when its labels are all on hand. The first state that matches wins. */
function dateRow(rows: LabelNeedRow[], today: string, canOrder: boolean): LabelRowView | null {
  const date = rows[0].planned_on;
  const orderBy = rows[0].order_by;
  const pastDue = orderBy !== null && orderBy < today;
  // A null qty_to_order is an unknown count (a can format with no cans per case): never ordered, always named.
  const unknown = rows.filter(r => r.qty_to_order === null).map(r => `${r.brandName}: cans per case not set`);
  // `stillToOrder` marks a row that still has labels to order: a member who may not order is told who does, last.
  const row = (parts: string[], late: boolean, right: Pick<LabelRowView, "draftDate" | "po">, stillToOrder = false): LabelRowView => ({
    key: date, title: day(date), late, ...(canOrder ? right : {}),
    detail: [...parts, ...unknown, ...(stillToOrder && !canOrder ? ["an admin or warehouse member orders labels"] : [])].join(" · "),
  });
  const due = pastDue ? [`was due ${day(orderBy)}`] : [];

  const draft = rows.find(r => r.draft_po_id !== null);
  if (draft) {
    const po = poLink(draft.draftPoNumber!, draft.draft_po_id!);
    const short = rows.find(r => (r.qty_drafted ?? 0) < (r.qty_to_order ?? 0));
    if (short) return row([`${po.text} draft has ${count(short.qty_drafted ?? 0)} for ${short.brandName}`, `needs ${count(short.qty_to_order!)}`, ...due], pastDue, { po }, true);
    return row([`${po.text} draft, not sent`, ...due], pastDue, { po });
  }

  const toOrder = rows.filter(r => (r.qty_to_order ?? 0) > 0);
  if (toOrder.length > 0) {
    const labels = toOrder.reduce((sum, r) => sum + r.qty_to_order!, 0);
    // open_po_id is the label's oldest sent order, not the date's: only a beer that order already
    // covers in part (still to order is below its need) reads as "more since".
    const [only] = toOrder;
    // A beer with an unknown count is not covered, so "N of M beers" counts only the known ones.
    const known = rows.length - unknown.length;
    const more = toOrder.length === 1 && only.openPoNumber !== null && only.qty_to_order! < only.qty_needed!;
    const beerCount = toOrder.length === known ? beers(known) : `${toOrder.length} of ${beers(known)}`;
    const what = more
      ? `${only.openPoNumber} sent · ${count(labels)} more for ${only.brandName}`
      : `${beerCount} · ${count(labels)} labels`;
    let when: string;
    if (orderBy === null) when = "set a lead time on the label vendor";
    else if (pastDue) when = `order was due ${day(orderBy)}`;
    else when = `order by ${day(orderBy)}`;
    return row([what, when], pastDue, { draftDate: date }, true);
  }

  // Stock covers earlier dates first, so a beer is on hand when stock alone covers its running total;
  // otherwise, with nothing left to order, a sent order covers it.
  const waiting = rows.find(r => r.qty_through !== null && (r.on_hand ?? 0) < r.qty_through && r.open_po_id !== null);
  if (waiting) return row([`${waiting.openPoNumber} sent, not received`], false, { po: poLink(waiting.openPoNumber!, waiting.open_po_id!) });
  return unknown.length > 0 ? row([], false, {}) : null;
}

/** `rows` come from list_label_needs, in date order. `today` is the brewery's own date (breweryDate).
 *  `canOrder` is canRun(ctx, "draft_label_order"): without it a row has no button and no order link,
 *  and a row with labels still to order (a short draft included) says who orders them. */
export function toLabelRows(rows: LabelNeedRow[], today: string, canOrder: boolean): LabelRowView[] {
  return [...Map.groupBy(rows, r => r.planned_on).values()].flatMap(date => dateRow(date, today, canOrder) ?? []);
}
