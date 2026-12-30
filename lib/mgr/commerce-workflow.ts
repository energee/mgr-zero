import type { WorkflowDecision } from "@/lib/mgr/workflow";
import { invoiceBalanceCents, invoiceCurrentState, invoiceCurrentTotalCents, invoiceDocumentState, invoiceIsCreditable, invoiceSettlement, type InvoiceCurrentState } from "./invoice-state";
import type { InvoiceSnapshot } from "./invoice-view";
import type { InvoiceListRecord } from "./invoices-view";
import type { ReleaseRow } from "./release-view";
import type { PortalQuote } from "./review-order-view";

type BuyerInvoice = Parameters<typeof invoiceCurrentState>[0] & {
  kind: "invoice" | "credit_memo";
  qbo_accountant_drift?: boolean;
  settled_without_payment?: boolean;
  no_payment_due?: boolean;
};

export type BuyerInvoiceState = InvoiceCurrentState | "credit_memo" | "review" | "settled" | "credit_balance" | "no_payment_due";

export function buyerInvoiceState(invoice: BuyerInvoice): BuyerInvoiceState {
  const state = invoiceDocumentState(invoice);
  if (state === "paid" && invoice.settled_without_payment) return "settled";
  if (state !== "unpaid") return state;
  if (invoice.qbo_balance_cents != null && invoice.qbo_balance_cents < 0) return "credit_balance";
  if (invoice.qbo_accountant_drift) return "review";
  return invoice.no_payment_due ? "no_payment_due" : "unpaid";
}

/** Financial eligibility only; the payment broker still checks provider availability. */
function buyerInvoiceWorkflow(invoice: BuyerInvoice): WorkflowDecision {
  const { state, payable } = buyerInvoicePayment(invoice);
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

export function buyerInvoicePayment(invoice: BuyerInvoice) {
  const state = buyerInvoiceState(invoice);
  return { state, payable: state === "unpaid" && typeof invoice.qbo_balance_cents === "number" && invoice.qbo_balance_cents > 0 };
}

type BuyerOrder = { status: string };

/** The one verb on an order's Order history row. */
export function buyerOrderAction(order: BuyerOrder): "edit" | "reorder" | undefined {
  if (order.status === "draft") return "edit";
  if (order.status === "shipped") return "reorder";
  return undefined;
}

/** The order's own page also offers Reorder before it ships (#2532); its history row does not. */
export function canReorder(order: BuyerOrder): boolean {
  return ["submitted", "confirmed", "picked", "shipped"].includes(order.status);
}

/** Editing and reordering are different flows: neither submits an existing order again. */
function buyerOrderWorkflow(order: BuyerOrder): WorkflowDecision {
  if (order.status === "draft") return {
    state: "draft",
    actions: [
      { command: "portal_catalog", label: "Review current offers" },
      { command: "get_portal_account", label: "Review delivery details" },
      { command: "portal_quote_order", label: "Review order", blockedBy: "current_offers_and_delivery_required" },
    ],
    recovery: "Continue editing the draft, then review current offers and delivery details before placing it.",
  };
  if (canReorder(order)) return {
    state: order.status,
    actions: [{ command: "portal_catalog", label: "Reorder from current offers" }],
    recovery: `A reorder adds the order's beer to the cart at current offers and prices, keeping the larger quantity of a package in both; this order stays unchanged.${order.status === "shipped" ? "" : " Contact the brewery if this placed order needs a change."}`,
  };
  return { state: order.status === "cancelled" ? "cancelled" : "unknown" };
}

export const INVOICE_REPLY_REQUIRED = "Reply to the buyer by phone or email before marking the question answered.";

type ReleaseFacts = Pick<ReleaseRow, "open" | "cancelled" | "withdrawn_at">;
export type ReleaseState = "withdrawn" | "batch_cancelled" | "closed" | "open";

export function releaseState(row: ReleaseFacts): ReleaseState {
  if (row.withdrawn_at) return "withdrawn";
  if (row.cancelled) return "batch_cancelled";
  return row.open ? "open" : "closed";
}

/** Pending tax is supported: the final payable total is set on the invoice.
 *  A calculated status without its tax and total still reads as pending: there is no amount to show. */
export function buyerQuoteWorkflow(quote: Pick<PortalQuote, "taxStatus" | "taxCents" | "totalCents">): WorkflowDecision {
  const calculated = quote.taxStatus === "calculated" && quote.taxCents != null && quote.totalCents != null;
  return {
    state: calculated ? "tax_calculated" : "tax_pending",
    ...(calculated ? {} : { attention: ["tax_pending"], recovery: "Tax and the final payable total will be set on the payment invoice." }),
    actions: [{ command: "portal_submit_quote", label: "Place order" }],
  };
}

type InvoiceMoney = Pick<InvoiceSnapshot, "invoice" | "lines" | "hasPendingPush" | "wasPushedToQbo" | "localPaidCents" | "localCreditCents">;

/** get_invoice nests the invoice and reports ledger facts separately from its lines. */
export function invoiceDetailSettlement({ invoice, lines, hasPendingPush, wasPushedToQbo, localPaidCents, localCreditCents }: InvoiceMoney) {
  const localCents = lines.reduce((sum, line) => sum + line.amount_cents, 0);
  const totalCents = invoiceCurrentTotalCents(invoice, localCents);
  const settlement = invoiceSettlement({
    ...invoice, has_pending_qbo_push: hasPendingPush, was_pushed_to_qbo: wasPushedToQbo,
    local_paid_cents: localPaidCents, local_credit_cents: localCreditCents,
  }, totalCents);
  return { ...settlement, localCents, totalCents };
}

type StaffInvoiceSnapshot = InvoiceMoney & { invoice: { shipment_id: string | null }; payments: InvoiceSnapshot["payments"] };

function staffInvoiceWorkflow(snapshot: StaffInvoiceSnapshot): WorkflowDecision {
  const { invoice } = snapshot;
  const { state, current, ledgerOwned, hasLocalBalanceDue, paymentBalanceCents } = invoiceDetailSettlement(snapshot);
  let paymentBlock: string | undefined;
  if (invoice.kind !== "invoice") paymentBlock = "credit_memo";
  else if (current !== "unpaid") paymentBlock = current;
  else if (snapshot.hasPendingPush) paymentBlock = "accounting_push_pending";
  else if (!ledgerOwned) paymentBlock = "external_balance_owner";
  else if (paymentBalanceCents == null) paymentBlock = hasLocalBalanceDue ? "credit_memo_push" : "no_outstanding_balance";
  const creditable = invoiceIsCreditable(invoice);
  const actions: NonNullable<WorkflowDecision["actions"]> = [
    { command: "record_invoice_payment", label: "Record payment", ...(paymentBlock ? { blockedBy: paymentBlock } : {}) },
    { command: "return_shipment", label: "Return or credit", blockedBy: creditable ? "return_details_required" : "invoice_not_creditable" },
    { command: "list_invoice_questions", label: "Review buyer questions" },
  ];
  if (creditable && invoice.shipment_id) actions.push({ command: "get_invoice_return_sources", label: "Review return sources" });
  if (invoice.kind === "invoice" && (hasLocalBalanceDue || current === "voided" || current === "deleted")) actions.push({ command: "write_off_invoice", label: "Write off invoice" });
  // The append-only correction remains legal after write-off or a change of balance owner.
  if (snapshot.payments.some(payment => payment.void == null)) actions.push({ command: "void_invoice_payment", label: "Correct a recorded payment" });
  return {
    state,
    ...(invoice.qbo_accountant_drift && (current === "unpaid" || current === "paid") ? { attention: ["accounting_review_required"] } : {}),
    actions,
    ...(paymentBlock === "accounting_push_pending" ? { recovery: "Review the unresolved accounting push and retry its exact request before recording a payment." } : {}),
    ...(paymentBlock === "credit_memo_push" ? { recovery: "A credit memo is in QuickBooks or on its way. Push the invoice and record its payment in QuickBooks." } : {}),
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
    case "get_invoice": return staffInvoiceWorkflow(data as StaffInvoiceSnapshot);
    case "portal_invoice": return buyerInvoiceWorkflow((data as { invoice: BuyerInvoice }).invoice);
    case "portal_order": return buyerOrderWorkflow((data as { order: BuyerOrder }).order);
    case "get_portal_account": return buyerAccountWorkflow(data as PortalAccount);
    case "portal_orders": {
      const history = data as CommerceHistory<BuyerOrder>;
      if (!history.rows.length) return emptyHistory(history);
      return { state: history.rows.some(order => buyerOrderAction(order) === "edit") ? "drafts_available" : "placed_orders", recovery: HISTORY_SCOPE };
    }
    case "portal_invoices": {
      const history = data as CommerceHistory<BuyerInvoice>;
      if (!history.rows.length) return emptyHistory(history);
      let state = "no_unpaid_invoices";
      for (const invoice of history.rows) {
        const status = buyerInvoiceState(invoice);
        if (status === "review") {
          state = "review_required";
          break;
        }
        if (status === "unpaid") state = "unpaid_invoices";
      }
      return {
        state,
        ...(state === "review_required" ? { attention: ["accounting_review_required"] } : {}),
        ...(state !== "no_unpaid_invoices" ? { actions: [{ command: "portal_invoice", label: "Review an invoice" }] } : {}),
        recovery: HISTORY_SCOPE,
      };
    }
    case "list_invoices": {
      const history = data as CommerceHistory<InvoiceListRecord>;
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
      if (!questions.some(question => !question.answered_at)) return { state: questions.length ? "answered" : "empty" };
      return {
        state: "unanswered", attention: ["buyer_question_unanswered"],
        actions: [{ command: "resolve_invoice_question", label: "Mark answered after replying", blockedBy: "reply_required" }],
        recovery: INVOICE_REPLY_REQUIRED,
      };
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
