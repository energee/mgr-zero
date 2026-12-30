// lib/mgr/portal-invoice-view.ts — view-model for one portal invoice. Domain
// comes from portal_invoice (number, total, due/status, lines, the order it
// bills, brewery phone).
// Pay vs unavailable vs paid is a presentation prop on the view, not a mode.
import { formatDate } from "@/lib/date-format";
import { docNo } from "./doc-no";
import { byBrand, lineLabel, type BrandedSku } from "./brand-lines";
import { money } from "./money";
import { invoiceCurrentTotalCents } from "./invoice-state";
import { creditMemoSummaryRows } from "./invoice-view";
import { buyerInvoicePayment, buyerInvoiceState, type BuyerInvoiceState } from "./commerce-workflow";

export type PortalInvoiceLineView = {
  key: string;
  /** A SKU line's "Brand · Format" (lineLabel); otherwise its description or kind. */
  item: string;
  /** The brand's alias, muted under the item. */
  alias?: string;
  qty: string;
  /** The unit price; empty for a line without one. */
  each: string;
  amount: string;
};

export type PortalInvoiceViewModel = {
  backHref?: string;
  title: string;
  total: string;
  /** Provider refund tax and other changes reconciling a credit's frozen lines to its total. */
  creditSummary: { label: string; value: string }[];
  /** Current known outstanding balance, distinct from the invoice's gross total. */
  balanceDue?: string;
  due?: string;
  paidOn?: string;
  paid: boolean;
  payable: boolean;
  kind: "invoice" | "credit_memo";
  issued: string;
  status: "Credit" | "Credit balance" | "Paid" | "Unpaid" | "Settled" | "No payment due" | "Voided" | "Deleted" | "Written off" | "Review";
  breweryName: string;
  breweryPhone: string | null;
  questionSent?: string;
  lines: PortalInvoiceLineView[];
  /** The order this invoice bills; absent for a credit memo or an invoice with no shipment. */
  order?: { title: string; href: string };
};

const STATUS = { unpaid: "Unpaid", paid: "Paid", voided: "Voided", deleted: "Deleted", written_off: "Written off", credit_memo: "Credit", review: "Review", settled: "Settled", credit_balance: "Credit balance", no_payment_due: "No payment due" } as const satisfies Record<BuyerInvoiceState, PortalInvoiceViewModel["status"]>;

/** The one status word a buyer reads for an invoice: the invoice list, the
 *  invoice page and the order page all ask here, so they cannot disagree.
 *  An unpaid invoice an accountant edited in QuickBooks reads Review. */
export function portalInvoiceStatus(invoice: Parameters<typeof buyerInvoiceState>[0]): PortalInvoiceViewModel["status"] {
  return STATUS[buyerInvoiceState(invoice)];
}

/** Financial state, not payment availability or provider-sync success. */
export const portalInvoiceStatusTone = {
  Paid: "ok",
  Settled: "ok",
  "No payment due": "ok",
  Unpaid: "w",
  Review: "w",
  Voided: "",
  Deleted: "",
  "Written off": "",
  Credit: "",
  "Credit balance": "ok",
} as const satisfies Record<PortalInvoiceViewModel["status"], "" | "ok" | "w">;

export type PortalInvoiceSnapshot = {
  backHref?: string;
  invoice: {
    id: string;
    invoice_no: number | null;
    kind: "invoice" | "credit_memo";
    issued_on: string;
    due_on: string | null;
    paid_at: string | null;
    settled_without_payment?: boolean;
    no_payment_due?: boolean;
    qbo_remote_state?: "live" | "voided" | "deleted";
    qbo_balance_cents?: number | null;
    qbo_total_cents?: number | null;
    /** Exposed by portal_invoice_rows and selected by portal_invoice. */
    qbo_tax_cents?: number | null;
    qbo_accountant_drift?: boolean;
    written_off_at?: string | null;
    total_cents: number;
  };
  lines: {
    id: string;
    kind: string;
    qty: number;
    unit_price_cents: number | null;
    amount_cents: number;
    description: string | null;
    /** portal_invoice_rows embeds the brand (with alias) and format names. */
    skus: BrandedSku;
  }[];
  brewery: { name: string; customer_phone: string | null };
  latestQuestionOn?: string | null;
  /** The order its shipment came from (portal_shipments); null or absent when it has none. */
  order?: { id: string; order_no: number | null } | null;
};

/** Map a portal_invoice payload onto PortalInvoiceView. */
export function toPortalInvoiceViewProps({ invoice, lines, brewery, order, backHref, latestQuestionOn }: PortalInvoiceSnapshot): PortalInvoiceViewModel {
  const credit = invoice.kind === "credit_memo";
  const { state, payable } = buyerInvoicePayment(invoice);
  const totalCents = invoiceCurrentTotalCents(invoice, invoice.total_cents);
  return {
    backHref,
    title: docNo(credit ? "CM" : "INV", invoice.invoice_no, credit ? "Credit memo" : "Invoice"),
    total: money(totalCents),
    creditSummary: credit && invoice.qbo_total_cents != null
      ? creditMemoSummaryRows(lines.reduce((sum, line) => sum + line.amount_cents, 0), totalCents, invoice.qbo_tax_cents)
      : [],
    balanceDue: (state === "unpaid" || state === "review") && invoice.qbo_balance_cents != null ? money(invoice.qbo_balance_cents) : undefined,
    due: (state === "unpaid" || state === "review") && invoice.due_on ? formatDate(invoice.due_on) : undefined,
    // Legacy paid_at may be an invoice edit or sync confirmation, not settlement.
    paidOn: undefined,
    paid: state === "paid",
    payable,
    kind: invoice.kind,
    issued: formatDate(invoice.issued_on),
    status: STATUS[state],
    breweryName: brewery.name,
    breweryPhone: brewery.customer_phone,
    questionSent: latestQuestionOn ? `Question sent ${formatDate(latestQuestionOn)}` : undefined,
    // Beer lines by brand, as the order page lists them; deposits, fees and other charges after them.
    lines: [...byBrand(lines.filter((l) => l.skus)), ...lines.filter((l) => !l.skus)].map((l) => ({
      key: l.id,
      item: l.skus ? lineLabel(l.skus).name : l.description ?? l.kind,
      alias: l.skus ? lineLabel(l.skus).alias : undefined,
      qty: String(Number(l.qty)),
      each: l.unit_price_cents == null ? "" : money(l.unit_price_cents),
      amount: money(l.amount_cents),
    })),
    ...(order ? { order: { title: docNo("ORD", order.order_no, "Order"), href: `/portal/orders/${order.id}` } } : {}),
  };
}
