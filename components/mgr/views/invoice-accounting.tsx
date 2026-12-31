"use client";

import Link from "next/link";
import { useState, type FormEventHandler } from "react";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { ConfirmDeleteControl } from "@/components/mgr/views/confirm-delete";
import { money } from "@/lib/mgr/money";
import { qboPushConfirmation, type QboInvoiceAction, type QboInvoiceTax, type QboRemoteCreateAction } from "@/lib/mgr/qbo-ui";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";
import { submitReason } from "@/lib/mgr/submit-reason";

type TaxField = { preview: QboInvoiceTax | null; loading: boolean; code: string; onChange: (code: string) => void };

export function PushInvoiceView({ action, invoiceLabel, busy = false, error, onConfirm, tax }: {
  action: QboRemoteCreateAction; invoiceLabel: string; busy?: boolean; error?: string | null; onConfirm?: () => void; tax?: TaxField;
}) {
  const confirmation = qboPushConfirmation(action, invoiceLabel);
  const needsTax = tax && (!tax.preview || (tax.preview.rates && !tax.code));
  return <div className="flex flex-col gap-3">
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">{confirmation.detail}</p>
      {tax?.loading && <p className="text-sm" role="status">Checking sales tax in QuickBooks…</p>}
      {tax?.preview && <p className="text-sm">{tax.preview.message}</p>}
      {tax?.preview?.rates && E.pick("Sales tax", tax.code, tax.preview.rates.options, {
        id: "qbo-sales-tax", placeholder: "Choose a rate or calculation", required: true, disabled: busy, onChange: tax.onChange,
      })}
    </div>
    <CommandFormMessage error={error} />
    <CommandFormFooter><Button type="button" disabled={busy || needsTax} onClick={onConfirm}>{busy ? "Sending…" : confirmation.confirmLabel}</Button></CommandFormFooter>
  </div>;
}

/** `owedCents` is what is still owed in MGR; null when it knows of no balance, as after QuickBooks voided the invoice. */
export function WriteOffInvoiceView({ invoiceLabel, owedCents, reason: controlledReason, onReasonChange, busy = false, error, onSubmit }: {
  invoiceLabel: string; owedCents: number | null; reason?: string; onReasonChange?: (reason: string) => void; busy?: boolean; error?: string | null; onSubmit?: FormEventHandler<HTMLFormElement>;
}) {
  const [draft, setDraft] = useState("");
  const reason = controlledReason ?? draft;
  return <form className="flex flex-col gap-3" onSubmit={event => { event.preventDefault(); if (!busy && reason.trim()) onSubmit?.(event); }}>
    <p className="text-sm text-muted-foreground">{`Writes off ${owedCents === null ? "" : `the ${money(owedCents)} still owed on `}${invoiceLabel} in MGR only. This cannot be undone. It does not change QuickBooks, record cash or create a credit.`}</p>
    {E.edit("Reason", reason, "text", undefined, { id: "qbo-write-off-reason", onChange: onReasonChange ?? setDraft, required: true, maxLength: 500, disabled: busy })}
    <CommandFormMessage error={error} />
    <CommandFormFooter>{E.submit("Confirm write-off", { variant: "destructive", submitting: busy, busy: "Writing off…", reason: submitReason(reason.trim() ? [] : ["a reason"]) })}</CommandFormFooter>
  </form>;
}

/** Invoice accounting actions and responsive confirmations. */
export function InvoiceAccountingActionsView({ invoiceLabel, kind = "invoice", actions, mappingHref = "#", push, startOver, writeOff }: {
  invoiceLabel: string; kind?: "invoice" | "credit_memo"; actions: QboInvoiceAction[]; mappingHref?: string;
  push?: { pending: QboRemoteCreateAction | null; onPending: (action: QboRemoteCreateAction | null) => void; busy: boolean; error: string | null; onConfirm: (action: QboRemoteCreateAction) => void; tax?: TaxField };
  startOver?: { busy: boolean; error: string | null; onConfirm: () => Promise<boolean> };
  writeOff?: { owedCents: number | null; open: boolean; onOpenChange: (open: boolean) => void; reason: string; onReasonChange: (reason: string) => void; busy: boolean; error: string | null; onSubmit: FormEventHandler<HTMLFormElement> };
}) {
  const [pending, setPending] = useState<QboRemoteCreateAction | null>(null);
  const [open, setOpen] = useState(false);
  const pendingPush = push ? push.pending : pending;
  const onPending = push?.onPending ?? setPending;
  const document = kind === "credit_memo" ? "credit memo" : "invoice";
  return <div className="flex flex-wrap justify-end gap-2">
    {actions.includes("fix_mapping") && <Button asChild><Link href={mappingHref} prefetch={rowLinkPrefetch(mappingHref)}>Fix mapping</Link></Button>}
    {actions.includes("push") && <Button type="button" onClick={() => onPending("push")}>Push to QuickBooks</Button>}
    {actions.includes("retry") && <Button type="button" onClick={() => onPending("retry")}>Retry exact push</Button>}
    {actions.includes("start_over") && <ConfirmDeleteControl title="Start over" busyLabel="Starting over…" name={`Close the waiting push of ${invoiceLabel}? Nothing from it was sent to QuickBooks.`}
      warning={`Then check the customer, items and payment options, and select Push corrected ${document} to choose sales tax again. ${kind === "credit_memo" ? "Check its sale first: a credit memo cannot be sent again while its sale is written off, voided or deleted, or has a payment recorded in MGR. " : ""}This cannot be undone.`}
      busy={startOver?.busy} error={startOver?.error} onDelete={startOver?.onConfirm} />}
    {actions.includes("corrected_push") && <Button type="button" onClick={() => onPending("corrected_push")}>{`Push corrected ${document}`}</Button>}
    {actions.includes("repush") && <Button type="button" onClick={() => onPending("repush")}>{`Re-push deleted ${document}`}</Button>}
    {pendingPush && <CommandForm open onOpenChange={next => { if (!next) onPending(null); }} title={qboPushConfirmation(pendingPush, invoiceLabel).title}>
      <PushInvoiceView action={pendingPush} invoiceLabel={invoiceLabel} busy={push?.busy} error={push?.error} tax={push?.tax} onConfirm={() => push?.onConfirm(pendingPush)} />
    </CommandForm>}
    {actions.includes("write_off") && <CommandForm open={writeOff?.open ?? open} onOpenChange={writeOff?.onOpenChange ?? setOpen} title="Write off invoice" trigger={<Button variant="destructive">Write off</Button>}>
      <WriteOffInvoiceView invoiceLabel={invoiceLabel} owedCents={writeOff?.owedCents ?? null} reason={writeOff?.reason} onReasonChange={writeOff?.onReasonChange} busy={writeOff?.busy} error={writeOff?.error} onSubmit={writeOff?.onSubmit} />
    </CommandForm>}
  </div>;
}
