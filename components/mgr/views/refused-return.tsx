"use client";

import { Fragment, useState } from "react";
import { E } from "@/components/mgr/e";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { toTicks } from "@/lib/mgr/quantity-input";
import { submitReason } from "@/lib/mgr/submit-reason";
import { returnQuantityError } from "@/lib/mgr/return-credit-view";

export type RefusedReturnModel = {
  backHref?: string; title: string; locationId: string;
  locations: { value: string; label: string }[];
  bins: { value: string; label: string; locationId: string }[];
  lines: { id: string; name: string; outstanding: number; sources: { id: string; label: string; returnable: number; packageType?: "keg" | "can" | "bottle" }[] }[];
};
export type RefusedReturnEntry = { qty: number; binId: string; damaged: boolean };

/** Explain completed returns or the role and correction the outstanding beer needs. */
export function RefusedReturnStatusView({ invoiceNow = false, checkInRequired = false, returnHref, backHref }: { invoiceNow?: boolean; checkInRequired?: boolean; returnHref?: string | null; backHref?: string }) {
  let status = E.status("No refused beer awaiting check-in", "ok");
  if (invoiceNow) status = <>
    {E.note("This shipment has a live invoice billed at ship. Admin or Sales records Return and credit when the beer physically returns.")}
    {returnHref !== null && E.btn("Return and credit", "p", returnHref)}
  </>;
  else if (checkInRequired) status = E.note("No credit is needed. Ask Admin or Warehouse to check in the beer that physically returned.");
  return <>
    {E.back("Confirm delivery", "Check in refused beer", undefined, backHref)}
    {status}
  </>;
}

/** Check-in's starting entries (#1504): a line with one source left starts
 *  with the outstanding refusal up to that source's remaining return allowance,
 *  in the location's only bin when it has just one. Several sources wait for the user. */
export function defaultRefusedEntries(model: RefusedReturnModel, locationId: string): Record<string, RefusedReturnEntry> {
  const bins = model.bins.filter((b) => b.locationId === locationId);
  const binId = locationId && bins.length === 1 ? bins[0].value : "";
  return Object.fromEntries(model.lines.flatMap((l) => l.sources.length === 1
    ? [[l.sources[0].id, { qty: Math.min(l.sources[0].returnable, l.outstanding), binId, damaged: false }]]
    : []));
}

/** What Check in refused beer still needs, or null. Count only sources still offered
 *  after refresh, so a removed source's old entry cannot enable an empty check-in. */
export function refusedReturnReason(model: RefusedReturnModel, locationId: string, entries: Record<string, RefusedReturnEntry>): string | null {
  let hasReceived = false;
  let needsBin = false;
  for (const line of model.lines) for (const source of line.sources) {
    const entry = entries[source.id];
    if (entry?.qty > 0) {
      hasReceived = true;
      needsBin ||= !entry.binId;
    }
  }
  return submitReason([
    ...(locationId ? [] : ["a return location"]),
    ...(hasReceived ? [] : ["a received quantity above zero"]),
    ...(needsBin ? ["a destination bin for each received quantity"] : []),
  ]);
}

/** The first received quantity that does not fit, or null: each source takes 0 up to what is
 *  left to return (whole kegs; other packages to the hundredth), and a line's sources together take
 *  no more than its outstanding refusal. Ticks keep hundredths from drifting. */
export function refusedReturnOverage(model: RefusedReturnModel, entries: Record<string, RefusedReturnEntry>): string | null {
  for (const line of model.lines) {
    let total = 0;
    for (const source of line.sources) {
      const qty = entries[source.id]?.qty ?? 0;
      const whole = source.packageType === "keg";
      if (!Number.isFinite(qty) || qty < 0 || toTicks(qty) > toTicks(source.returnable) || (whole && !Number.isInteger(qty))) {
        return `${line.name}: enter ${whole ? "whole kegs" : "a quantity"} from 0 to ${source.returnable} for this shipped source`;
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
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const reason = refusedReturnReason(model, locationId, entries);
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
    {E.note("Record only beer physically received.")}
    {blocked && E.note("An earlier attempt may have gone through. Use Retry saved request before changing anything here.")}
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-2">
    {E.pick("Return location", locationId, model.locations, { onChange: (id) => { setLocationId(id); setEntries(defaultRefusedEntries(model, id)); }, required: true })}
    {model.lines.map((l) => <Fragment key={l.id}>
      {E.ttl(l.name)}{E.fld("Outstanding refused", String(l.outstanding))}
      {l.sources.map((s) => {
        const entry = entries[s.id] ?? { qty: 0, binId: "", damaged: false };
        const maxReturning = Math.min(s.returnable, l.outstanding);
        const step = s.packageType === "keg" ? "1" : "0.01";
        return <Fragment key={s.id}>
          {E.fld("Shipped source", s.label)}
          {E.edit("Received quantity", String(entry.qty), "number", undefined, {
            id: `refused-source-${s.id}`, min: 0, max: maxReturning, step,
            error: !onSubmit || touched.has(s.id) || entry.qty > maxReturning
              ? returnQuantityError(String(entry.qty), { maxReturning, step }) : undefined,
            onBlur: () => setTouched(previous => previous.has(s.id) ? previous : new Set(previous).add(s.id)),
            onChange: (value) => setEntries({ ...entries, [s.id]: { ...entry, qty: Number(value) } }),
          })}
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
