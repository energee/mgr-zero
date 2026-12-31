// lib/mgr/pick-sheet-view.ts — view-model for Work → Pick sheet.
// Groups daily_pick_sheet rows by requested_ship_date the way the live page
// does; weekday chips stay a filters slot, not this mapping. Each date totals
// its lines per SKU, grouped by format like Pick (brand-lines.ts).
import type { EmptyState } from "./empty-state";
import { formatDate, isPastDay } from "@/lib/date-format";
import { docNo, orderParty } from "./doc-no";
import { plural } from "./plural";
import { fromTicks, toTicks } from "./quantity-input";
import { formatLabel, byFormat, type BrandedSku } from "./brand-lines";
import { nextAction, type ActionTone, type OrderStatus } from "./order-status";

export type PickSheetRowView = {
  key: string;
  title: string;
  detail: string;
  href: string;
  /** The order's next step and the page that does it (#1503): Pick, Ship,
   *  Complete transfer or Put back. A row with none is a plain link to the order (#1026). */
  action?: { verb: string; tone: ActionTone; href: string };
  /** Order was changed after pick (#811): count only the added or raised lines. */
  changedAfterPick?: boolean;
};

/** One SKU's ordered quantity across a date's orders. */
/** One SKU's total on a ship date: group is its format, name its brand, alias the brand's alias. */
export type PickSheetTotalView = { key: string; group?: string; name: string; alias?: string; qty: number };

export type PickSheetGroupView = {
  key: string;
  title: string;
  status?: "Overdue" | "Today";
  rows: PickSheetRowView[];
  totals: PickSheetTotalView[];
};

export type PickSheetViewModel = {
  groups: PickSheetGroupView[];
  empty?: EmptyState;
};

export type PickSheetSnapshot = {
  orders: {
    id: string;
    order_no: number | null;
    status: string;
    requested_ship_date: string | null;
    repick_since?: string | null;
    needs_restock?: boolean;
    kind?: string;
    customers: { name: string } | null;
    to_location?: { name: string } | null;
    order_lines: {
      id: string;
      sku_id: string;
      qty_ordered: number;
      qty_picked: number | null;
      skus: BrandedSku;
    }[];
  }[];
};

/** Why Print is withheld: an empty sheet has nothing to print (#1128). Its own
 *  words, so the header does not repeat the empty state's title. */
export const pickSheetPrintReason = (model: PickSheetViewModel): string | null => (model.empty ? "Nothing to print yet." : null);

export function toPickSheetViewProps({ orders }: PickSheetSnapshot, roles: readonly string[], today?: string): PickSheetViewModel {
  if (orders.length === 0) {
    return { groups: [], empty: { title: "Nothing confirmed to pick" } };
  }
  const grouped = Map.groupBy(orders, (o) => o.requested_ship_date ?? "Unscheduled");
  return {
    groups: [...grouped].map(([shipDate, group]) => {
      const totals = new Map<string, { skus: BrandedSku; qty: number }>();
      const rows = group.map((o) => {
        for (const l of o.order_lines) {
          const total = totals.get(l.sku_id) ?? { skus: l.skus, qty: 0 };
          totals.set(l.sku_id, { ...total, qty: fromTicks(toTicks(total.qty) + toTicks(Number(l.qty_ordered))) });
        }
        const action = nextAction(o.status as OrderStatus, o.needs_restock ?? false, o.id, roles, o.kind === "taproom_transfer");
        return {
          key: o.id,
          title: `${orderParty(o)} · ${docNo("ORD", o.order_no, "Order")}`,
          detail: `${o.status} · ${plural(o.order_lines.length, "line")}`,
          href: `/orders/${o.id}`,
          ...(action.verb === "Open" ? {} : { action }),
          changedAfterPick: o.repick_since ? true : undefined,
        };
      });
      return {
        key: shipDate,
        title: shipDate === "Unscheduled" ? shipDate : formatDate(shipDate),
        status: isPastDay(shipDate, today) ? "Overdue" : shipDate === today ? "Today" : undefined,
        rows,
        totals: byFormat([...totals].map(([key, t]) => ({ key, ...t }))).map((t) => ({ key: t.key, ...formatLabel(t.skus), qty: t.qty })),
      };
    }),
  };
}
