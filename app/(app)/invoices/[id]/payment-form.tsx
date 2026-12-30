// app/(app)/invoices/[id]/payment-form.tsx — the invoice page's payment
// verbs (#1045): Record payment (record_invoice_payment) draws the shared
// RecordPaymentView, with the received day defaulting to and capped at the
// brewery's today; Void payment (void_invoice_payment) draws VoidPaymentView,
// a reason dialog like Write off. Each submit says why it is withheld
// (#1485). The RPCs re-check every rule.
"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import { E } from "@/components/mgr/e";
import { RecordPaymentView, VoidPaymentView } from "@/components/mgr/views/invoice";
import { useCommandForm } from "@/lib/commands/use-command-form";
import { dollarsInput, toCents } from "@/lib/mgr/money";
import { invoicePaymentReason, type InvoicePaymentValue } from "@/lib/mgr/invoice-view";
import type { PaymentMethod } from "@/lib/mgr/enums";
import { submitReason } from "@/lib/mgr/submit-reason";

/** `today` is breweryDate(timeZone), from the server page; `balanceCents` starts and caps the amount, and
 *  `lastMethod` (get_invoice's lastPaymentMethod, the customer's last one) starts the method (#1506).
 *  `invoiceLabel` names the invoice in the form's title and the button's accessible name (#2725). */
export function RecordPaymentForm({ invoiceId, invoiceLabel, balanceCents, today, quickbooksConnected, lastMethod }: {
  invoiceId: string; invoiceLabel: string; balanceCents: number; today: string; quickbooksConnected: boolean; lastMethod?: PaymentMethod | null;
}) {
  const initial = (): InvoicePaymentValue => ({ amount: dollarsInput(balanceCents), receivedOn: today, method: lastMethod ?? "", reference: "" });
  const [value, setValue] = useState(initial);
  const [amountTouched, setAmountTouched] = useState(false);
  const form = useCommandForm("record_invoice_payment", {
    build: () => ({
      invoiceId, amountCents: toCents(value.amount), receivedOn: value.receivedOn, method: value.method,
      reference: value.reference.trim() || undefined,
    }),
    reset: () => { setValue(initial()); setAmountTouched(false); },
  });
  return (
    <CommandForm open={form.open} onOpenChange={form.setOpen} title={`Record payment · ${invoiceLabel}`}
      trigger={<Button variant="outline" size="sm" type="button">{E.verb("Record payment", invoiceLabel)}</Button>}>
      <form onSubmit={form.submit} className="flex flex-col gap-4">
        <RecordPaymentView value={value} maxCents={balanceCents} maxDate={today} quickbooksConnected={quickbooksConnected} onChange={setValue}
          amountTouched={amountTouched} onAmountBlur={() => setAmountTouched(true)}
          footer={<><CommandFormMessage error={form.error} /><CommandFormFooter>
            {E.submit("Record payment", { submitting: form.submitting, busy: "Recording…", reason: invoicePaymentReason(value, balanceCents, today) })}
          </CommandFormFooter></>} />
      </form>
    </CommandForm>
  );
}

/** Voiding is the only correction: the payment row stays, marked with the reason. */
export function VoidPaymentForm({ paymentId, amount }: { paymentId: string; amount: string }) {
  const [reason, setReason] = useState("");
  const form = useCommandForm("void_invoice_payment", { build: () => ({ paymentId, reason }), reset: () => setReason("") });
  return (
    <CommandForm open={form.open} onOpenChange={form.setOpen} title="Void payment"
      trigger={<Button variant="outline" size="sm" type="button">Void</Button>}>
      <form onSubmit={form.submit} className="flex flex-col gap-4">
        <VoidPaymentView paymentId={paymentId} amount={amount} reason={reason} onReasonChange={setReason}
          footer={<><CommandFormMessage error={form.error} /><CommandFormFooter>
            {E.submit("Confirm void", { variant: "destructive", submitting: form.submitting, busy: "Voiding…", reason: submitReason(reason.trim() ? [] : ["a reason"]) })}
          </CommandFormFooter></>} />
      </form>
    </CommandForm>
  );
}
