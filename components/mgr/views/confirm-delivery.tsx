// components/mgr/views/confirm-delivery.tsx — Confirm delivery. Live slots
// DeliveredForm. Both outcome
// verbs sit in the shared CommandFormFooter, Delivered last (#1226).
// The driver's outcome is never edited (#2516): a refusal says so above its
// button, and a finished stop says behind an ⓘ how to correct a mistake, slots
// the Admin's CorrectRefusalForm and lists the corrections made. A finished
// customer stop links to that customer's keg balance for empties (#2529).
"use client";

import { Fragment, useEffect, useState, type ReactNode } from "react";
import { DraftNotice } from "@/components/mgr/draft-notice";
import { ConfirmDeleteControl } from "./confirm-delete";
import { E } from "@/components/mgr/e";
import { BrandedName } from "@/components/mgr/views/branded-name";
import { CommandFormFooter } from "@/components/mgr/command-form";
import { IRREVERSIBLE } from "@/components/mgr/irreversible-submit";
import { deliveryBasis, deliveryOutcomeState, initialDeliveryDraft, readDeliveryDraft, type ConfirmDeliveryLineView, type ConfirmDeliveryViewModel, type DeliveryOutcomeDraft } from "@/lib/mgr/confirm-delivery-view";
import { REFUSAL_REASONS, type RecordedRefusalReason } from "@/lib/mgr/enums";
import { shipToLine } from "@/lib/mgr/ship-to-view";

const REFUSAL_LABEL: Record<RecordedRefusalReason, string> = {
  customer_refused: "Customer refused", closed: "Closed / no access", damaged: "Damaged in transit", wrong_item: "Wrong item", other: "Other",
};

export type DeliveryReadout =
  | { kind: "not_departed" | "not_assigned" | "no_permission" }
  | { kind: "delivered"; receivedBy: string; outcome: string; transfer: boolean; corrections?: { key: string; when: string; text: string }[]; transferStatus?: string; transferHref?: string; invoice: string | null;
      refusalReason?: RecordedRefusalReason | null; refusalNote?: string | null; checkInHref?: string; emptiesHref?: string };

/** How a mistake on a finished stop is corrected. */
const CORRECTION_HELP = "The outcome stays as the driver recorded it. If accepted beer came back later, Admin or Sales uses Return on the invoice. If beer was marked refused by mistake, an Admin selects Correct a refusal on this page, while that beer is not checked in, credited or on a reorder that has not shipped.";

export function DeliveryReadoutView({ state }: { state: DeliveryReadout }) {
  let transferStatus = "Transfer remains in transit until received or cancelled";
  if (state.kind === "delivered" && state.transferStatus === "received") transferStatus = "Transfer received";
  if (state.kind === "delivered" && state.transferStatus === "cancelled") transferStatus = "Transfer cancelled · no stock moved";
  return <>
    {state.kind === "not_departed" && E.status("The route has not departed", "w")}
    {state.kind === "not_assigned" && E.status("Only the route's assigned driver or an admin may confirm this stop", "w")}
    {state.kind === "no_permission" && E.status("Only Warehouse or Admin may confirm delivery stops", "w")}
    {state.kind === "delivered" && <>
      {state.receivedBy && E.fld("Received by", state.receivedBy)}
      {E.fld("Outcome", state.outcome, !state.transfer && E.help(CORRECTION_HELP, "Correct a mistake"))}
      {state.refusalReason && E.fld("Refusal reason", REFUSAL_LABEL[state.refusalReason])}
      {state.refusalNote && E.fld("Refusal note", <span className="wrap-anywhere">{state.refusalNote}</span>)}
      {state.corrections?.map(({ key, when, text }) => <Fragment key={key}>{E.fld(`Corrected ${when}`, <span className="wrap-anywhere">{text}</span>)}</Fragment>)}
      {!state.transfer && state.checkInHref && E.btn("Check in refused beer", "p", state.checkInHref)}
      {state.transfer ? E.status(transferStatus, "ok") : state.invoice && E.status(state.invoice, "ok")}
      {state.transfer && E.btn("Review stock transfer", "g", state.transferHref)}
      {state.emptiesHref && E.nav("Record empties", "Kegs collected from this customer", "", undefined, state.emptiesHref)}
    </>}
  </>;
}

export function ConfirmDeliveryView({
  model,
  action,
  readout,
  correction,
}: {
  model: ConfirmDeliveryViewModel;
  action?: ReactNode;
  readout?: DeliveryReadout;
  /** The Admin's Correct a refusal control, under a finished stop's readout. */
  correction?: ReactNode;
}) {
  const missingAddress: string[] = [];
  if (model.shipTo === null) missingAddress.push("Ship-to address not recorded");
  else if (model.shipTo) {
    if (!model.shipTo.address1?.trim()) missingAddress.push("Street address not recorded");
    if (!model.shipTo.zip?.trim()) missingAddress.push("Postal code not recorded");
  }
  return (
    <>
      {E.back(model.backTo ?? "Driver route", model.title, undefined, model.backHref)}
      {E.ttl(model.heading)}
      {model.shipTo !== undefined && E.fld("Ship to", model.shipTo ? shipToLine(model.shipTo) : "Not recorded")}
      {missingAddress.length > 0 && E.note(`${missingAddress.join(" · ")}. Confirm the destination before travelling.`, "alert")}
      {model.note && E.fld("Note", <span className="wrap-anywhere">{model.note}</span>)}
      {E.fld("Invoice timing", model.invoiceTiming)}
      {(readout || model.transfer) && model.lines.map((row) => (
        <Fragment key={row.key}>{E.row(<BrandedName name={row.title} alias={row.alias} />, "", row.qty)}</Fragment>
      ))}
      {readout ? <><DeliveryReadoutView state={readout} />{correction}</> : action ?? <DeliveryOutcomeForm lines={model.lines} heading={model.heading} transfer={model.transfer} initial={{ ...initialDeliveryDraft(), signedBy: model.receivedBy }} receivedSuggestions={model.receivedSuggestions} />}
    </>
  );
}

const RESTORED = "Restored what you had entered. Check it before you record it.";
const NOT_KEPT = "This tab could not keep your stop entries. Record the outcome before leaving.";

export function DeliveryOutcomeForm({ lines, heading, draftKey, invoicedAtShip, transfer = false, initial, receivedSuggestions, busy, blocked = false, error, onSubmit, onLeave }: {
  lines: ConfirmDeliveryLineView[]; heading: string; draftKey?: string; invoicedAtShip?: boolean; transfer?: boolean; initial: DeliveryOutcomeDraft; receivedSuggestions?: string[];
  busy?: boolean; blocked?: boolean; error?: string | null; onLeave?: () => Promise<boolean>; onSubmit?: (input: { signedBy: string; refused: { orderLineId: string; qty: number }[]; reason?: string; note: string; transferRefused: boolean }) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [notice, setNotice] = useState<string | null>(null);
  const [basis] = useState(() => deliveryBasis(lines));
  useEffect(() => {
    function restore() {
      if (!draftKey) return;
      try {
        const kept = readDeliveryDraft(sessionStorage.getItem(draftKey), basis);
        if (kept === "changed") {
          sessionStorage.removeItem(draftKey);
          setNotice("The shipped lines changed. Enter the counts again.");
        } else if (kept) {
          setDraft(kept);
          setNotice(RESTORED);
        }
      } catch { setNotice("This tab could not restore your stop entries. Enter them again."); }
    }
    restore();
  }, [draftKey, basis]);
  function change(patch: Partial<DeliveryOutcomeDraft>) {
    const entries = { ...draft, ...patch };
    setDraft(entries);
    if (!draftKey) return;
    try {
      const untouched = !entries.transferRefused && !entries.reason && !entries.note
        && (entries.signedBy === undefined || (!entries.signedBy && !receivedSuggestions?.length))
        && Object.values(entries.refused).every(value => value === "0");
      if (untouched) sessionStorage.removeItem(draftKey);
      else sessionStorage.setItem(draftKey, JSON.stringify({ basis, entries }));
      if (untouched || notice !== RESTORED) setNotice(null);
    } catch {
      // Never restore stale counts as the latest edit if the tab has filled up.
      setNotice(NOT_KEPT);
      try { sessionStorage.removeItem(draftKey); }
      catch { setNotice("This tab may still hold earlier counts. Check them before saving if you reload."); }
    }
  }
  function startOver() {
    if (!draftKey || blocked || busy) return;
    try { sessionStorage.removeItem(draftKey); }
    catch { setNotice("This tab could not discard your stop entries."); return; }
    setDraft(initial);
    setNotice(null);
  }
  const { refused, reason, note, transferRefused } = draft;
  const outcome = deliveryOutcomeState(lines, draft, transfer, receivedSuggestions?.[0]);
  const { signedBy, hasRefusal, fullRefusal } = outcome;
  function submit() {
    if (busy || blocked || outcome.reason) return;
    onSubmit?.({ signedBy, reason: reason || undefined, note, transferRefused, refused: outcome.refused });
  }
  return <>
    {blocked && E.note("An earlier attempt may have gone through. Use Retry saved request before changing anything here.")}
    <fieldset disabled={busy || blocked} className="flex min-w-0 flex-col gap-2">
    {notice && <DraftNotice onStartOver={notice === RESTORED ? startOver : undefined}>{notice}</DraftNotice>}
    {transfer ? E.row("Transfer refused", "Stock stays in transit", E.sw(transferRefused, "Transfer refused", value => change({ transferRefused: value }))) : outcome.rows.map(line => (
      <div key={line.key} className="[&_[data-slot=item-title]]:line-clamp-none wrap-anywhere">
        {E.row(<BrandedName name={line.title} alias={line.alias} />,
          line.accepted !== null && Number(line.value) > 0 ? `Accepted ${line.accepted} of ${line.qty}` : `Shipped ${line.qty}`,
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Refused</span>
            {E.edit(`${line.title} · refused`, line.value, "number", undefined, {
              id: `refused-${line.key}`, min: 0, max: Number(line.qty), step: 0.01, error: line.error, hideLabel: true,
              onChange: value => change({ refused: { ...refused, [line.key]: value } }),
            })}
          </div>)}
      </div>
    ))}
    {hasRefusal && <>
      {E.pick("Refusal reason", reason, REFUSAL_REASONS.map((value) => ({ value, label: REFUSAL_LABEL[value] })), { onChange: value => change({ reason: value }), required: true })}
      {E.edit("Refusal note", note, "text", undefined, { onChange: value => change({ note: value }), required: reason === "other" })}
      {!transfer && E.note(invoicedAtShip
        ? "Refused beer closes on this order. Admin or Sales records the return and credit; redelivery needs a new order."
        : "Refused beer closes on this order. Stock returns only after it is checked in; redelivery needs a new order.")}
    </>}
    {E.edit("Received by", signedBy, "text", receivedSuggestions, { onChange: value => change({ signedBy: value }), required: !fullRefusal })}
    {error && E.status(error, "w")}
    {hasRefusal && E.note(transfer ? "This cannot be changed after you record it." : "Only an Admin can correct this after you record it.")}
    <CommandFormFooter>
      {/* An uncertain result closes the portaled sheet so the saved-request controls are reachable. */}
      <ConfirmDeleteControl key={blocked ? "locked" : "available"} title="Leave for later" triggerLabel="Not delivered · leave for a later route" busyLabel="Leaving…" tone="irreversible"
        name={`Take ${heading} off this route?`} warning={`The ${transfer ? "transfer" : "order"} goes back to Deliveries for a later route.`}
        busy={busy} error={error} onDelete={blocked ? undefined : onLeave} />
      {E.submit(fullRefusal ? "Record refusal" : hasRefusal ? "Record partial delivery" : "Delivered", {
        id: "confirm-delivery", type: "button", reason: outcome.reason, submitting: busy, onClick: submit,
        className: IRREVERSIBLE,
      })}
    </CommandFormFooter>
    </fieldset>
  </>;
}
