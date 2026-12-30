import type { StaffRole } from "@/lib/commands/registry";
import { money } from "./money";
import { hasAnyRole } from "./roles";

export type QboInvoiceAction = "push" | "retry" | "fix_mapping" | "corrected_push" | "repush" | "start_over" | "write_off";
export type QboRemoteCreateAction = Extract<QboInvoiceAction, "push" | "retry" | "corrected_push" | "repush">;

/** The durable push outcome, shared by create, recovery and replay. */
export type QboPushResult = {
  pushId?: string;
  status: "pushed" | "push_failed";
  remoteId: string | null;
  taxWarning?: string;
};

export type QboInvoiceTax = {
  message: string;
  rates?: { realmId: string; customerRef: string; options: { value: string; label: string }[] };
};

export function qboPushConfirmation(action: QboRemoteCreateAction, invoiceLabel: string) {
  if (action === "retry") return {
    title: `Retry ${invoiceLabel} in QuickBooks?`,
    detail: `MGR will resend the exact saved request for ${invoiceLabel}. It will not rebuild the document.`,
    confirmLabel: "Confirm exact retry",
  };
  if (action === "corrected_push") return {
    title: `Push corrected ${invoiceLabel} to QuickBooks?`,
    detail: `MGR will create a corrected QuickBooks attempt for ${invoiceLabel}. Fix what caused the last push to fail, and check the mapping and sales tax, before sending.`,
    confirmLabel: "Confirm corrected push",
  };
  if (action === "repush") return {
    title: `Re-push deleted ${invoiceLabel} to QuickBooks?`,
    detail: `MGR will create ${invoiceLabel} again because sync confirmed the prior QuickBooks document was deleted.`,
    confirmLabel: "Confirm re-push",
  };
  return {
    title: `Push ${invoiceLabel} to QuickBooks?`,
    detail: `MGR will create ${invoiceLabel} in the connected QuickBooks company using its frozen document details.`,
    confirmLabel: "Confirm push",
  };
}

export function qboMappingVersion(currentId?: string | null) {
  return `saved:${currentId ?? ""}`;
}

/** paidStatusShown means detail already conveys full paid status; callers need not repeat it.
 * localPaidCents is the unvoided sum of payments recorded in MGR; above zero,
 * start_qbo_push refuses the invoice, so no push action is offered (#1045).
 * creditedSalePaid means the sale a credit memo credits has such a payment, and
 * creditedSaleClosed that it was written off, voided or deleted; start_qbo_push
 * then refuses a new push of the memo. */
export function qboInvoicePresentation(input: {
  kind: "invoice" | "credit_memo";
  roles: readonly StaffRole[];
  connected: boolean;
  syncStatus: "pending" | "pushed" | "push_failed" | "not_synced";
  localPaidCents: number;
  creditedSalePaid?: boolean;
  creditedSaleClosed?: boolean;
  hasPendingPush?: boolean;
  /** MGR knows the pending push sent QuickBooks nothing. */
  pushNeverSent?: boolean;
  syncError?: string | null;
  remoteState?: "live" | "voided" | "deleted";
  balanceCents?: number | null;
  cashCollectedCents?: number | null;
  totalCents?: number | null;
  accountantDrift?: boolean;
  writtenOff?: boolean;
  missingMappings?: boolean;
  /** At least one missing mapping can be repaired by this viewer. */
  canFixMappings?: boolean;
}): { detail: string; actions: QboInvoiceAction[]; paidStatusShown?: true; showMappings?: true } {
  const canWriteOff = input.kind === "invoice" && hasAnyRole(input.roles, ["admin"]);
  if (input.writtenOff) return { detail: "written off in MGR", actions: [] };
  // A historical order (record_historical_order) is never sent to QuickBooks.
  if (input.syncStatus === "not_synced") return { detail: "not in QuickBooks (before the books opened)", actions: [] };
  // Only unvoided payments count, so voiding them all brings the push back.
  if (input.localPaidCents > 0) return { detail: "Payments recorded in MGR · not sent to QuickBooks", actions: [] };
  const canPush = hasAnyRole(input.roles, ["admin", "sales"]);
  // Every invoice reader sees this. MGR knows that nothing was sent, not why: QuickBooks may not have
  // answered, or its copy may not match. Only an Admin may call start_over_invoice_push.
  if (input.pushNeverSent) {
    const nothing = "nothing was sent to QuickBooks";
    if (!canPush) return { detail: `${nothing} · Admin or Sales can retry`, actions: [] };
    if (!input.connected) return { detail: `${nothing} · reconnect QuickBooks to continue`, actions: [] };
    const advice = `${nothing} · retry first · if that reports a conflict,`;
    return hasAnyRole(input.roles, ["admin"])
      ? { detail: `${advice} start over`, actions: ["retry", "start_over"] }
      : { detail: `${advice} an Admin can start over`, actions: ["retry"] };
  }
  if (!canPush) {
    return { detail: input.syncStatus === "pushed" ? "QuickBooks status available to Sales" : "not pushed", actions: [] };
  }
  // Settle an attempt with an unknown result first: any other action would build a second request.
  if (input.hasPendingPush) return input.connected
    ? { detail: "push result unknown · retry uses the same request", actions: ["retry"] }
    : { detail: "push result unknown · reconnect QuickBooks to retry the exact saved request", actions: [] };
  if ((input.creditedSalePaid || input.creditedSaleClosed) && (input.syncStatus !== "pushed" || input.remoteState === "deleted")) {
    const reason = input.creditedSalePaid ? "Payments recorded in MGR for the credited sale" : "The credited sale was written off, voided or deleted";
    return { detail: `${reason} · not sent to QuickBooks`, actions: [] };
  }
  if (input.remoteState === "deleted") {
    const actions: QboInvoiceAction[] = [];
    if (input.connected) {
      if (!input.missingMappings) actions.push("repush");
      else if (input.canFixMappings !== false) actions.push("fix_mapping");
    }
    if (canWriteOff) actions.push("write_off");
    return { detail: "deleted in QuickBooks", actions,
      ...(input.connected && input.missingMappings ? { showMappings: true as const } : {}),
    };
  }
  if (input.remoteState === "voided") return { detail: "voided in QuickBooks · not paid", actions: canWriteOff ? ["write_off"] : [] };
  if (input.accountantDrift) return { detail: "edited in QuickBooks · review there", actions: [] };
  if (input.syncStatus === "pushed") {
    if (input.kind === "credit_memo" || input.balanceCents == null) return { detail: "pushed to QuickBooks", actions: [] };
    const cash = input.cashCollectedCents ?? 0;
    if (input.balanceCents < 0) {
      const credit = `credit balance in QuickBooks · ${money(-input.balanceCents)}`;
      return { detail: cash > 0 ? `${credit} · ${money(cash)} cash received` : credit, actions: [] };
    }
    if (input.balanceCents === 0) {
      if (cash > 0 && typeof input.totalCents === "number" && cash >= input.totalCents) {
        return { detail: "paid in QuickBooks", actions: [], paidStatusShown: true };
      }
      return { detail: cash > 0
        ? `settled in QuickBooks · ${money(cash)} cash received`
        : "settled in QuickBooks · no cash payment recorded", actions: [] };
    }
    if (typeof input.totalCents === "number" && input.balanceCents < input.totalCents) {
      return { detail: cash > 0
        ? `partially paid in QuickBooks · ${money(cash)} cash received · ${money(input.balanceCents)} due`
        : `${money(input.balanceCents)} due in QuickBooks · no cash payment recorded`, actions: [] };
    }
    return { detail: "balance due in QuickBooks", actions: [] };
  }
  if (!input.connected) {
    if (input.syncStatus === "push_failed") return { detail: `push failed${input.syncError ? ` · ${input.syncError}` : ""} · reconnect QuickBooks to continue`, actions: [] };
    return { detail: "QuickBooks connection required", actions: [] };
  }
  if (input.syncStatus === "push_failed") {
    const actions: QboInvoiceAction[] = [];
    if (!input.missingMappings) actions.push("fix_mapping", "corrected_push");
    else if (input.canFixMappings !== false) actions.push("fix_mapping");
    return {
      detail: `push failed${input.syncError ? ` · ${input.syncError}` : ""}`, actions,
      ...(input.missingMappings ? { showMappings: true as const } : {}),
    };
  }
  if (input.syncStatus === "pending") return input.missingMappings
    ? { detail: "mapping required before push", actions: input.canFixMappings === false ? [] : ["fix_mapping"], showMappings: true }
    : { detail: "ready to push", actions: ["push"] };
  return { detail: "pushed to QuickBooks", actions: [] };
}

export type QboStaffInvoiceLink = { href: string | null; reason: string | null };
export type QboInvoiceIdentity = { kind: "invoice" | "credit_memo"; qbo_sync_status: "pending" | "pushed" | "push_failed" | "not_synced"; qbo_remote_state: "live" | "voided" | "deleted"; qbo_invoice_id: string | null };
export type QboStaffConnection = { connected: boolean; connectionId?: string; realmId?: string };
export type QboPushedIdentity = { connection_id: string; realm_id: string; qbo_entity_id: string | null };

/** Intuit's Projects Java sample supplies the invoice/company URL contract; see the pinned verification note. */
export function qboStaffInvoiceLink(invoice: QboInvoiceIdentity, roles: readonly (StaffRole | "customer")[], connection: QboStaffConnection, push?: QboPushedIdentity): QboStaffInvoiceLink | null {
  if (!hasAnyRole(roles, ["admin", "sales"])) return null;
  if (invoice.kind === "credit_memo") return invoice.qbo_sync_status === "pushed"
    ? { href: null, reason: "MGR cannot link to credit memos. Search for this one in QuickBooks." } : null;
  if (!connection.connected) return { href: null, reason: "Connect QuickBooks before opening this invoice in its company." };
  if (invoice.qbo_remote_state === "deleted") return { href: null, reason: "This invoice was deleted in QuickBooks." };
  if (invoice.qbo_sync_status !== "pushed") return { href: null, reason: "This invoice has not been successfully pushed to QuickBooks." };
  if (!invoice.qbo_invoice_id || !connection.connectionId || !connection.realmId || !push
    || push.connection_id !== connection.connectionId || push.realm_id !== connection.realmId || push.qbo_entity_id !== invoice.qbo_invoice_id) {
    return { href: null, reason: "The remote invoice identity is unavailable for the connected QuickBooks company." };
  }
  const url = new URL("https://app.qbo.intuit.com/app/invoice");
  url.searchParams.set("txnId", invoice.qbo_invoice_id);
  url.searchParams.set("companyId", connection.realmId);
  return { href: url.toString(), reason: null };
}
