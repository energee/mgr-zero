// lib/mgr/work-view.ts — view-model for the Work landing (list_work), and the
// Work chips every Work page draws: their identities, pages, and labels.
import type { WorkKind, WorkRow } from "@/lib/commands/landings";
import type { EmptyState } from "@/lib/mgr/empty-state";
import { STAFF_NAV } from "@/lib/mgr/nav";
import { pastDueDay, type TodayIcon } from "@/lib/mgr/today-view";

/** Full-list destinations, including work the queue does not project. */
export const WORK_HREFS = {
  all: "/work", orders: "/orders", transfers: "/transfers", batches: "/batches",
  runs: "/packaging", POs: "/purchase-orders", routes: "/routes",
  pick: "/pick", replenishment: "/replenishment",
};
/** Only kinds actually returned by list_work can filter the queue. */
export const WORK_FILTER_CHIPS: ("all" | WorkKind)[] = ["all", "orders", "batches", "POs", "routes"];
export const WORK_CHIPS = Object.keys(WORK_HREFS);

/** What each destination shows: "Queue", then the sidebar's name for the page the chip
 *  opens, so a tab never names its page differently from the sidebar (#1104).
 *  A chip whose page is not in the sidebar keeps its identity as a label. workHrefsFor drops
 *  such chips; work-filter-accessibility.test.ts pins each to a sidebar name. */
const WORK_NAV = STAFF_NAV.find(item => item.href === "/work")?.children ?? [];
function chipLabel(chip: string, href: string): string {
  if (chip === "all") return "Queue";
  return WORK_NAV.find(item => item.href === href)?.label ?? chip;
}
export const WORK_LABELS: Record<string, string> = Object.fromEntries(
  Object.entries(WORK_HREFS).map(([chip, href]) => [chip, chipLabel(chip, href)]),
);

export const WORK_FILTER_LABELS = { ...WORK_LABELS, all: "All tasks" };

/** An empty filter describes only the queue, not the full document lists. */
export function workEmpty(chip: string): EmptyState {
  return { title: chip === "all" ? "No tasks in your queue" : `No tasks for ${WORK_LABELS[chip].toLowerCase()} in your queue` };
}

export type WorkRowView = {
  key: string;
  kind: WorkKind;
  title: string;
  detail: string;
  verb: string;
  tone: "info" | "attention" | "success";
  warning?: boolean;
  href?: string;
  /** The order this row is about, live only: its title opens the order sheet (lib/mgr/order-sheet.ts). */
  orderId?: string;
  /** The customer an order row is for, drawn in its own column as on Today. */
  customer?: string;
  supplier?: string;
  /** An order row whose requested ship day has passed: the Overdue badge. */
  overdue?: boolean;
  icon?: TodayIcon;
};

export type WorkViewModel = {
  rows: WorkRowView[];
  workChips: string[];
  /** Full-list destinations, separate from queue filters. */
  workHrefs: Record<string, string>;
  workChipIndex: number;
  defaults?: WorkKind[];
};

export type WorkSnapshot = { rows: WorkRowView[] };

export function toWorkViewProps({ rows }: WorkSnapshot): WorkViewModel {
  return { rows, workChips: WORK_FILTER_CHIPS, workHrefs: WORK_HREFS, workChipIndex: 0 };
}

/** The brewery's time zone and its day (breweryDate), which the page reads once. */
export type WorkClock = { timeZone: string; today: string };

/** Only an order row's dueAt is a ship day (Today's rule, pastDueDay); a purchase
 *  order's or route's date-only due date is not judged here. */
export function workFromQuery(rows: WorkRow[], defaults: WorkKind[], clock: WorkClock): WorkViewModel {
  const icons: Record<WorkKind, NonNullable<WorkRowView["icon"]>> = { orders: "package", transfers: "package", batches: "thermo", runs: "package", POs: "truck", routes: "route" };
  return { ...toWorkViewProps({ rows: rows.map(row => ({ key: `${row.kind}:${row.id}`, kind: row.kind, title: row.poNumber ?? row.label, detail: row.detail, verb: row.verb, tone: row.tone, warning: row.tone === "attention", href: row.href,
    ...(row.orderId ? { orderId: row.orderId } : {}),
    ...(row.customerName ? { customer: row.customerName } : {}),
    ...(row.supplierName ? { supplier: row.supplierName } : {}),
    ...(row.orderId && row.dueAt && pastDueDay(row.dueAt, clock.timeZone, clock.today) ? { overdue: true } : {}),
    icon: icons[row.kind] })) }), defaults };
}

export function filterWorkRows(model: WorkViewModel, chip: string) {
  return model.rows.filter(row => chip === "all" ? !model.defaults || model.defaults.includes(row.kind) : row.kind === chip);
}
