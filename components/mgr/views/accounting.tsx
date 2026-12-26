"use client";
import { useId, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { QuickBooksMark } from "@/components/mgr/brand-icons";
import { Button } from "@/components/ui/button";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { SubmitButton } from "@/components/mgr/submit-button";
import { plural } from "@/lib/mgr/plural";
import type { AccountingViewModel, QboSyncStatus } from "@/lib/mgr/accounting-view";
import type { QboStaffInvoiceLink } from "@/lib/mgr/qbo-ui";
import type { DisconnectStatus } from "@/lib/mgr/integration-disconnect";
import { integrationUnavailableReason } from "@/lib/mgr/integration-availability";
import { qboSyncDecision } from "@/lib/mgr/connections-workflow";

export function QboStaffInvoiceLinkView({ link }: { link: QboStaffInvoiceLink | null | undefined }) {
  if (link === null) return null;
  // A secondary destination: it must not compete with the document's own actions.
  return link?.href ? E.btn("Open in QuickBooks", "g", link.href)
    : E.gated("Open in QuickBooks", link?.reason ?? "A verified provider link is unavailable. Open QuickBooks separately to find this document.");
}

/** The manual payment sync, shared by Invoices and Accounting: one row of last
 *  success and its action, then only the exceptions (an unfinished or
 *  superseded attempt, a failure, a saved retry). A completed latest attempt
 *  is the last success, so it is not repeated. */
export function QboSyncView({ busy = false, disabled = false, error, onSync, status }: { busy?: boolean; disabled?: boolean; error?: string | null; onSync?: () => void; status?: QboSyncStatus }) {
  // Failure history stores only time and operator; the view writes its own copy, and retry guidance follows the saved identity.
  const latest = status?.latest && (!status.latest.completed || status.latest.superseded) ? status.latest : null;
  const decision = qboSyncDecision(status, !disabled);
  return <div className="flex flex-col gap-2">
    <div className="flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        {E.fld("Last successful sync", <span className="whitespace-normal [overflow-wrap:anywhere]">{status?.lastSuccess ? `${status.lastSuccess.at} · ${status.lastSuccess.operator}` : "No successful sync recorded"}</span>)}
        <p className="text-sm text-muted-foreground">Payment status may be stale until you complete a manual sync.</p>
      </div>
      <div className="flex flex-col md:shrink-0">
        {E.submit(decision.label, { type: "button", submitting: busy, busy: "Syncing…", reason: disabled ? decision.recovery : null, onClick: onSync })}
      </div>
    </div>
    {latest && E.fld("Latest sync activity", `${latest.at} · ${latest.operator} · ${latest.superseded ? "superseded · no payment changes applied" : "not completed"}`)}
    {decision.state === "superseded" && E.info(decision.note, "alert")}
    {status?.latestFailure && E.note(`Latest failed attempt: ${status.latestFailure.at} · ${status.latestFailure.operator}. Sync not completed for that attempt.`, "alert")}
    {decision.state === "retry_pending" && E.info(decision.note)}
    <CommandFormMessage error={error} />
  </div>;
}

export function QboConnectionView({ configured = true, reconnect = false, busy = false, error, onConnect }: { configured?: boolean; reconnect?: boolean; busy?: boolean; error?: string | null; onConnect?: () => void }) {
  return <div className="flex flex-col gap-2">
    {E.pin(<SubmitButton label={reconnect ? "Reconnect QuickBooks" : "Connect QuickBooks"} type="button" data-variant="irreversible" className="bg-irreversible text-irreversible-foreground hover:bg-irreversible/90" submitting={busy} busy="Opening QuickBooks…" reason={configured ? null : integrationUnavailableReason.quickbooks} onClick={onConnect} />)}
    <CommandFormMessage error={error} />
  </div>;
}

/** The caller owns both payment defaults; each switch saves the pair on tap. */
export function QboDefaultsView({ allowAch, allowCard, busy = false, disabled = false, error, onChange }: { allowAch: boolean; allowCard: boolean; busy?: boolean; disabled?: boolean; error?: string | null; onChange?: (ach: boolean, card: boolean) => void }) {
  const reasonId = useId();
  const accessibility = { "aria-describedby": disabled ? reasonId : undefined };
  return <div className="flex flex-col gap-3">
    {E.info("Each new invoice is pushed with these payment options. Turning both off means new invoices cannot be paid online; invoices pushed earlier keep theirs.")}
    {E.row("Bank transfer (ACH)", `${allowAch ? "on" : "off"} · lowest fee`, E.sw(allowAch, "Bank transfer payments", ach => onChange?.(ach, allowCard), busy || disabled, accessibility), allowAch ? "ok" : "")}
    {E.row("Card", `${allowCard ? "on" : "off"} · percentage fee applies`, E.sw(allowCard, "Card payments", card => onChange?.(allowAch, card), busy || disabled, accessibility), allowCard ? "ok" : "")}
    {disabled && <p id={reasonId} className="text-sm text-muted-foreground">Connect or reconnect QuickBooks before saving payment options.</p>}
    <CommandFormMessage error={error} />
  </div>;
}

/** One date, saved on pick. No date sends everything, so the sentence says which rule applies. */
export function QboStartDateView({ startOn, busy, error, onChange }: { startOn: string | null; busy: boolean; error: string | null; onChange: (startOn: string) => void }) {
  return <div className="flex flex-col gap-2">
    {E.edit("QuickBooks start date", startOn ?? "", "date", undefined, { onChange, disabled: busy })}
    {E.polite(startOn ? "Invoices issued before this day, and credits for them, are never sent from MGR." : "With no date, any invoice can be sent to QuickBooks.")}
    <CommandFormMessage error={error} />
  </div>;
}

/** The portal's Pay button opens each invoice's QuickBooks payment link, so online
 *  payment needs the connection; new invoices get a link only for the push defaults
 *  that are on. Invoices pushed earlier keep the options they were pushed with. */
function OnlinePaymentsRow({ model }: { model: AccountingViewModel }) {
  if (!model.connected) return E.row("Online payments", "Needs a QuickBooks connection", "Not available", "", QuickBooksMark);
  if (model.defaults && !model.defaults.allowAch && !model.defaults.allowCard) return E.row("Online payments", "Bank transfer and card are off for new invoices", "Off", "", QuickBooksMark);
  return E.row("Online payments", "Through each invoice’s QuickBooks payment link", "", "ok", QuickBooksMark);
}

/** count_customers_missing_portal_email as a sentence; undefined when the caller did not read it. */
function missingEmailsDetail(count?: number) {
  if (count === undefined) return "Count unavailable · review portal login emails";
  if (count === 0) return "All customers have a portal login email";
  return `${plural(count, "customer has", "customers have")} no portal login email`;
}

/** The page supplies the confirmation dialog for Disconnect (#1509). */
export function AccountingView({ model, connection, disconnect, startDate, defaults, messages, sync, onDefaultsChange }: { model: AccountingViewModel; connection?: ReactNode; disconnect?: ReactNode; startDate?: ReactNode; defaults?: ReactNode; messages?: ReactNode; sync?: ReactNode; onDefaultsChange?: (ach: boolean, card: boolean) => void }) {
  return <>
    {E.back("Settings", "Accounting", undefined, model.backHref)}
    {E.ttl("QuickBooks")}{messages}
    {E.row(model.company, model.status, model.canDisconnect ? disconnect ?? E.act("Disconnect", "destructive") : "", model.connected ? "ok" : "w", QuickBooksMark)}
    {model.error && E.note(`Last connection error: ${model.error}`, "alert")}
    {!model.connected && (connection !== undefined ? connection : <QboConnectionView reconnect={model.reconnect} />)}
    <OnlinePaymentsRow model={model} />
    {model.connected && <>{model.companyId && E.fld("Company ID", model.companyId)}{E.nav("Mappings", "Customers, Beer Sales, vendors, receipt Bills and keg items", "", undefined, model.mappingsHref)}{startDate}</>}
    {(model.connected || model.reconnect) && (sync !== undefined ? sync : <QboSyncView status={model.syncStatus} disabled={!model.connected} />)}
    {E.ttl("Push defaults")}
    {defaults !== undefined ? defaults : model.defaults ? <QboDefaultsView {...model.defaults} disabled={!model.connected} onChange={onDefaultsChange} /> : E.gated("Bank transfer (ACH) and card", "Connect QuickBooks to read and save the company's payment options.")}
    {E.ttl("Portal logins")}
    {E.row("Customers missing a portal login email", missingEmailsDetail(model.missingEmails), model.missingEmails !== 0 && E.act("Review", "primary", model.customersHref), model.missingEmails ? "w" : "")}
    {model.remoteRevocationUnresolved && E.note("Local access is disconnected. QuickBooks could not confirm remote revocation; reconnect to continue.", "alert")}
    {E.info("QuickBooks remains the accounting record. Connecting does not push existing invoices, and MGR never displays credentials.")}
  </>;
}

/** The disconnect dialog's body; `status` (lib/mgr/integration-disconnect.ts) decides whether the action is offered. */
export function DisconnectQuickBooksView({ status = "available", busy = false, error, onDisconnect }: { status?: DisconnectStatus; busy?: boolean; error?: string | null; onDisconnect?: () => void }) {
  return <>
    {E.note("Stops: invoice push, payment links and paid-date sync.")}
    {E.info("Stays: MGR invoices, QuickBooks ids and customer and shared-item mappings. Reconnecting the same company restores its mappings; a different company clears them.")}
    {status === "available" && <>
      {E.info("MGR deletes its stored QuickBooks credential first, then asks QuickBooks to revoke it. If QuickBooks does not confirm, Accounting says so.")}
      <Button type="button" variant="destructive" disabled={busy} onClick={onDisconnect}>{busy ? "Disconnecting…" : "Disconnect QuickBooks"}</Button>
    </>}
    {status === "unresolved" && E.note("MGR deleted its stored QuickBooks credential, but QuickBooks did not confirm revocation. Remove MGR's access in your QuickBooks company, or reconnect.", "alert")}
    {status === "disconnected" && E.info("QuickBooks is already disconnected.")}
    <CommandFormMessage error={error} />
  </>;
}
