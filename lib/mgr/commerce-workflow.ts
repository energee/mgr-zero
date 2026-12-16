import type { WorkflowDecision } from "@/lib/mgr/workflow";
import { invoiceBalanceCents, invoiceCurrentState, invoiceCurrentTotalCents, invoiceIsCreditable, invoiceIsSettledWithoutPayment, invoiceLedgerOwnsBalance, invoicePaymentBalanceCents, type InvoiceCurrentState } from "./invoice-state";
import type { ReleaseRow } from "./release-view";
import type { PortalQuote } from "./review-order-view";

type BuyerInvoice = Parameters<typeof invoiceCurrentState>[0] & {
  kind: "invoice" | "credit_memo";
  qbo_accountant_drift?: boolean;
};

export type BuyerInvoiceState = InvoiceCurrentState | "credit_memo" | "review" | "settled" | "credit_balance";

export function buyerInvoiceState(invoice: BuyerInvoice): BuyerInvoiceState {
  const current = invoiceCurrentState(invoice);
  if (current === "written_off" || current === "voided" || current === "deleted") return current;
  if (invoice.kind === "credit_memo") return "credit_memo";
  if (current === "unpaid" && invoice.qbo_balance_cents != null && invoice.qbo_balance_cents < 0) return "credit_balance";
  if (invoiceIsSettledWithoutPayment(invoice)) return "settled";
  if (current === "unpaid" && invoice.qbo_accountant_drift) return "review";
  return current;
}

/** Financial eligibility only; the payment broker still checks provider availability. */
function buyerInvoiceWorkflow(invoice: BuyerInvoice): WorkflowDecision {
  const state = buyerInvoiceState(invoice);
  const payable = buyerInvoicePayable(invoice);
  let recovery: string | undefined;
  if (state === "review") recovery = "Contact the brewery to review the accounting changes before arranging payment.";
  else if (state === "unpaid") recovery = payable
    ? "Open this invoice in the customer portal to check online payment availability."
    : "Contact the brewery to confirm the balance and arrange payment.";
  return {
    state,
    ...(state === "review" ? { attention: ["accounting_review_required"] } : {}),
    ...(state === "unpaid" && !payable ? { attention: ["payment_balance_unavailable"] } : {}),
    actions: [{ command: "raise_invoice_question", label: "Question this invoice" }],
    ...(recovery ? { recovery } : {}),
  };
}

export function buyerInvoicePayable(invoice: BuyerInvoice): boolean {
  return buyerInvoiceState(invoice) === "unpaid"
    && typeof invoice.qbo_balance_cents === "number" && invoice.qbo_balance_cents > 0;
}

type BuyerOrder = { status: string };

export function buyerOrderAction(order: BuyerOrder): "edit" | "reorder" | undefined {
  if (order.status === "draft") return "edit";
  if (order.status === "shipped") return "reorder";
  return undefined;
}

/** Editing and reordering are different flows: neither submits an existing order again. */
function buyerOrderWorkflow(order: BuyerOrder): WorkflowDecision {
  const action = buyerOrderAction(order);
  if (action === "edit") return {
    state: "draft",
    actions: [
      { command: "portal_catalog", label: "Review current offers" },
      { command: "get_portal_account", label: "Review delivery details" },
      { command: "portal_quote_order", label: "Review order", blockedBy: "current_offers_and_delivery_required" },
    ],
    recovery: "Continue editing the draft, then review current offers and delivery details before placing it.",
  };
  if (action === "reorder") return {
    state: "shipped",
    actions: [{ command: "portal_catalog", label: "Reorder from current offers" }],
    recovery: "A reorder starts a new cart with current offers and prices; the shipped order stays unchanged.",
  };
  const state = ["submitted", "confirmed", "picked", "cancelled"].includes(order.status) ? order.status : "unknown";
  return {
    state,
    ...(state !== "unknown" && state !== "cancelled" ? { recovery: "Contact the brewery if this placed order needs a change." } : {}),
  };
}

export function invoiceQuestionWorkflow(answeredAt: string | null): WorkflowDecision {
  if (answeredAt) return { state: "answered" };
  return {
    state: "unanswered",
    attention: ["buyer_question_unanswered"],
    actions: [{ command: "resolve_invoice_question", label: "Mark answered after replying", blockedBy: "reply_required" }],
    recovery: "Reply to the buyer by phone or email before marking the question answered.",
  };
}

type ReleaseFacts = Pick<ReleaseRow, "open" | "cancelled" | "withdrawn_at">;
export type ReleaseState = "withdrawn" | "batch_cancelled" | "closed" | "open";

export function releaseState(row: ReleaseFacts): ReleaseState {
  if (row.withdrawn_at) return "withdrawn";
  if (row.cancelled) return "batch_cancelled";
  return row.open ? "open" : "closed";
}

/** Pending tax is supported: the final payable total is set on the invoice. */
/** A calculated status without its tax and total still reads as pending: there is no amount to show. */
export function buyerQuoteWorkflow(quote: Pick<PortalQuote, "taxStatus" | "taxCents" | "totalCents">): WorkflowDecision {
  const calculated = quote.taxStatus === "calculated" && quote.taxCents != null && quote.totalCents != null;
  return {
    state: calculated ? "tax_calculated" : "tax_pending",
    ...(calculated ? {} : { attention: ["tax_pending"], recovery: "Tax and the final payable total will be set on the payment invoice." }),
    actions: [{ command: "portal_submit_quote", label: "Place order" }],
  };
}

type StaffInvoiceSnapshot = {
  invoice: Omit<Parameters<typeof invoiceLedgerOwnsBalance>[0], "has_pending_qbo_push" | "was_pushed_to_qbo" | "local_paid_cents" | "local_credit_cents"> & BuyerInvoice & {
    shipment_id: string | null;
    qbo_sync_status: string;
    qbo_total_cents?: number | null;
    qbo_cash_collected_cents?: number;
  };
  lines: { amount_cents: number }[];
  payments: { void: { reason: string } | null }[];
  hasPendingPush: boolean;
  wasPushedToQbo: boolean;
  localPaidCents: number;
  localCreditCents: number;
};

type StaffInvoiceMoney = Parameters<typeof invoicePaymentBalanceCents>[0] & Parameters<typeof invoiceCurrentState>[0] & { qbo_cash_collected_cents?: number };
export type StaffInvoiceState = InvoiceCurrentState | "credit_memo" | "credit_balance" | "settled" | "no_payment_due" | "partially_paid";

/** Shared document state, preserving the difference between cash, credits and a write-off. */
export function staffInvoiceState(invoice: StaffInvoiceMoney, totalCents: number): StaffInvoiceState {
  const current = invoiceCurrentState(invoice);
  if (current === "written_off" || current === "voided" || current === "deleted") return current;
  if (invoice.kind === "credit_memo") return "credit_memo";
  const ledgerOwned = invoiceLedgerOwnsBalance(invoice);
  const balance = invoiceBalanceCents(invoice, totalCents);
  if (balance != null && balance < 0) return "credit_balance";
  if (ledgerOwned && invoice.local_credit_cents > 0 && balance === 0) return "settled";
  if (current === "paid") return "paid";
  if (invoiceIsSettledWithoutPayment(invoice)) return "settled";
  if (ledgerOwned && totalCents <= 0) return "no_payment_due";
  const partlyPaid = invoice.local_paid_cents > 0
    || ((invoice.qbo_cash_collected_cents ?? 0) > 0 && (invoice.qbo_balance_cents ?? 0) > 0);
  return partlyPaid ? "partially_paid" : "unpaid";
}

function staffInvoiceWorkflow(snapshot: StaffInvoiceSnapshot): WorkflowDecision {
  const { invoice } = snapshot;
  const facts = { ...invoice, has_pending_qbo_push: snapshot.hasPendingPush, was_pushed_to_qbo: snapshot.wasPushedToQbo, local_paid_cents: snapshot.localPaidCents, local_credit_cents: snapshot.localCreditCents };
  const total = invoiceCurrentTotalCents(invoice, snapshot.lines.reduce((sum, line) => sum + line.amount_cents, 0));
  const paymentBalance = invoicePaymentBalanceCents(facts, total);
  const current = invoiceCurrentState(invoice);
  const state = staffInvoiceState(facts, total);
  let paymentBlock: string | undefined;
  if (invoice.kind !== "invoice") paymentBlock = "credit_memo";
  else if (current !== "unpaid") paymentBlock = current;
  else if (snapshot.hasPendingPush) paymentBlock = "accounting_push_pending";
  else if (!invoiceLedgerOwnsBalance(facts)) paymentBlock = "external_balance_owner";
  else if (paymentBalance == null) paymentBlock = "no_outstanding_balance";
  const creditable = invoiceIsCreditable(invoice);
  const actions: NonNullable<WorkflowDecision["actions"]> = [
    { command: "record_invoice_payment", label: "Record payment", ...(paymentBlock ? { blockedBy: paymentBlock } : {}) },
    { command: "return_shipment", label: "Return or credit", blockedBy: creditable ? "return_details_required" : "invoice_not_creditable" },
    { command: "list_invoice_questions", label: "Review buyer questions" },
  ];
  if (creditable && invoice.shipment_id) actions.push({ command: "get_invoice_return_sources", label: "Review return sources" });
  if (invoice.kind === "invoice" && (paymentBalance != null || current === "voided" || current === "deleted")) actions.push({ command: "write_off_invoice", label: "Write off invoice" });
  // The append-only correction remains legal after write-off or a change of balance owner.
  if (snapshot.payments.some(payment => payment.void == null)) actions.push({ command: "void_invoice_payment", label: "Correct a recorded payment" });
  return {
    state,
    ...(invoice.qbo_accountant_drift && (current === "unpaid" || current === "paid") ? { attention: ["accounting_review_required"] } : {}),
    actions,
    ...(paymentBlock === "accounting_push_pending" ? { recovery: "Review the unresolved accounting push and retry its exact request before recording a payment." } : {}),
    ...(paymentBlock === "external_balance_owner" ? { recovery: "Review the invoice in the system that owns its balance before recording payment." } : {}),
  };
}

type PortalAccount = { shipTos: unknown[]; fulfillmentSource: { id: string; name: string } | null };

export function buyerAccountWorkflow(account: PortalAccount): WorkflowDecision {
  let blockedBy = "cart_review_required";
  let recovery: string | undefined;
  const attention: string[] = [];
  if (!account.fulfillmentSource) {
    blockedBy = "fulfillment_source_missing";
    recovery = "Contact the brewery to set up shipping before placing an order.";
    attention.push("fulfillment_source_missing");
  }
  if (account.shipTos.length === 0) {
    if (!recovery) {
      blockedBy = "ship_to_missing";
      recovery = "Contact the brewery to add a delivery address before placing an order.";
    }
    attention.push("ship_to_missing");
  }
  const configured = attention.length === 0;
  return {
    state: configured ? "ready" : "ordering_setup_required",
    ...(!configured ? { attention } : {}),
    actions: [
      { command: "portal_catalog", label: "Browse current offers" },
      { command: "portal_quote_order", label: "Review order", blockedBy },
    ],
    ...(recovery ? { recovery } : {}),
  };
}

type CommerceHistory<T> = { rows: T[]; total?: number };

/** A later empty page is not evidence that a filtered history has no records. */
function emptyHistory(history: CommerceHistory<unknown>): WorkflowDecision {
  if ((history.total ?? 0) > 0) return {
    state: "empty_page",
    recovery: "Request an earlier page with the same filters to review the matching records.",
  };
  return { state: "empty" };
}

const HISTORY_SCOPE = "This describes only the returned records; keep the same filters when reading other pages.";

/** Runs only on successful, authorized query results; lists remain aggregates, never a selected row. */
export function commerceWorkflow(name: string, data: unknown): WorkflowDecision | undefined {
  if (data == null || typeof data !== "object") return undefined;
  switch (name) {
    case "get_invoice": {
      // These are the registered queries' successful result shapes, not caller input.
      const snapshot = data as StaffInvoiceSnapshot;
      return staffInvoiceWorkflow(snapshot);
    }
    case "portal_invoice": {
      const snapshot = data as { invoice: BuyerInvoice };
      return buyerInvoiceWorkflow(snapshot.invoice);
    }
    case "portal_order": {
      const snapshot = data as { order: BuyerOrder };
      return buyerOrderWorkflow(snapshot.order);
    }
    case "get_portal_account": {
      const account = data as PortalAccount;
      return buyerAccountWorkflow(account);
    }
    case "portal_orders": {
      const history = data as CommerceHistory<BuyerOrder>;
      if (!history.rows.length) return emptyHistory(history);
      return { state: history.rows.some(order => buyerOrderAction(order) === "edit") ? "drafts_available" : "placed_orders", recovery: HISTORY_SCOPE };
    }
    case "portal_invoices": {
      const history = data as CommerceHistory<BuyerInvoice>;
      if (!history.rows.length) return emptyHistory(history);
      const review = history.rows.some(invoice => buyerInvoiceState(invoice) === "review");
      const unpaid = history.rows.some(invoice => buyerInvoiceState(invoice) === "unpaid");
      let state = "no_unpaid_invoices";
      if (review) state = "review_required";
      else if (unpaid) state = "unpaid_invoices";
      return {
        state,
        ...(review ? { attention: ["accounting_review_required"] } : {}),
        ...(review || unpaid ? { actions: [{ command: "portal_invoice", label: "Review an invoice" }] } : {}),
        recovery: HISTORY_SCOPE,
      };
    }
    case "list_invoices": {
      const history = data as CommerceHistory<StaffInvoiceMoney & { total_cents: number; qbo_accountant_drift?: boolean }>;
      if (!history.rows.length) return emptyHistory(history);
      let owing = false;
      let unknownBalance = false;
      let review = false;
      for (const invoice of history.rows) {
        const current = invoiceCurrentState(invoice);
        if (current !== "unpaid" && current !== "paid") continue;
        if (invoice.qbo_accountant_drift) review = true;
        if (invoice.kind !== "invoice" || current !== "unpaid") continue;
        const balance = invoiceBalanceCents(invoice, invoice.total_cents);
        if (balance == null) unknownBalance = true;
        else if (balance > 0) owing = true;
      }
      const attention: string[] = [];
      if (review) attention.push("accounting_review_required");
      if (unknownBalance) attention.push("payment_balance_unavailable");
      return {
        state: owing ? "outstanding_invoices" : "no_known_outstanding_balance",
        ...(attention.length ? { attention } : {}),
        actions: [{ command: "get_invoice", label: "Review an invoice" }],
        recovery: HISTORY_SCOPE,
      };
    }
    case "list_invoice_questions": {
      const questions = data as { answered_at: string | null }[];
      if (!questions.some(question => invoiceQuestionWorkflow(question.answered_at).state === "unanswered")) return { state: questions.length ? "answered" : "empty" };
      return invoiceQuestionWorkflow(null);
    }
    case "portal_catalog": {
      const catalog = data as unknown[];
      if (!catalog.length) return { state: "no_offers", recovery: "Contact the brewery to ask when wholesale offers will be available." };
      return {
        state: "offers_available",
        actions: [
          { command: "get_portal_account", label: "Review delivery details" },
          { command: "portal_quote_order", label: "Review order", blockedBy: "cart_review_required" },
        ],
      };
    }
    case "list_release_batches": {
      const batches = data as unknown[];
      return {
        state: batches.length ? "planned_release_sources" : "no_planned_release_sources",
        ...(batches.length ? { actions: [{ command: "release_sku", label: "Release for ordering", blockedBy: "release_details_required" }] } : {}),
      };
    }
    case "list_releases": {
      const releases = data as ReleaseRow[];
      if (!releases.length) return { state: "empty" };
      const cancelled = releases.some(row => releaseState(row) === "batch_cancelled");
      return {
        state: releases.some(row => releaseState(row) === "open") ? "open_releases" : "closed_releases",
        ...(cancelled ? { attention: ["source_batch_cancelled"] } : {}),
      };
    }
    default:
      return undefined;
  }
}
