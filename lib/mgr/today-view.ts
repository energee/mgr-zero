// lib/mgr/today-view.ts — view-model for Today and the persona landings.
import type { EmptyState } from "./empty-state";
import type { TodayItem } from "@/lib/commands/today";
import type { WorkflowDecision } from "./workflow";
import type { TaproomTodayRow } from "@/lib/mgr/taproom-today";
import { breweryDate, formatDateTime, formatMonthDay, formatTimeOfDay } from "@/lib/date-format";
import { money } from "@/lib/mgr/money";
import { hasAnyRole } from "@/lib/mgr/roles";

export type TodayIcon = "package" | "truck" | "route" | "thermo" | "beer" | "task" | "invoice";

export type TodayRowView = {
  key: string;
  /** The record: an order, invoice, batch or vessel label. */
  title: string;
  /** The order this row is about, live only: tapping the row opens it in the order sheet (lib/mgr/order-sheet.ts). */
  orderId?: string;
  /** The customer the record is for, drawn in its own column (#1512). */
  customer?: string;
  supplier?: string;
  /** Where the record stands (TODAY_STATE), drawn as the State column's badge. */
  state?: string;
  /** Past its due day or time: an Overdue badge beside the state, not words in the detail. */
  overdue?: boolean;
  /** An order's requested ship day, "Oct 8", drawn as the Ships column; from dueAt, so the detail need not repeat it. */
  ships?: string;
  /** An order's amount before tax, "$240.50", drawn as the Amount column. */
  amount?: string;
  /** What the other columns do not say; "" when they say it all. */
  detail: string;
  verb?: string;
  tone?: "info" | "attention" | "success" | "primary";
  trailing?: string;
  warning?: boolean;
  href?: string;
  icon?: TodayIcon;
  /** get_today's due instant, kept only when the item has one (#717). */
  dueAt?: string;
};

/** A ship or route date is past due once its brewery day is before today's (#993); Work judges order rows by it too. */
export const pastDueDay = (dueAt: string, timeZone: string, today: string) => breweryDate(timeZone, new Date(dueAt)) < today;

/** A timed due instant (a tank reading's) is past due once it arrives; Work judges reading rows by it too. */
export const pastDueTime = (due: Date, now: Date) => due <= now;

/** A quick action above Today's rows; the inventory leaves out `href`. */
export type TodayAction = { label: string; href?: string };

export type TodayViewModel = {
  actions?: TodayAction[];
  salesLinks?: { title: string; detail: string; href: string }[];
  empty?: EmptyState;
  emptyVerb?: string;
  rows: TodayRowView[];
};

/** Today's quick actions in drawing order, each with the roles it is offered
 *  to (#1513). Admin is offered all four. Record movement passes `from` so its
 *  form returns to Today when it closes (#1475). */
const TODAY_ACTIONS: readonly (Required<TodayAction> & { roles: readonly string[] })[] = [
  { label: "New order", href: "/orders/new", roles: ["sales"] },
  { label: "Record movement", href: "/inventory?recordMovement=1&from=/", roles: ["warehouse"] },
  { label: "Receive PO", href: "/purchase-orders", roles: ["warehouse"] },
  { label: "New batch", href: "/batches", roles: ["brewer"] },
];

/** The quick actions a person holding `roles` is offered on Today. */
export function todayActions(roles: readonly string[]): TodayAction[] {
  return TODAY_ACTIONS.filter((a) => hasAnyRole(roles, ["admin", ...a.roles])).map(({ label, href }) => ({ label, href }));
}

const SUBJECT_ICON: Record<TodayItem["subjectType"], TodayIcon> = {
  order: "package",
  delivery: "route",
  occupancy: "thermo",
  invoice: "invoice",
  brew_record: "beer",
  packaging_run: "package",
};

/** The verb and tone each Today reason offers. Today and Work (lib/commands/landings.ts)
 *  both read it through todayAction; it lives here so the inventory import does not register commands. */
const TODAY_VERB: Record<TodayItem["reason"], [string, "info" | "attention" | "success"]> = {
  submitted_order: ["Confirm", "success"],
  pick_due: ["Pick", "info"],
  ship_due: ["Ship", "info"],
  restock_due: ["Put back", "attention"],
  delivery_next: ["Resume", "info"],
  refused_return: ["Check in", "attention"],
  refused_credit: ["Return and credit", "attention"],
  fermentation_reading_overdue: ["Record", "info"],
  packaging_pending: ["Reconcile packaging", "attention"],
  ingredients_pending: ["Reconcile ingredients", "attention"],
  packaging_overdue: ["View run", "attention"],
  shipped_not_invoiced: ["Add to route", "attention"],
  invoice_question: ["Answer", "info"],
};

/** The Today reader routes a transfer to Complete instead of Ship, and uninvoiced beer to its order for someone who cannot plan routes. */
export function todayAction(item: Pick<TodayItem, "reason" | "href">) {
  const [verb, tone] = TODAY_VERB[item.reason];
  if (item.reason === "ship_due" && item.href.endsWith("/complete")) return { verb: "Complete transfer", tone };
  if (item.reason === "shipped_not_invoiced" && item.href.startsWith("/orders/")) return { verb: "View order", tone };
  return { verb, tone };
}

const reviewSubject = {
  order: { command: "get_order", label: "Review order" },
  delivery: { command: "get_delivery_stop", label: "Review delivery stop" },
  occupancy: { command: "list_occupancies", label: "Review occupied tanks" },
  invoice: { command: "list_invoice_questions", label: "Review buyer questions" },
  brew_record: { command: "get_brew_record", label: "Review brew record" },
  packaging_run: { command: "get_packaging_run", label: "Review packaging run" },
} satisfies Record<TodayItem["subjectType"], { command: string; label: string }>;

const reviewPendingPackaging = { command: "list_late_packaging_sources", label: "Review pending packaging" };

/** Today is a queue, not a single selected record. Review before proposing changes. */
export function todayWorkflow(items: TodayItem[]): WorkflowDecision {
  if (!items.length) return { state: "nothing_waiting" };
  return {
    state: "work_due",
    attention: [...new Set(items.map(item => item.reason))],
    actions: [...new Set(items.map(item => item.reason === "packaging_pending" ? reviewPendingPackaging : reviewSubject[item.subjectType]))],
  };
}

/** Each reason's State column word. Not the chat labels (lib/chat/contracts.ts):
 *  those title a message and leave out ship due and refused beer. */
export const TODAY_STATE: Record<TodayItem["reason"], string> = {
  submitted_order: "Submitted",
  pick_due: "Pick due",
  ship_due: "Ship due",
  restock_due: "Restock due",
  delivery_next: "Next stop",
  refused_return: "Refused",
  refused_credit: "Refused",
  fermentation_reading_overdue: "Reading due",
  packaging_pending: "Packaging pending",
  ingredients_pending: "Ingredients pending",
  packaging_overdue: "Packaging due",
  shipped_not_invoiced: "Shipped, not invoiced",
  invoice_question: "Question",
};

export type TodaySnapshot = {
  actions?: TodayAction[];
  roles?: readonly string[];
  empty?: EmptyState;
  emptyVerb?: string;
  rows?: TodayRowView[];
  items?: TodayItem[];
  taproom?: TaproomTodayRow[];
  /** breweries.timezone; required when any item carries a dueAt (timed or a ship/route date). */
  timeZone?: string;
  /** The clock that decides overdue versus due; tests pin it. */
  now?: Date;
};

/** Reasons whose dueAt is a real instant. The others (ship, route and packaging dates)
 *  store midnight of a calendar day that their detail already names, so a clock
 *  time there would be invented. */
const TIMED_DUE: TodayItem["reason"][] = ["fermentation_reading_overdue"];

/** "since 12:30 PM" when past due (the row's Overdue badge says the rest) or
 *  "due 6:00 PM", in the brewery zone; a due time on another brewery day also names the date. */
function dueText(due: Date, timeZone: string, now: Date): string {
  const when = breweryDate(timeZone, due) === breweryDate(timeZone, now) ? formatTimeOfDay(due, timeZone) : formatDateTime(due, timeZone);
  return pastDueTime(due, now) ? `since ${when}` : `due ${when}`;
}

export const NOTHING_WAITING: EmptyState = { title: "No tasks due in your queue" };

const SALES_LINKS = [
  { title: "Orders", detail: "Continue a draft or check an order", href: "/orders" },
  { title: "Customers", detail: "Find an account or ship-to", href: "/customers" },
  { title: "Invoices", detail: "Review balances and payments", href: "/invoices" },
];

export function toTodayViewProps(s: TodaySnapshot): TodayViewModel {
  return {
    ...todayRows(s),
    ...(s.actions ? { actions: s.actions } : {}),
    ...(s.roles && hasAnyRole(s.roles, ["admin", "sales"]) ? { salesLinks: SALES_LINKS } : {}),
  };
}

/** An order's detail without what the State and Ships cells already say. get_today
 *  writes "<state> · ships <date>[ · changed after pick | · picked short]" or "<state> · no ship date"
 *  (and Slack and Work still read that whole text); Today keeps the rest. */
/** The detail's parts without a leading one that repeats the State column ("reading due" under "Reading due"). */
function withoutState(detail: string, state: string): string[] {
  return detail.split(" · ").filter((part, i) => !(i === 0 && part.toLowerCase() === state.toLowerCase()));
}

function orderDetail(detail: string, state: string, ships: string | undefined): string {
  return withoutState(detail, state).filter((part) => !(ships && part.startsWith("ships "))).join(" · ");
}

function todayRows(s: TodaySnapshot): TodayViewModel {
  if (s.rows !== undefined) {
    return { empty: s.empty, emptyVerb: s.emptyVerb, rows: s.rows };
  }
  if (s.taproom) {
    return {
      empty: s.empty,
      emptyVerb: s.emptyVerb,
      rows: s.taproom.map((row) => ({
        key: row.href,
        title: row.label,
        detail: row.detail,
        verb: row.verb,
        tone: "info",
        href: row.href,
      })),
    };
  }
  const items = s.items ?? [];
  if (items.length === 0) {
    return {
      empty: s.empty ?? NOTHING_WAITING,
      emptyVerb: s.emptyVerb,
      rows: [],
    };
  }
  const now = s.now ?? new Date();
  const today = s.timeZone ? breweryDate(s.timeZone, now) : undefined;
  return {
    rows: items.map((it) => {
      const { verb, tone } = todayAction(it);
      if (it.dueAt && !s.timeZone) throw new Error(`toTodayViewProps: ${it.safeLabel} has a dueAt and needs the brewery time zone`);
      const timed = it.dueAt && TIMED_DUE.includes(it.reason) ? new Date(it.dueAt) : null;
      const pastDay = Boolean(it.dueAt && !timed && pastDueDay(it.dueAt, s.timeZone!, today!));
      const overdue = pastDay || Boolean(timed && pastDueTime(timed, now));
      const order = it.subjectType === "order";
      const ships = order && it.dueAt ? formatMonthDay(breweryDate(s.timeZone!, new Date(it.dueAt))) : undefined;
      let detail = it.detail;
      if (timed) detail = [...withoutState(it.detail, TODAY_STATE[it.reason]), dueText(timed, s.timeZone!, now)].join(" · ");
      else if (order) detail = orderDetail(it.detail, TODAY_STATE[it.reason], ships);
      return {
        key: `${it.reason}:${it.subjectId}`,
        title: it.safeLabel,
        ...(order ? { orderId: it.subjectId } : {}),
        ...(it.customerName ? { customer: it.customerName } : {}),
        state: TODAY_STATE[it.reason],
        ...(overdue ? { overdue } : {}),
        ...(ships ? { ships } : {}),
        ...(it.amountCents != null ? { amount: money(it.amountCents) } : {}),
        detail,
        ...(it.dueAt ? { dueAt: it.dueAt } : {}),
        verb,
        tone,
        href: it.href,
        warning: tone === "attention" || it.reason === "pick_due" || pastDay,
        icon: it.reason === "packaging_pending" ? "package" : SUBJECT_ICON[it.subjectType],
      };
    }),
  };
}
