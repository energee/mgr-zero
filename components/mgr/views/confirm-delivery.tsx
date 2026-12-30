// components/mgr/views/confirm-delivery.tsx — Confirm delivery. Live slots
// DeliveredForm. Both outcome
// verbs sit in the shared CommandFormFooter, Delivered last (#1226).
// The driver's outcome is never edited (#2516): a refusal says so above its
// button, and a finished stop says behind an ⓘ how to correct a mistake, slots
// the Admin's CorrectRefusalForm and lists the corrections made. A finished
// customer stop links to that customer's keg balance for empties (#2529).
"use client";

import { Fragment, useState, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { BrandedName } from "@/components/mgr/views/branded-name";
import { CommandFormFooter } from "@/components/mgr/command-form";
import { IRREVERSIBLE } from "@/components/mgr/irreversible-submit";
import { deliveryOutcomeState, type ConfirmDeliveryViewModel } from "@/lib/mgr/confirm-delivery-view";
import { REFUSAL_REASONS } from "@/lib/mgr/enums";
import { shipToLine } from "@/lib/mgr/ship-to-view";

const REFUSAL_LABEL: Record<(typeof REFUSAL_REASONS)[number], string> = {
  customer_refused: "Customer refused", damaged: "Damaged in transit", wrong_item: "Wrong item", other: "Other",
};

export type DeliveryReadout =
  | { kind: "not_departed" | "not_assigned" | "no_permission" }
  | { kind: "delivered"; receivedBy: string; outcome: string; transfer: boolean; corrections?: { key: string; when: string; text: string }[]; transferStatus?: string; transferHref?: string; invoice: string | null; refused: boolean; checkInHref?: string | null; emptiesHref?: string };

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
      {E.fld("Received by", state.receivedBy)}
      {E.fld("Outcome", state.outcome, !state.transfer && E.help(CORRECTION_HELP, "Correct a mistake"))}
      {state.corrections?.map(({ key, when, text }) => <Fragment key={key}>{E.fld(`Corrected ${when}`, <span className="wrap-anywhere">{text}</span>)}</Fragment>)}
      {state.refused && !state.transfer && state.checkInHref !== null && E.btn("Check in refused beer", "p", state.checkInHref)}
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
      {model.lines.map((row) => (
        <Fragment key={row.key}>{E.row(<BrandedName name={row.title} alias={row.alias} />, "", row.qty)}</Fragment>
      ))}
      {readout ? <><DeliveryReadoutView state={readout} />{correction}</> : action ?? <DeliveryOutcomeForm lines={model.lines} initialSignedBy={model.receivedBy} receivedSuggestions={model.receivedSuggestions} />}
    </>
  );
}

export function DeliveryOutcomeForm({ lines, transfer = false, initialSignedBy = "", receivedSuggestions, busy, blocked = false, error, onSubmit, onLeave }: {
  lines: { key: string; title: string; qty: string }[]; transfer?: boolean; initialSignedBy?: string; receivedSuggestions?: string[];
  busy?: boolean; blocked?: boolean; error?: string | null; onLeave?: () => void; onSubmit?: (input: { signedBy: string; refused: { orderLineId: string; qty: number }[]; reason?: string; note: string; transferRefused: boolean }) => void;
}) {
  const [signedBy, setSignedBy] = useState(initialSignedBy);
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [transferRefused, setTransferRefused] = useState(false);
  const outcome = deliveryOutcomeState(lines, { signedBy, refused, reason, note, transferRefused }, transfer);
  const { hasRefusal, fullRefusal } = outcome;
  function submit() {
    if (busy || blocked || outcome.reason) return;
    onSubmit?.({ signedBy, reason: reason || undefined, note, transferRefused, refused: outcome.refused });
  }
  return <>
    {blocked && E.note("An earlier attempt may have gone through. Use Retry saved request before changing anything here.")}
    <fieldset disabled={busy || blocked} className="flex min-w-0 flex-col gap-2">
    {transfer ? E.row("Transfer refused", "Stock stays in transit", E.sw(transferRefused, "Transfer refused", setTransferRefused)) : outcome.rows.map((line) => <Fragment key={line.key}>
      {E.edit(`${line.title} · refused`, line.value, "number", undefined, {
        id: `refused-${line.key}`, min: 0, max: Number(line.qty), step: 0.01, error: line.error,
        onChange: (value) => setRefused({ ...refused, [line.key]: value }),
      })}
      {E.fld("Accepted", line.accepted === null ? "—" : String(line.accepted))}
    </Fragment>)}
    {hasRefusal && <>
      {E.pick("Refusal reason", reason, REFUSAL_REASONS.map((value) => ({ value, label: REFUSAL_LABEL[value] })), { onChange: setReason, required: true })}
      {E.edit("Refusal note", note, "text", undefined, { onChange: setNote, required: reason === "other" })}
      {!transfer && E.note("Refused beer closes on this order. Stock returns only after it is checked in; redelivery needs a new order.")}
    </>}
    {E.edit("Received by", signedBy, "text", receivedSuggestions, { onChange: setSignedBy, required: !fullRefusal })}
    {error && E.status(error, "w")}
    {hasRefusal && E.note(transfer ? "This cannot be changed after you record it." : "Only an Admin can correct this after you record it.")}
    <CommandFormFooter>
      {E.btn("Not delivered · leave for a later route", "g", undefined, onLeave)}
      {E.submit(fullRefusal ? "Record refusal" : hasRefusal ? "Record partial delivery" : "Delivered", {
        id: "confirm-delivery", type: "button", reason: outcome.reason, submitting: busy, onClick: submit,
        className: IRREVERSIBLE,
      })}
    </CommandFormFooter>
    </fieldset>
  </>;
}
