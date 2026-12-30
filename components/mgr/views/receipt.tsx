"use client";

// Shared receipt confirmation; the live adapter selects a committed receipt.
import { E } from "@/components/mgr/e";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CommandForm, CommandFormFooter, CommandFormMessage } from "@/components/mgr/command-form";
import type { ReceiptViewModel } from "@/lib/mgr/receipt-view";

export function ReceiptView({ model, onPostBill, busy = false, error }: {
  model: ReceiptViewModel; onPostBill?: () => Promise<boolean>; busy?: boolean; error?: string | null;
}) {
  const [confirming, setConfirming] = useState(false);
  const bill = model.bill;
  const retry = bill?.action === "retry";
  const corrected = bill?.action === "corrected";
  return (
    <>
      {E.back(model.backTo ?? "Purchase orders", model.title, undefined, model.backHref ?? "/purchase-orders")}
      {E.fld("Status", model.status)}
      {model.destination && E.fld("Received into", model.destination)}
      {E.fld("Still owed", model.stillOwed)}
      {model.total && E.fld("Receipt total", model.total)}
      {E.tape(model.tape)}
      {model.info && E.info(model.info)}
      {bill && <>
        {E.ttl("QuickBooks Bill", undefined, E.help("Pay the Bill in QuickBooks. MGR does not record or sync Bill payments.", "About QuickBooks Bill"))}
        {E.fld("Bill status", bill.status === "pushed" ? `Posted${bill.billId ? ` · Bill ${bill.billId}` : ""}`
          : bill.status === "pending" ? "Posting result unknown" : bill.status === "push_failed" ? "Rejected by QuickBooks" : "Not posted")}
        {bill.status === "pushed" && E.info("Bill posted, adjust in QuickBooks")}
        {bill.status === "pending" && E.note("This Bill may already be in QuickBooks. Retry checks there first, and sends the same Bill only if it is missing.")}
        {bill.status === "push_failed" && E.note("QuickBooks rejected the Bill. Fix the vendor or purchase account mapping, then post the corrected Bill.")}
        {bill.status === "not_posted" && bill.superseded && E.note("This receipt was corrected. Open its latest revision to post the Bill.")}
        {bill.connectionRequired && E.note("Connect QuickBooks in Settings → Accounting to post this Bill.")}
        {bill.mappingHref && E.row(bill.connectionRequired ? "QuickBooks connection required" : "Vendor and purchase account mapping required",
          "Settings → Accounting → Mappings", E.act("Fix Accounting mappings", "attention", bill.mappingHref))}
        <CommandFormMessage error={bill.error} />
        <CommandFormMessage error={error} />
        {bill.action && <CommandForm open={confirming} onOpenChange={open => { if (!busy) setConfirming(open); }}
          title={retry ? "Reconcile receipt Bill in QuickBooks?" : corrected ? "Post corrected Bill to QuickBooks?" : "Post receipt Bill to QuickBooks?"}
          trigger={E.btn(retry ? "Retry exact Bill" : corrected ? "Post corrected Bill" : "Post Bill to QuickBooks", busy || !onPostBill ? "p disabled" : "p")}>
          <form className="flex flex-col gap-3" onSubmit={event => event.preventDefault()}>
            {E.note(retry
              ? "Checks QuickBooks for this Bill, and sends the same one again only if it is missing. Later receipt corrections are not included."
              : corrected ? "Creates a new Bill from the current mappings and receipt."
                : "Creates one Bill for this receipt, at each line's unit cost × counted quantity. Pay it and make later corrections in QuickBooks.")}
            <CommandFormMessage error={error} />
            <CommandFormFooter><Button type="button" disabled={busy || !onPostBill} onClick={async () => {
              if (!busy && await onPostBill?.()) setConfirming(false);
            }}>{busy ? "Checking…" : retry ? "Confirm exact Bill retry" : corrected ? "Confirm corrected Bill" : "Confirm post Bill"}</Button></CommandFormFooter>
          </form>
        </CommandForm>}
      </>}
      {model.revisions?.map(revision => <div key={revision.label}>{revision.href
        ? E.nav(revision.label, "Receipt history", "", undefined, revision.href)
        : E.fld(revision.label, "Receipt history")}</div>)}
      {model.correction?.href && E.act("Correct receipt", "attention", model.correction.href)}
    </>
  );
}
