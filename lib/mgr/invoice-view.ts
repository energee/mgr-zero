// lib/mgr/invoice-view.ts — view-model for one invoice, read as a document
// (#977). get_invoice + list_invoice_questions paint the domain; adapters
// supply mapping facts. It also owns the invoice's price summary: subtotals by
// exact line kind, the current total, and the balance and cash, from
// QuickBooks or from the payments recorded in MGR (#1045), and whether the
// invoice takes a payment.
import { formatDate } from "@/lib/date-format";
import type { PriceSummaryModel } from "@/components/mgr/views/price-summary";
import { docNo } from "./doc-no";
import { lineLabel, type BrandedSku } from "./brand-lines";
import type { PaymentMethod } from "./enums";
import { PAYMENT_METHOD_LABEL } from "./labels";
import { money, toCents } from "./money";
import { isNumber, numberNotationError } from "./quantity-input";
import { submitReason } from "./submit-reason";
import { invoiceDetailSettlement } from "./commerce-workflow";
import type { InvoiceSettlement } from "./invoice-state";

export type InvoiceLineView = {
  key: string;
  /** The SKU's brand and format, as the order names it (lineLabel), or the stored description when the line has no SKU. */
  name: string;
  /** The stored description, when it differs from the name. */
  description?: string;
  qty: string;
  unitPrice: string;
  /** The stored amount_cents, never recomputed from qty × unit price. */
  amount: string;
};

export type InvoiceQuestionView = {
  key: string;
  id: string;
  body: string;
  /** The brewery-local day the buyer asked. */
  askedOn: string;
  answered: boolean;
};

export type InvoiceMappingView = {
  key: string;
  title: string;
  detail: string;
  tone?: "" | "w" | "ok";
  /** The viewer cannot fix it from this invoice: no local record, or a brewery-wide item only Admin maps. */
  unavailable?: boolean;
};

/** One get_invoice payment; void is its invoice_payment_voids row, or null. */
export type InvoicePaymentRecord = { id: string; amount_cents: number; received_on: string; method: PaymentMethod; reference: string | null; void: { reason: string } | null };

export type InvoicePaymentView = {
  key: string;
  id: string;
  amount: string;
  receivedOn: string;
  method: string;
  reference?: string;
  /** Set only on a voided payment. */
  voidReason?: string;
};

export type InvoiceViewModel = {
  backHref?: string;
  title: string;
  /** Printed at the top; the screen leaves it out. The address is null when Settings has none. */
  letterhead: { name: string; address: string | null };
  customer: string;
  /** The document's state in words, from invoiceCurrentState. */
  state: { label: string; tone: "" | "w" | "ok" };
  /** Issued, Due on invoices only, and links between credits and their sale.
   *  Paid only when backed by a local payment's received day or a historical import.
   *  Then the Order it bills, through its shipment, linked on the live page. */
  facts: { label: string; value: string; href?: string }[];
  summary: PriceSummaryModel;
  lines: InvoiceLineView[];
  questions: InvoiceQuestionView[];
  mappings?: InvoiceMappingView[];
  /** Payments recorded in MGR, newest received first, voided ones included. */
  payments: InvoicePaymentView[];
  /** What is still owed in MGR, which a write-off gives up; null when nothing is, or MGR does not own the balance. */
  localBalanceCents: number | null;
  /** The most a payment may be (the balance) when record_invoice_payment would
   *  accept one, or null when the invoice takes no payment: the same refusals,
   *  said here, not in the page. */
  paymentBalanceCents: number | null;
};

export type InvoiceSnapshot = {
  relatedDocuments?: { id: string; invoice_no: number | null; kind: "invoice" | "credit_memo" }[];
  backHref?: string;
  /** breweries.timezone: question days use the brewery's day, not the UTC prefix (#442). */
  timeZone: string;
  invoice: {
    id: string;
    invoice_no: number | null;
    kind: "invoice" | "credit_memo";
    issued_on: string;
    due_on: string | null;
    paid_at: string | null;
    /** Set once QuickBooks identified the invoice; then QuickBooks owns its balance. */
    qbo_invoice_id: string | null;
    has_qbo_credit_push: boolean;
    qbo_remote_state?: "live" | "voided" | "deleted";
    /** not_synced: issued before the books opened, so never pushed and never mapped. */
    qbo_sync_status?: "pending" | "pushed" | "push_failed" | "not_synced";
    qbo_balance_cents?: number | null;
    qbo_total_cents?: number | null;
    /** Set by sync when accounting edited the invoice in QuickBooks: the only authority for "edited". */
    qbo_accountant_drift?: boolean;
    /** QuickBooks TotalTax; qbo_total_cents includes it. */
    qbo_tax_cents?: number | null;
    /** Cash QuickBooks recorded against the invoice; credits and write-downs are not cash. */
    qbo_cash_collected_cents?: number;
    written_off_at?: string | null;
    breweries: { name: string; invoice_address: string | null };
    customers: { name: string } | null;
    /** The shipment it bills and that shipment's order; null for a credit memo. */
    shipments?: { orders: { id: string; order_no: number | null } | null } | null;
  };
  lines: {
    id: string;
    /** invoice_lines.kind: sku, keg_deposit, keg_deposit_refund, one_way_keg_fee, adjustment. */
    kind: string;
    qty: number;
    unit_price_cents: number;
    amount_cents: number;
    description: string;
    /** get_invoice's SKU with its brand and format, which name the line. */
    skus: BrandedSku;
  }[];
  questions: {
    id: string;
    body: string;
    created_at: string;
    answered_at: string | null;
    customers: { name: string } | null;
  }[];
  /** Mapping facts from the connected company, or fixture equivalents. */
  mappings?: InvoiceMappingView[];
  /** get_invoice's ledger: the payments, a pending or a successful push, and the unvoided sum. */
  payments: InvoicePaymentRecord[];
  hasPendingPush: boolean;
  wasPushedToQbo: boolean;
  localPaidCents: number;
  localCreditCents: number;
};

/** Required mappings for a new invoice or credit in the connected company.
 * Admin maps the shared items; Sales can still repair the customer. */
export function invoiceMappingRows(customer: { name: string; qbo_customer_id: string | null; qbo_realm_id: string | null } | null,
  lines: { kind: string }[], realm: string,
  items: { beerSalesItemId?: string | null; depositItemId?: string | null; oneWayFeeItemId?: string | null },
  canMapBrewerywide: boolean): InvoiceMappingView[] {
  const customerMapped = Boolean(customer?.qbo_customer_id && customer.qbo_realm_id === realm);
  const rows: InvoiceMappingView[] = customerMapped ? [] : [{ key: "customer", title: "Customer mapping", detail: "QuickBooks customer is missing", tone: "w", unavailable: !customer }];
  if (!items.beerSalesItemId && lines.some(line => line.kind === "sku")) {
    rows.push({ key: "beer_sales", title: "Beer Sales mapping", detail: canMapBrewerywide
      ? "Map Beer Sales in Accounting for all beer invoices and credits."
      : "Ask an Admin to map Beer Sales in Accounting.", tone: "w", unavailable: !canMapBrewerywide });
  }
  if (!items.depositItemId && lines.some(line => line.kind === "keg_deposit" || line.kind === "keg_deposit_refund")) {
    rows.push({ key: "deposit", title: "Keg deposit mapping", detail: canMapBrewerywide
      ? "QuickBooks deposit item is missing"
      : "Ask an Admin to map the keg deposit item in Accounting.", tone: "w", unavailable: !canMapBrewerywide });
  }
  if (!items.oneWayFeeItemId && lines.some(line => line.kind === "one_way_keg_fee")) {
    rows.push({ key: "one_way_fee", title: "One-way keg fee mapping", detail: canMapBrewerywide
      ? "QuickBooks one-way keg fee item is missing"
      : "Ask an Admin to map the one-way keg fee item in Accounting.", tone: "w", unavailable: !canMapBrewerywide });
  }
  return rows;
}

/** Summary rows by exact invoice_lines.kind; any other kind is an adjustment, so the rows still add up. */
const KIND_GROUPS: [label: string, kinds: string[]][] = [
  ["Items", ["sku"]],
  ["Keg deposits", ["keg_deposit", "keg_deposit_refund"]],
  ["One-way keg fees", ["one_way_keg_fee"]],
];
const kindGroup = (kind: string) => KIND_GROUPS.find(([, kinds]) => kinds.includes(kind))?.[0] ?? "Adjustments";

const INVOICE_STATES: Record<InvoiceSettlement["state"], InvoiceViewModel["state"]> = {
  credit_memo: { label: "Credit memo", tone: "ok" },
  written_off: { label: "Written off", tone: "" },
  voided: { label: "Voided", tone: "w" },
  deleted: { label: "Deleted in QuickBooks", tone: "w" },
  credit_balance: { label: "Credit balance", tone: "ok" },
  settled: { label: "Settled", tone: "ok" },
  paid: { label: "Paid", tone: "ok" },
  no_payment_due: { label: "No payment due", tone: "ok" },
  partially_paid: { label: "Partially paid", tone: "" },
  unpaid: { label: "Unpaid", tone: "" },
};

/** Shared staff/buyer credit breakdown. Only the provider's tax field identifies
 * refunded tax; any remaining difference is an accounting change, not inferred tax. */
export function creditMemoSummaryRows(localCents: number, totalCents: number, taxCents: number | null | undefined): PriceSummaryModel["rows"] {
  const rows: PriceSummaryModel["rows"] = [];
  const refundedTax = taxCents ?? 0;
  if (refundedTax !== 0) rows.push({ label: "Tax refunded (QuickBooks)", value: money(-refundedTax) });
  const adjustment = totalCents - localCents + refundedTax;
  if (adjustment !== 0) rows.push({ label: "Other QuickBooks changes", value: money(adjustment) });
  return rows;
}

/** The invoice's money: subtotals by kind, one total, then the balance and
 *  cash. The QuickBooks total (zero included) wins over the local sum. Only
 *  the sync's accountant-edit flag makes it "edited": then the frozen MGR
 *  subtotal is labeled beside it. An unedited taxed invoice differs only by
 *  QuickBooks tax, which gets its own row. The balance is invoiceBalanceCents:
 *  MGR's ledger or QuickBooks. Only an invoice still owed shows it (a paid one
 *  only when the balance is known): a credit memo, voided, deleted or
 *  written-off document is not money due. */
function invoiceSummary(snapshot: InvoiceSnapshot, { localCents, totalCents, current: state, balance, ledgerOwned }: InvoiceSettlement & { localCents: number; totalCents: number }): PriceSummaryModel {
  const { invoice, lines } = snapshot;
  const byGroup = new Map<string, number>();
  for (const line of lines) {
    const group = kindGroup(line.kind);
    byGroup.set(group, (byGroup.get(group) ?? 0) + line.amount_cents);
  }
  const rows: PriceSummaryModel["rows"] = [...KIND_GROUPS.map(([label]) => label), "Adjustments"]
    .filter((label) => byGroup.has(label))
    .map((label) => ({ label, value: money(byGroup.get(label)!) }));
  if (invoice.kind === "credit_memo") {
    if (invoice.qbo_total_cents != null) rows.push(...creditMemoSummaryRows(localCents, totalCents, invoice.qbo_tax_cents));
    let note = "Credit issued to the customer, not money they owe.";
    if (invoice.qbo_remote_state === "deleted") note = "Deleted in QuickBooks. This credit is no longer available.";
    else if (invoice.qbo_remote_state === "voided") note = "Voided in QuickBooks. This credit is no longer available.";
    return { rows, total: { label: "Credit memo total", value: money(totalCents) }, note };
  }
  const edited = Boolean(invoice.qbo_accountant_drift);
  if (edited) rows.push({ label: "Frozen MGR line subtotal", value: money(localCents), staffOnly: true });
  else if (invoice.qbo_tax_cents != null && invoice.qbo_tax_cents > 0) rows.push({ label: "Tax (QuickBooks)", value: money(invoice.qbo_tax_cents) });
  const cash = invoice.qbo_cash_collected_cents ?? 0;
  const showSettlement = state === "unpaid" || (state === "paid" && balance != null);
  const settlement = showSettlement ? [
    { label: balance != null && balance < 0 ? "Credit balance" : "Outstanding balance", value: balance == null ? "Unknown" : money(Math.abs(balance)), strong: true },
    ...(cash > 0 ? [{ label: "Cash received in QuickBooks", value: money(cash) }] : []),
    ...(snapshot.localPaidCents > 0 ? [{ label: "Paid in MGR", value: money(snapshot.localPaidCents) }] : []),
    ...(ledgerOwned && snapshot.localCreditCents > 0 ? [{ label: "Credited in MGR", value: money(snapshot.localCreditCents) }] : []),
  ] : undefined;
  return {
    rows,
    total: { label: edited ? "Current invoice total" : "Total", value: money(totalCents) },
    note: edited ? "Edited in QuickBooks. The original lines do not change."
      : state === "voided" ? "Voided in QuickBooks. Nothing is owed."
      : invoice.qbo_total_cents != null ? "From QuickBooks." : "Sum of the invoice lines.",
    staffNote: edited ? "Review the difference in QuickBooks." : undefined,
    settlement,
  };
}

const paymentView = (p: InvoicePaymentRecord): InvoicePaymentView => ({
  key: p.id,
  id: p.id,
  amount: money(p.amount_cents),
  receivedOn: formatDate(p.received_on),
  method: PAYMENT_METHOD_LABEL[p.method],
  ...(p.reference ? { reference: p.reference } : {}),
  ...(p.void ? { voidReason: p.void.reason } : {}),
});

/** The Record payment form's value: dollars and a YYYY-MM-DD day, as typed. */
export type InvoicePaymentValue = { amount: string; receivedOn: string; method: PaymentMethod | ""; reference: string };

/** What is wrong with a typed payment amount, shown under Amount: exponent
 *  notation, or anything but dollars and cents from $0.01 to the balance.
 *  Empty is not an error; the reason names it. */
export function invoicePaymentAmountError(amount: string, balanceCents: number): string | undefined {
  if (amount === "") return undefined;
  const notation = numberNotationError(amount);
  if (notation) return notation;
  const cents = toCents(amount) ?? 0;
  const fits = isNumber(amount) && (amount.trim().split(".")[1]?.length ?? 0) <= 2 && cents > 0 && cents <= balanceCents;
  return fits ? undefined : `Enter an amount from $0.01 to ${money(balanceCents)}, in dollars and cents.`;
}

/** Why Record payment is withheld (#1485), or null when ready: an amount
 *  above $0.00 and at most the balance, a method, and a received day no later
 *  than today; a day before issue is a prepayment. record_invoice_payment
 *  checks the same again. */
export function invoicePaymentReason(value: InvoicePaymentValue, balanceCents: number, today: string): string | null {
  const missing: string[] = [];
  if (value.amount === "" || invoicePaymentAmountError(value.amount, balanceCents)) missing.push(`an amount from $0.01 to ${money(balanceCents)}`);
  if (value.receivedOn === "" || value.receivedOn > today) missing.push("a received day no later than today");
  if (value.method === "") missing.push("a method");
  return submitReason(missing);
}

/** "INV-0207" or "CM-0208": the invoice page's heading, browser title and the mapping page's way back. */
export function invoiceTitle(invoice: { kind: "invoice" | "credit_memo"; invoice_no: number | null }): string {
  return invoice.kind === "credit_memo" ? docNo("CM", invoice.invoice_no, "Credit memo") : docNo("INV", invoice.invoice_no, "Invoice");
}

/** Map a get_invoice + list_invoice_questions payload onto InvoiceView. */
export function toInvoiceViewProps(snapshot: InvoiceSnapshot): InvoiceViewModel {
  const { invoice, lines, questions, mappings, backHref, timeZone } = snapshot;
  const settlement = invoiceDetailSettlement(snapshot);
  const { state } = settlement;
  const order = invoice.shipments?.orders;
  // Payments are newest first. Otherwise paid_at can be a sync or credit closure, not a receipt.
  const paidOn = state === "paid"
    ? snapshot.payments.find(payment => !payment.void)?.received_on
      ?? (invoice.qbo_sync_status === "not_synced" ? invoice.paid_at : null)
    : null;
  return {
    backHref,
    title: invoiceTitle(invoice),
    letterhead: { name: invoice.breweries.name, address: invoice.breweries.invoice_address },
    customer: invoice.customers?.name ?? "—",
    state: INVOICE_STATES[state],
    facts: [
      { label: "Issued", value: formatDate(invoice.issued_on) },
      ...(invoice.kind === "invoice" ? [{ label: "Due", value: invoice.due_on ? formatDate(invoice.due_on) : "Not set" }] : []),
      ...(snapshot.relatedDocuments ?? []).map(document => ({
        label: invoice.kind === "credit_memo" ? "Credits invoice" : "Credits",
        value: invoiceTitle(document), href: `/invoices/${document.id}`,
      })),
      ...(paidOn ? [{ label: "Paid", value: formatDate(paidOn, timeZone) }] : []),
      ...(order ? [{ label: "Order", value: docNo("ORD", order.order_no, "Order"), ...(backHref ? { href: `/orders/${order.id}` } : {}) }] : []),
    ],
    summary: invoiceSummary(snapshot, settlement),
    lines: lines.map((l) => {
      const name = l.skus ? lineLabel(l.skus).name : l.description;
      return {
        key: l.id,
        name,
        ...(l.description && l.description !== name ? { description: l.description } : {}),
        qty: String(Number(l.qty)),
        unitPrice: money(l.unit_price_cents),
        amount: money(l.amount_cents),
      };
    }),
    questions: questions.map((q) => ({
      key: q.id,
      id: q.id,
      body: q.body,
      askedOn: formatDate(q.created_at, timeZone),
      answered: Boolean(q.answered_at),
    })),
    // The rows serve a push: an unvoided payment blocks it, as in qboInvoicePresentation, and a
    // not_synced invoice (from before the books opened) is never pushed (#1515).
    mappings: snapshot.localPaidCents > 0 || invoice.qbo_sync_status === "not_synced" ? undefined : mappings,
    payments: snapshot.payments.map(paymentView),
    localBalanceCents: settlement.hasLocalBalanceDue ? settlement.balance : null,
    paymentBalanceCents: settlement.paymentBalanceCents,
  };
}
