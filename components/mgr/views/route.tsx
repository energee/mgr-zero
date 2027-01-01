// components/mgr/views/route.tsx — shared Route builder (planned route): date,
// driver, vehicle, name and ordered stops. Save route plan names what it still
// needs (routeReason); Depart route uses the saved plan and verified runner
// (departReason), and waits for unsaved edits to be saved, since it departs the
// saved route. A caller who may not change the route sees it read-only. A new route with
// no stop to plan shows only its empty state: the form would have nothing to save.
"use client";
import { useId, useState } from "react";
import { E } from "@/components/mgr/e";
import { DatePicker } from "@/components/mgr/date-picker";
import { Button } from "@/components/ui/button";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { moveRouteStop, routeReason, toggleRouteStop, type RouteViewModel } from "@/lib/mgr/route-view";
import { formatDate } from "@/lib/date-format";
import { ConfirmDeleteControl } from "./confirm-delete";
import { moveArrow } from "./mash-schedule";

type Controls = Partial<Record<"date" | "driverId" | "vehicle" | "name", (value: string) => void>> & { selection?: (value: Record<string, number>) => void };

export function RouteView({ model, controls, busy = false, blocked = false, error, onSave, onDepart }: {
  model: RouteViewModel; controls?: Controls; busy?: boolean; blocked?: boolean; error?: string | null; onSave?: () => void; onDepart?: () => Promise<boolean>;
}) {
  const id = useId(), [draft, setDraft] = useState(model);
  const value = controls ? model : draft;
  const change = (patch: Partial<RouteViewModel>) => {
    if (!controls) setDraft({ ...value, ...patch });
    for (const key of ["date", "driverId", "vehicle", "name"] as const) if (patch[key] !== undefined) controls?.[key]?.(patch[key]);
    if (patch.selection) controls?.selection?.(patch.selection);
  };
  const rows = (model.stops ?? []).toSorted((a, b) => (value.selection[a.key] ?? Infinity) - (value.selection[b.key] ?? Infinity));
  const move = (index: number, by: -1 | 1) => {
    change({ selection: moveRouteStop(value.selection, index, by) });
    requestAnimationFrame(() => {
      const row = document.getElementById(`${id}-stop-${index + by}`);
      (row?.querySelector<HTMLElement>(`[data-move="${by}"]`) ?? row?.querySelector<HTMLElement>("[data-move]"))?.focus();
    });
  };
  const reason = routeReason(value);
  const disabled = busy || blocked || model.readOnly;
  let departReason = model.departReason;
  if (departReason === undefined) departReason = model.savedDriverId ? null : "Assign a driver and save before departing.";
  const noStops = !model.stops?.length && E.blank({ title: "No stops ready for a route" }, undefined, E.act("Open orders", "primary", model.ordersHref));
  return <>
    {E.back("Deliveries", model.title, undefined, model.backHref)}
    {noStops && !model.saved ? noStops : <form className="flex flex-col gap-4" onSubmit={event => { event.preventDefault(); if (!disabled && !reason) onSave?.(); }}>
      {!!model.plannedRoutes?.length && <section>
        {E.ttl("Add to a planned route")}
        {model.plannedRoutes.map(route => <div key={route.href}>{E.nav(route.title, route.driver, "", undefined, route.href)}</div>)}
        {E.ttl("Or start a new route")}
      </section>}
      <fieldset disabled={disabled}><DatePicker label="Delivery date" value={value.date ?? ""} onChange={date => change({ date })} /></fieldset>

      {E.pick("Driver", value.driverId ?? "", (model.driverOptions ?? []).map(driver => ({ value: driver.id, label: driver.label })), { onChange: driverId => change({ driverId }), disabled, placeholder: "Not assigned", id: id + "-driver" })}
      {E.edit("Vehicle", value.vehicle ?? "", "text", undefined, { onChange: (nextValue: string) => change({ vehicle: nextValue }), id: id + "-vehicle", disabled })}
      {E.edit("Route name", value.name ?? "", "text", undefined, { onChange: (nextValue: string) => change({ name: nextValue }), id: id + "-name", disabled, placeholder: "Route A" })}
      {E.ttl("Stops")}
      {noStops}
      {rows.map((row, index) => {
        const selected = row.key in value.selection;
        const canMove = selected && !disabled && !row.locked;
        const up = canMove && index > 0 && !rows[index - 1].locked;
        const down = canMove && index + 1 < rows.length && rows[index + 1].key in value.selection && !rows[index + 1].locked;
        return <div key={row.key} id={`${id}-stop-${index}`} className="wrap-anywhere [&_[data-slot=item-description]]:line-clamp-none [&_[data-slot=item-title]]:line-clamp-none">{E.row(
          <label className="flex items-center gap-3 pointer-coarse:min-h-12"><input type="checkbox" className="size-4 shrink-0 accent-primary" aria-label={row.title} checked={selected} disabled={disabled || row.locked} onChange={event => change({ selection: toggleRouteStop(value.selection, row.key, event.target.checked) })} />{row.title}</label>,
          [selected && `Stop ${value.selection[row.key]}`, row.locked && "Delivered", row.detail].filter(Boolean).join(" · "),
          (up || down) && <span className="flex gap-1">
            {up && moveArrow(row.title, -1, () => move(index, -1))}
            {down && moveArrow(row.title, 1, () => move(index, 1))}
          </span>,
          row.warning && !selected ? "w" : "",
        )}</div>;
      })}
      <CommandFormMessage error={error} />
      {blocked && E.note("An earlier attempt may have gone through. Use Retry saved request before changing anything here.")}
      {!model.readOnly && E.pin(<>
        {E.submit("Save route plan", { submitting: busy, reason: blocked ? "Resolve the saved request first." : reason, variant: model.saved ? "outline" : "default" })}
        {model.saved && (model.confirmDepartureDate && !departReason && !model.edited && !blocked
          ? <ConfirmDeleteControl tone="irreversible" title="Depart route" busyLabel="Departing…"
            name={`This route is for ${formatDate(model.confirmDepartureDate)}.`} warning="Departing now locks the stops, date and driver."
            onDelete={onDepart} busy={busy} error={error} />
          : <Button type="button" disabled={disabled || Boolean(departReason) || model.edited} onClick={onDepart}>Depart route</Button>)}
      </>)}
      {model.readOnly ? E.note("Only Warehouse or Admin may change or depart this route.")
        : model.saved && (departReason ? E.note(departReason) : model.edited && E.note("Save the route plan before departing."))}
    </form>}
  </>;
}
