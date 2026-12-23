export type InvoiceCurrentState = "unpaid" | "paid" | "voided" | "deleted" | "written_off";

export function invoiceCurrentState(invoice: {
  paid_at: string | null;
  qbo_remote_state?: "live" | "voided" | "deleted";
  qbo_balance_cents?: number | null;
  written_off_at?: string | null;
}): InvoiceCurrentState {
  if (invoice.written_off_at) return "written_off";
  if (invoice.qbo_remote_state === "voided") return "voided";
  if (invoice.qbo_remote_state === "deleted") return "deleted";
  return invoice.paid_at && (invoice.qbo_balance_cents == null || invoice.qbo_balance_cents === 0) ? "paid" : "unpaid";
}

/** A zero live balance without a paid timestamp may reflect a credit, not cash. */
export function invoiceDocumentState(invoice: Parameters<typeof invoiceCurrentState>[0] & { kind: "invoice" | "credit_memo" }, current = invoiceCurrentState(invoice)) {
  if (current === "written_off" || current === "voided" || current === "deleted") return current;
  if (invoice.kind === "credit_memo") return "credit_memo";
  if (current === "unpaid" && invoice.qbo_remote_state === "live" && invoice.qbo_balance_cents === 0) return "settled";
  return current;
}

/** An invoice can take a credit memo (Return) only while it is still owed or
 *  paid. Written off, voided, or deleted in QuickBooks means nothing is owed,
 *  so crediting it would credit money never collected. A historical order's
 *  invoice (not_synced) moved no stock, so it has nothing to return.
 *  create_credit_memo_impl refuses the same states (#418). */
export const invoiceIsCreditable = (invoice: Parameters<typeof invoiceCurrentState>[0] & { kind: "invoice" | "credit_memo"; qbo_sync_status?: string }) =>
  invoice.kind === "invoice" && invoice.qbo_sync_status !== "not_synced" && ["unpaid", "paid"].includes(invoiceCurrentState(invoice));

/** The facts that decide who owns an invoice's balance. The names are
 *  InvoiceListRecord's, so a register row passes as is. */
type LedgerInvoice = {
  kind: "invoice" | "credit_memo";
  qbo_invoice_id: string | null;
  paid_at: string | null;
  qbo_balance_cents?: number | null;
  has_pending_qbo_push: boolean;
  was_pushed_to_qbo: boolean;
  local_paid_cents: number;
  local_credit_cents: number;
};

/** True when MGR's payment ledger, not QuickBooks, owns this invoice's balance
 *  (#1045, docs/plans/invoice-local-payments.md): an invoice QuickBooks never
 *  identified, with no pending push, never pushed to any company, and not
 *  marked paid outside the ledger, as a historical import is. A closure by
 *  payments or linked credits remains ledger-owned. A push of a linked
 *  credit blocks new payments without changing the sale's balance owner. */
export function invoiceLedgerOwnsBalance(invoice: LedgerInvoice): boolean {
  return invoice.kind === "invoice"
    && invoice.qbo_invoice_id == null
    && !invoice.has_pending_qbo_push
    && !invoice.was_pushed_to_qbo
    && (invoice.paid_at == null || invoice.local_paid_cents > 0 || invoice.local_credit_cents > 0);
}

const ledgerBalance = (invoice: LedgerInvoice, total: number) =>
  Math.max(0, total) - invoice.local_credit_cents - invoice.local_paid_cents;

/** The ledger's signed balance: gross total minus live linked credits and
 *  unvoided payments. Excess credit stays visible instead of becoming zero.
 *  Otherwise QuickBooks owns the balance, which stays null when unknown. */
export function invoiceBalanceCents(invoice: LedgerInvoice, totalCents: number): number | null {
  if (invoiceLedgerOwnsBalance(invoice)) return ledgerBalance(invoice, totalCents);
  return invoice.qbo_balance_cents ?? null;
}

type StaffInvoice = LedgerInvoice & Parameters<typeof invoiceCurrentState>[0] & {
  qbo_cash_collected_cents?: number;
  has_qbo_credit_push: boolean;
};

export type InvoiceSettlement = {
  current: InvoiceCurrentState;
  state: InvoiceCurrentState | "credit_memo" | "credit_balance" | "settled" | "no_payment_due" | "partially_paid";
  ledgerOwned: boolean;
  balance: number | null;
  hasLocalBalanceDue: boolean;
  paymentBalanceCents: number | null;
};

/** Credit closure can set paid_at. The signed ledger balance takes precedence. */
function settlementState(invoice: StaffInvoice, current: InvoiceCurrentState, total: number, ledgerOwned: boolean, balance: number | null) {
  const document = invoiceDocumentState(invoice, current);
  if (document !== "unpaid" && document !== "paid" && document !== "settled") return document;
  if (balance != null && balance < 0) return "credit_balance";
  if (ledgerOwned && invoice.local_credit_cents > 0 && balance === 0) return "settled";
  // Sync sets paid_at for any cash on a zero QuickBooks balance; cash below the total means credits closed the rest.
  if (!ledgerOwned && balance === 0 && invoice.qbo_cash_collected_cents != null && invoice.qbo_cash_collected_cents < total) return "settled";
  if (document !== "unpaid") return document;
  if (ledgerOwned && total <= 0) return "no_payment_due";
  const partlyPaid = invoice.local_paid_cents > 0
    || ((invoice.qbo_cash_collected_cents ?? 0) > 0 && (invoice.qbo_balance_cents ?? 0) > 0);
  return partlyPaid ? "partially_paid" : "unpaid";
}

/** Same payment eligibility for the register, document and agent. */
export function invoiceSettlement(invoice: StaffInvoice, total: number): InvoiceSettlement {
  const current = invoiceCurrentState(invoice);
  const ledgerOwned = invoiceLedgerOwnsBalance(invoice);
  const balance = ledgerOwned ? ledgerBalance(invoice, total) : invoice.qbo_balance_cents ?? null;
  const state = settlementState(invoice, current, total, ledgerOwned, balance);
  const hasLocalBalanceDue = ledgerOwned && !invoice.written_off_at && invoice.paid_at == null
    && balance != null && balance > 0;
  const paymentBalanceCents = hasLocalBalanceDue && !invoice.has_qbo_credit_push ? balance : null;
  return { current, state, ledgerOwned, balance, hasLocalBalanceDue, paymentBalanceCents };
}

/** QuickBooks totals are positive document amounts; MGR credits are signed.
 * A known provider zero wins too. Without a provider total, keep the frozen lines. */
export function invoiceCurrentTotalCents(
  invoice: { kind: "invoice" | "credit_memo"; qbo_total_cents?: number | null },
  localTotalCents: number,
) {
  if (invoice.qbo_total_cents == null) return localTotalCents;
  return invoice.kind === "credit_memo" ? 0 - invoice.qbo_total_cents : invoice.qbo_total_cents;
}
