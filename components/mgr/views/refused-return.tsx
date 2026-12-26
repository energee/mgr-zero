"use client";

import { Fragment, useState } from "react";
import { E } from "@/components/mgr/e";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { toTicks } from "@/lib/mgr/quantity-input";
import { submitReason } from "@/lib/mgr/submit-reason";

export type RefusedReturnModel = {
  backHref?: string; title: string; locationId: string;
  locations: { value: string; label: string }[];
  bins: { value: string; label: string; locationId: string }[];
  lines: { id: string; name: string; outstanding: number; sources: { id: string; label: string; shipped: number; packageType?: "keg" | "can" | "bottle" }[] }[];
};
export type RefusedReturnEntry = { qty: number; binId: string; damaged: boolean };

/** Check in when there is nothing to enter: all of it is checked in already, or the shipment was invoiced at ship. */
export function RefusedReturnStatusView({ invoiceNow = false, returnHref, backHref }: { invoiceNow?: boolean; returnHref?: string | null; backHref?: string }) {
  return <>
    {E.back("Confirm delivery", "Check in refused beer", undefined, backHref)}
    {invoiceNow ? <>
      {E.note("This shipment was invoiced at ship. Admin or Sales records Return and credit when the beer physically returns.")}
      {returnHref !== null && E.btn("Return and credit", "p", returnHref)}
    </> : E.status("No refused beer awaiting check-in", "ok")}
  </>;
}

/** Check-in's starting entries (#1504): a line with one shipped source starts
 *  with the refused quantity that source can cover, in the location's only bin
 *  when it has just one. A line with several sources waits for the user. */
export function defaultRefusedEntries(model: RefusedReturnModel, locationId: string): Record<string, RefusedReturnEntry> {
  const bins = model.bins.filter((b) => b.locationId === locationId);
  const binId = locationId && bins.length === 1 ? bins[0].value : "";
  return Object.fromEntries(model.lines.flatMap((l) => l.sources.length === 1
    ? [[l.sources[0].id, { qty: Math.min(l.sources[0].shipped, l.outstanding), binId, damaged: false }]]
    : []));
}

/** What Check in refused beer still needs, or null. A location with several bins opens with the
 *  quantity filled and no bin, so the button would otherwise wait with nothing said. */
export function refusedReturnReason(locationId: string, entries: Record<string, RefusedReturnEntry>): string | null {
  const received = Object.values(entries).filter((e) => e.qty > 0);
  return submitReason([
    ...(locationId ? [] : ["a return location"]),
    ...(received.length ? [] : ["a received quantity above zero"]),
    ...(received.some((e) => !e.binId) ? ["a destination bin for each received quantity"] : []),
  ]);
}

/** The first received quantity that does not fit, or null: each source takes 0 up to what it
 *  shipped (whole kegs; other packages to the hundredth), and a line's sources together take
 *  no more than its outstanding refusal. Ticks keep hundredths from drifting. */
export function refusedReturnOverage(model: RefusedReturnModel, entries: Record<string, RefusedReturnEntry>): string | null {
  for (const line of model.lines) {
    let total = 0;
    for (const source of line.sources) {
      const qty = entries[source.id]?.qty ?? 0;
      const whole = source.packageType === "keg";
      if (!Number.isFinite(qty) || qty < 0 || toTicks(qty) > toTicks(source.shipped) || (whole && !Number.isInteger(qty))) {
        return `${line.name}: enter ${whole ? "whole kegs" : "a quantity"} from 0 to ${source.shipped} for this shipped source`;
      }
      total += toTicks(qty);
    }
    if (total > toTicks(line.outstanding)) return "Received quantity exceeds the outstanding refusal";
  }
  return null;
}

export function RefusedReturnFormView({ model, busy, blocked = false, error, onSubmit }: {
  model: RefusedReturnModel; busy?: boolean; blocked?: boolean; error?: string | null;
  onSubmit?: (input: { locationId: string; lines: { orderLineId: string; sources: (RefusedReturnEntry & { movementId: string })[] }[] }) => void | Promise<boolean>;
}) {
  const [locationId, setLocationId] = useState(model.locationId);
  const [entries, setEntries] = useState<Record<string, RefusedReturnEntry>>(() => defaultRefusedEntries(model, model.locationId));
  const reason = refusedReturnReason(locationId, entries);
  const invalid = refusedReturnOverage(model, entries);
  const disabled = busy || blocked;
  async function submit() {
    if (disabled || reason || invalid) return;
    const lines = model.lines.map((l) => ({ orderLineId: l.id, sources: l.sources
      .filter((s) => (entries[s.id]?.qty ?? 0) > 0).map((s) => ({ movementId: s.id, ...entries[s.id] })) })).filter((l) => l.sources.length);
    if (await onSubmit?.({ locationId, lines }) === true) setEntries({});
  }
  return <>
    {E.back("Confirm delivery", model.title, undefined, model.backHref)}
    {E.note("Record only beer physically received. Choose its shipped source and destination bin. Damaged beer is checked in and posted as loss together.")}
    {blocked && E.note("An earlier check-in may have completed. Use Retry saved request before changing quantities or checking in again.")}
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-2">
    {E.pick("Return location", locationId, model.locations, { onChange: (id) => { setLocationId(id); setEntries(defaultRefusedEntries(model, id)); }, required: true })}
    {model.lines.map((l) => <Fragment key={l.id}>
      {E.ttl(l.name)}{E.fld("Outstanding refused", String(l.outstanding))}
      {l.sources.map((s) => {
        const entry = entries[s.id] ?? { qty: 0, binId: "", damaged: false };
        return <Fragment key={s.id}>
          {E.fld("Shipped source", s.label)}
          {E.edit("Received quantity", String(entry.qty), "number", undefined, { min: 0, max: Math.min(s.shipped, l.outstanding), step: s.packageType === "keg" ? 1 : 0.01, onChange: (value) => setEntries({ ...entries, [s.id]: { ...entry, qty: Number(value) } }) })}
          {E.pick("Destination bin", entry.binId, model.bins.filter((b) => b.locationId === locationId), { onChange: (value) => setEntries({ ...entries, [s.id]: { ...entry, binId: value } }) })}
          {E.row("Damaged", "Post received quantity as loss", E.sw(entry.damaged, `Damaged ${s.label}`, (value) => setEntries({ ...entries, [s.id]: { ...entry, damaged: value } })))}
        </Fragment>;
      })}
    </Fragment>)}
    {error && E.status(error, "w")}
    {invalid && E.status(invalid, "w")}
    {E.pin(<IrreversibleSubmit label="Check in refused beer" type="button" reason={reason} submitting={busy} disabled={disabled || Boolean(invalid)} onClick={submit} />)}
    </fieldset>
  </>;
}
