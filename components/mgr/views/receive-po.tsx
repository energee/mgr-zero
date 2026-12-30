"use client";
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { FieldDescription } from "@/components/ui/field";
import { per1000Hint } from "@/lib/mgr/money";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { DatePicker } from "@/components/mgr/date-picker";
import { CLOSURE_FORM_ID, countRequirement, receiptLineBalance, receiveMode, receiveReason, type ReceivePoViewModel } from "@/lib/mgr/receive-po-view";
import { submitReason } from "@/lib/mgr/submit-reason";
import { useTouchedLines } from "@/lib/mgr/touched-lines";

export type ReceivePoControls = {
  quantity: (id: string, value: string) => void; lot: (id: string, value: string) => void;
  cost: (id: string, value: string) => void;
  bestBy: (id: string, value: string) => void; cropYear: (id: string, value: string) => void; location: (id: string) => void;
  reason: (value: string) => void; closureReason: (value: string) => void;
  bin: (id: string) => void; receivedOn: (value: string) => void; sentVia: (value: string) => void;
};

/** Receive purchase order and Correct receipt print why they are withheld
 *  (receiveReason), beside their own button rather than the closure block's.
 *  The Email button (`model.email`) is by a draft's Mark sent, with the label art line on a label order, and under
 *  the status once the order is sent. A draft also offers its label break note (`model.breakNote`), Mark sent and
 *  Edit draft (`model.editHref`, Edit PO).
 *  A label line's unit cost shows the price per 1,000 under it. */
export function ReceivePoView({ model, controls, messages, submitting = false }: {
  model: ReceivePoViewModel; controls: ReceivePoControls; messages?: ReactNode;
  submitting?: boolean;
}) {
  const mode = receiveMode(model.state);
  const correcting = mode === "correct";
  const receiving = mode === "receive" || correcting;
  const touchedLots = useTouchedLines(false);
  const location = model.locations?.find(item => item.id === model.locationId);
  const bin = model.bins?.find(item => item.id === model.binId);
  let verb: ReactNode = null;
  if (receiving) verb = E.pin(<IrreversibleSubmit label={correcting ? "Correct receipt" : "Receive purchase order"} submitting={submitting} reason={receiveReason(model)} />);
  else if (mode === "draft") verb = E.pin(E.submit("Mark sent", { submitting }));
  const email = model.email && ("href" in model.email ? <div className="flex flex-col items-start gap-1">
    {/* The vendor's whole name shows: a long one wraps (#2819). */}
    <Button variant="ghost" className="h-auto min-h-8 max-w-full justify-start whitespace-normal text-left" asChild><a href={model.email.href} aria-describedby={model.email.after ? "po-email-after" : undefined}>{model.email.label}</a></Button>
    {model.email.after && <FieldDescription id="po-email-after">{model.email.after}</FieldDescription>}
  </div> : E.info(model.email.note));
  return <>
    {E.back("Purchase orders", model.title, undefined, model.backHref ?? "/purchase-orders")}
    {model.status && E.fld("Status", model.status)}
    {model.total && E.fld("PO total", model.total)}
    {model.expected && E.fld("Expected", model.expected)}
    {model.note && E.fld("Note", model.note)}
    {mode !== "draft" && email}
    <div className={receiving ? "grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]" : undefined}>
      <fieldset disabled={submitting} className="flex min-w-0 flex-col gap-4">
        {correcting && E.edit("Correction reason", model.correctionReason ?? "", "text", undefined, { onChange: controls.reason, required: true })}
        {receiving && model.locations && <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {E.pick("Received into", String(model.locationId ?? ""), [{ value: "", label: "Select location", disabled: true }, ...(model.locations.map(location => ({ value: location.id, label: location.name })))], { onChange: controls.location, required: true })}
            {E.pick("Bin", String(model.binId ?? ""), [{ value: "", label: "Select bin", disabled: true }, ...(model.bins?.map(bin => ({ value: bin.id, label: bin.name })) ?? [])], { onChange: controls.bin, required: true })}
          </div>
          {correcting ? E.fld("Received on", model.receivedOn ?? "—") : <DatePicker label="Received on" value={model.receivedOn ?? ""} onChange={controls.receivedOn} />}
        </>}
        {(model.lines ?? []).map((line, index) => {
          if (!receiving) return <Fragment key={line.key}>{E.row(line.title, line.detail, line.total)}</Fragment>;
          const count = String(line.qty);
          const requirement = count.trim() ? countRequirement(count) : null;
          const lotRequired = line.lot !== undefined && !requirement && Number(count) > 0;
          const balance = correcting || line.due === undefined ? null : receiptLineBalance(line.due, count);
          // A blank count leaves the line out of a new receipt, so its cost and lot details are inactive.
          const skipped = !correcting && count.trim() === "";
          const costId = `receipt-${line.key}-cost`;
          const hint = line.label ? per1000Hint(line.cost ?? "", line.factor) : undefined;
          let remaining = "";
          if (count.trim() === "") remaining = `Not receiving this line · ${line.due} ${line.unit} still due.`;
          else if (balance) remaining = `${balance.remaining} ${line.unit} remaining after this receipt${balance.excess ? ` · ${balance.excess} ${line.unit} over the amount due` : ""}.`;
          return <section key={line.key} className="flex min-w-0 flex-col gap-3" aria-label={line.title}>
            {E.group(line.title)}
            {line.ordered !== undefined && !correcting ? <div>
              {E.fld("Ordered", `${line.ordered} ${line.unit}`)}
              {E.fld("Already received", `${line.received} ${line.unit}`)}
              {E.fld("Still due", `${line.due} ${line.unit}`)}
              {line.expectedLot && E.fld("Expected lot", line.expectedLot)}
            </div> : <p className="text-sm text-muted-foreground">{line.detail}</p>}
            <div className="grid gap-3 sm:grid-cols-2">
              {E.edit(`${correcting ? "Corrected count" : "Received this time"}${line.unit ? ` (${line.unit})` : ""}`, String(line.qty), "number", undefined, {
                id: `receipt-${line.key}-count`, onChange: value => controls.quantity(line.key, value), min: 0, step: "any",
                "aria-label": `${line.title} counted`, error: requirement ? `Enter ${requirement}.` : undefined,
              })}
              <fieldset className="flex min-w-0 flex-col gap-2" disabled={skipped}>
                {E.edit("Unit cost ($)", line.cost ?? "", "number", undefined, {
                  id: costId, onChange: value => controls.cost(line.key, value),
                  min: 0, step: "any", placeholder: "Optional", "aria-label": `${line.title} unit cost`,
                  "aria-describedby": hint ? `${costId}-per1000` : undefined,
                })}
                {hint && <FieldDescription id={`${costId}-per1000`}>{hint}</FieldDescription>}
              </fieldset>
            </div>
            {!correcting && line.due !== undefined && remaining && <p className="text-sm" aria-live="polite">{remaining}</p>}
            {line.lot !== undefined && <fieldset className="contents" disabled={skipped}>
              {E.edit("Lot code", line.lot, "text", undefined, {
                id: `receipt-${line.key}-lot`, onChange: value => controls.lot(line.key, value),
                onBlur: () => touchedLots.touch(index),
                required: lotRequired, placeholder: "Lot code off the package", "aria-label": `${line.title} lot`,
                error: lotRequired && !line.lot.trim() && touchedLots.shown(index) ? "Enter the lot code off the package." : undefined,
              })}
              <div className="grid gap-3 sm:grid-cols-2">
                <DatePicker label="Best by" value={line.bestBy ?? ""} onChange={value => controls.bestBy(line.key, value)} />
                {line.cropYear !== undefined && E.edit("Crop year · optional", line.cropYear, "number", undefined, { onChange: value => controls.cropYear(line.key, value), min: 1900, max: 2100, placeholder: "Optional", "aria-label": `${line.title} crop year` })}
              </div>
            </fieldset>}
          </section>;
        })}
        {mode === "draft" && <>
          {model.breakNote && E.note(model.breakNote)}
          {email}
          {E.pick("How it went out", model.sentVia ?? "mailto", [{ value: "mailto", label: "From my mail client" }, { value: "external", label: "Phoned, faxed, or vendor portal" }], { onChange: controls.sentVia, "aria-describedby": "po-sent-effect", description: <FieldDescription id="po-sent-effect">Records that you sent it today. MGR does not email the vendor.</FieldDescription> })}
        </>}
      </fieldset>
      {receiving && <aside aria-label="Receipt preview" className="flex min-w-0 flex-col gap-3 xl:sticky xl:top-6">
        {E.group(correcting ? "Correction preview" : "Receipt preview")}
        {location && bin && E.fld("Received into", `${location.name} / ${bin.name}`)}
        {(model.lines ?? []).map(line => {
          if (correcting || line.due === undefined) return null;
          const count = String(line.qty);
          const balance = receiptLineBalance(line.due, count);
          return <div key={line.key}>
            <p className="text-sm font-medium">{line.title}</p>
            {E.fld("Ordered", `${line.ordered} ${line.unit}`)}
            {E.fld("Previously received", `${line.received} ${line.unit}`)}
            {E.fld("Receiving now", count.trim() === "" ? "Skipped" : balance ? `${line.qty} ${line.unit}` : "Check count")}
            {balance && E.fld("Remaining after receipt", `${balance.remaining} ${line.unit}`)}
            {balance && balance.excess > 0 && E.fld("Over the amount due", `${balance.excess} ${line.unit}`)}
            {line.lot !== undefined && balance && Number(count) > 0 && !line.lot.trim() && E.link(`Enter a lot code for ${line.title}`, `#receipt-${line.key}-lot`)}
          </div>;
        })}
        {E.tape(model.tape ?? [])}
        {model.info && E.info(model.info)}
        {messages}
        {verb}
        {model.history?.length ? <>{E.ttl("Receipts")}{model.history.map(receipt => <Fragment key={receipt.key}>{E.nav(receipt.label, receipt.detail, "", undefined, receipt.href)}</Fragment>)}</> : null}
      </aside>}
    </div>
    {mode === "draft" && model.editHref && E.btn("Edit draft", "g", model.editHref)}
    {!receiving && <>{messages}{E.sp()}{verb}
      {model.history?.length ? <>{E.ttl("Receipts")}{model.history.map(receipt => <Fragment key={receipt.key}>{E.nav(receipt.label, receipt.detail, "", undefined, receipt.href)}</Fragment>)}</> : null}
    </>}
    {/* The rare closure folds behind its title, after the order's next verb (#1584).
        Its fields belong to the sibling closure form (CLOSURE_FORM_ID), not the receive form around this view. */}
    {model.closure && <details>
      <summary className="cursor-pointer text-sm font-medium">{model.closure === "cancel" ? "Cancel purchase order" : "Close remaining quantity"}</summary>
      <fieldset disabled={submitting} className="mt-3 flex flex-col gap-3">
        {E.edit("Closure reason", model.closureReason ?? "", "text", undefined, { onChange: controls.closureReason, form: CLOSURE_FORM_ID })}
        {E.polite("Only what has not arrived is released.")}
        {E.pin(E.submit(model.closure === "cancel" ? "Cancel purchase order" : "Close short", { form: CLOSURE_FORM_ID, variant: "destructive", disabled: submitting, reason: submitReason(model.closureReason?.trim() ? [] : ["a closure reason"]) }))}
      </fieldset>
    </details>}
  </>;
}
