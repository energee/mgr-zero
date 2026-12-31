// The scheduling form supplies callbacks, errors and the submit action.
"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { E } from "@/components/mgr/e";
import { packageQtyError, scheduleRunReason, type SchedulePackagingRunViewModel } from "@/lib/mgr/schedule-packaging-run-view";

export type SchedulePackagingRunControls = Partial<Record<"plannedOn" | "brand" | "source", (value: string) => void>> & {
  qty?: (key: string, value: string) => void;
};

export function SchedulePackagingRunView({ model, controls = {}, messages, footer, catalogHref, editing = false }: {
  model: SchedulePackagingRunViewModel; controls?: SchedulePackagingRunControls; messages?: ReactNode; footer?: ReactNode; catalogHref?: string | null; editing?: boolean;
}) {
  const { qty } = controls;
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  return <>
    {!editing ? E.edit("Planned date", model.plannedOn, "date", undefined, { onChange: controls.plannedOn, required: Boolean(controls.plannedOn) }) : null}
    {!editing && model.dateWarning ? E.note(model.dateWarning) : null}
    {E.ttl("Source")}
    {editing ? E.fld("Brand", model.brandOptions.find(option => option.value === model.brandId)?.label) : E.pick("Brand", model.brandId, model.brandOptions, { id: "schedule-run-brand", onChange: controls.brand, placeholder: "Brand", required: Boolean(controls.brand), empty: catalogHref === null
      ? { text: "No brands yet. An admin or sales member can add a brand in Catalog." }
      : { text: "No brands yet.", label: "Add a brand in Catalog", href: catalogHref } })}
    {E.pick(editing && !model.sourceOptions.some(option => option.value === "") ? "Source tank" : "Source tank · optional", model.occupancyId, model.sourceOptions, { id: "schedule-run-source", onChange: controls.source, displayValue: model.source || undefined, empty: { text: "No occupied tanks yet. Leave the source blank and pick it before starting the run." } })}
    {model.sourceUnavailable ? E.note(model.sourceUnavailable) : null}
    {model.sourceDetail ? E.fld("In the tank", model.sourceDetail) : null}
    {model.alreadyPlanned?.map((load, i) => <div key={i}>{E.fld("Already planned", load)}</div>)}
    {E.ttl("Planned outputs")}
    {model.outputs.length
      ? model.outputs.map((row) => <div key={row.key}>{E.row(row.title, row.detail, <>
        {E.edit(`${row.title} quantity`, row.qty, "number", undefined, {
          id: `schedule-output-${row.key}`, hideLabel: true,
          onChange: qty ? (value) => qty(row.key, value) : undefined,
          onBlur: () => setTouched(previous => ({ ...previous, [row.key]: true })),
          min: 0, step: row.whole ? 1 : "any", required: false,
          error: touched[row.key] ? packageQtyError(row.qty, row.whole) : undefined,
        })}
        {row.listed === undefined ? null : E.sw(row.listed, "On the wholesale list")}
      </>)}</div>)
      : E.polite(model.brandId ? <>This brand has no packages switched on. {catalogHref === null
        ? "An admin or sales member can add a package in Catalog."
        : <Link className="underline" href={catalogHref ?? "#"}>Add a package in Catalog</Link>}</> : "Pick a brand to plan its packages.")}
    {model.leftInSource ? E.fld(model.leftLabel, model.leftInSource) : null}
    {model.sourceWarning ? E.note(model.sourceWarning) : null}
    {E.ttl("Materials")}
    {model.materials ? E.tbl(["Material", "Planned", "On hand", "Short"], model.materials, ["l", "r", "r", "r"]) : E.polite(model.materialsMessage ?? "Choose planned outputs to preview materials.")}
    {model.warning ? E.note(model.warning) : null}
    {messages}
    {footer !== undefined ? footer : E.submit("Save run plan", { reason: scheduleRunReason(model) })}
  </>;
}
