"use client";

import { useId } from "react";
import { binSourceOptions, hasPackagingMaterials, labelActual, materialQty, materialRowDetail, packagingCorrectionReady, sourceOfBin, unsourcedRequirements } from "@/lib/mgr/packaging-actuals";
import { materialSourceKey } from "@/lib/mgr/material-source";
import { toTicks } from "@/lib/mgr/quantity-input";
import { formatDate } from "@/lib/date-format";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldGroup } from "@/components/ui/field";
import type { PackagingActualDraft, PackagingClosePlan, PackagingLabelDecision, PackagingLabelPlan, PackagingMaterialRecord } from "@/lib/mgr/packaging-actuals";

/** The three numbers on a material row: the visible label is short, the accessible name keeps the material. */
const ACTUAL_FIELDS = [["used", "Used", "Used"], ["loss", "Lost", "Damaged / lost"], ["unused", "Unused", "Unused returned"]] as const;

/** Materials on Close packaging run and Correct material actuals: one row per source, then one row per planned
 *  material that has no source yet. A row with no material yet is titled "Extra source" and its Material pick
 *  comes first under the title. A row's Source pick is "Location · Bin", so one choice sets both ids. Remove sits
 *  on the row's right; the numbers and picks sit under its title, where they have the row's whole width.
 *  `restoring` is the correction, whose stock is counted after the earlier record is reversed. */
export function PackagingMaterialActuals({ plan, rows, locations, bins, disabled, restoring, onChange, onAdd, onRemove }: {
  plan: PackagingClosePlan; rows: PackagingActualDraft[]; locations: { id: string; name: string }[];
  bins: { id: string; location_id: string; name: string }[]; disabled?: boolean; restoring?: boolean;
  onChange?: (key: string, patch: Partial<PackagingActualDraft>) => void; onAdd?: (materialId?: string) => void; onRemove?: (key: string) => void;
}) {
  const sourceOptions = binSourceOptions(locations, bins);
  const unsourced = unsourcedRequirements(plan.planned, rows);
  return <>
    {E.ttl("Materials")}
    {E.info(`Prefilled quantities are suggestions. Nothing is recorded until you ${restoring ? "correct material actuals" : "close the run"}. Used plus lost comes off the source. Unused is an observation and adds no stock. Confirm zero for a planned material that was not used.`)}
    {!plan.planned.length && !rows.length ? E.info(plan.label ? "No other materials on this plan’s BOM." : "No materials on this plan’s BOM.") : null}
    {rows.map((row, index) => {
      const material = plan.materials.find(item => item.id === row.materialId);
      const requirement = plan.planned.find(item => item.materialId === row.materialId);
      // A later row of the same material numbers its controls ("Source 2 · 16oz can") so no two share a name.
      const ordinal = rows.slice(0, index).filter(item => item.materialId === row.materialId).length + 1;
      const first = ordinal === 1;
      const nth = first ? "" : ` ${ordinal}`;
      const source = plan.sources.find(item => materialSourceKey(item) === materialSourceKey(row));
      const name = material?.name ?? `source ${index + 1}`;
      const overdrawn = toTicks(Number(row.used)) + toTicks(Number(row.loss)) > toTicks(source?.qty ?? 0);
      const patch = (value: Partial<PackagingActualDraft>) => onChange?.(row.key, value);
      // A row with no material is titled "Extra source" and its Material pick leads the foot: inside the clamped
      // title (overflow hidden) the pick's focus ring was cut off.
      const materialPick = material ? null : E.pick(`Material ${index + 1}`, row.materialId, plan.materials.map(item => ({ value: item.id, label: item.name })), { hideLabel: true, placeholder: "Choose material", disabled, onChange: value => patch({ materialId: value, lotId: null }) });
      // One grid: the three numbers share a line on a phone with the picks under them; from md up the numbers and
      // picks share one line (five cells for a lot-tracked material, four otherwise).
      const foot = <>
        {materialPick ? <div className="md:max-w-xs">{materialPick}</div> : null}
        <div className="grid grid-cols-3 items-end gap-2 md:grid-cols-[repeat(3,minmax(0,7rem))_minmax(0,16rem)_minmax(0,12rem)]">
          {ACTUAL_FIELDS.map(([field, label, spoken]) => <div key={field}>
            {E.edit(label, row[field], "number", undefined, { compact: true, "aria-label": `${spoken}${nth} · ${name} (${material?.unit ?? "base units"})`, min: 0, step: material?.unit === "each" ? 1 : 0.0001, disabled, required: true, onChange: value => patch({ [field]: value }) })}
          </div>)}
          <div className="col-span-3 md:col-span-1">{E.pick(`Source${nth} · ${name}`, row.binId, sourceOptions, { hideLabel: true, placeholder: "Choose source", disabled, onChange: value => patch(sourceOfBin(bins, value)) })}</div>
          {material?.lotTracked ? <div className="col-span-3 md:col-span-1">{E.pick(`Lot${nth} · ${name}`, row.lotId ?? "", [{ value: "", label: "No lot · only all-zero actuals" }, ...plan.lots.filter(item => item.materialId === row.materialId).map(item => ({ value: item.id, label: item.code }))], { hideLabel: true, disabled, onChange: value => patch({ lotId: value || null }) })}</div> : null}
        </div>
        <p className="text-sm text-muted-foreground">{`${materialQty(source?.qty ?? 0)}${material ? ` ${material.unit}` : ""} available ${restoring ? "after reversal" : "at this source"}`}</p>
        {overdrawn ? E.note(restoring ? "Replacement use plus loss exceeds stock after reversal. Choose or split the source." : "Used plus loss exceeds this source’s current stock. Choose or split the source before closing.", "alert") : null}
      </>;
      const remove = <Button type="button" variant="ghost" size="sm" aria-label={`Remove source${nth} · ${name}`} disabled={disabled} onClick={() => onRemove?.(row.key)}>Remove</Button>;
      const short = first && (requirement?.short ?? 0) > 0;
      return <div key={row.key}>{E.row(material ? material.name : "Extra source", material ? materialRowDetail(requirement, first) : "Choose a material", remove, short || overdrawn ? "w" : "", undefined, foot)}</div>;
    })}
    {unsourced.map(requirement => <div key={requirement.materialId}>{E.row(requirement.name, `Planned ${materialQty(requirement.qty)} ${requirement.unit} · no source recorded`,
      <Button type="button" variant="ghost" size="sm" aria-label={`Add source · ${requirement.name}`} disabled={disabled} onClick={() => onAdd?.(requirement.materialId)}>Add source</Button>, "w")}</div>)}
    <Button type="button" variant="ghost" className="self-start" disabled={disabled} onClick={() => onAdd?.()}>Add material source</Button>
  </>;
}

/** A run's one label item is allocated by the server, never by a typed source or count. */
export function PackagingLabelActuals({ label, cansPackaged, decision, canReceive, disabled, onDecision }: {
  label: PackagingLabelPlan; cansPackaged: number; decision: PackagingLabelDecision; canReceive?: boolean; disabled?: boolean;
  onDecision?: (patch: Partial<PackagingLabelDecision>) => void;
}) {
  const id = useId();
  const { used, unused: left } = labelActual({ qty: label.onHand }, cansPackaged, "keep");
  const unrecorded = cansPackaged - used;
  const needsDefer = unrecorded > 0 && label.openLabelPo !== null;
  const otherRunsNeedLabels = left > 0 && (label.otherRunQty === null || label.otherRunQty > 0);
  const po = label.openLabelPo;
  return <FieldGroup>
    {E.ttl(`${label.name} labels`)}
    <FieldDescription id={`${id}-working`}>{`${materialQty(label.onHand)} on hand · ${materialQty(used)} used · about ${materialQty(left)} left`}</FieldDescription>
    {unrecorded > 0 ? <FieldDescription>{`Used ${materialQty(used)}, every label on hand. ${materialQty(unrecorded)} cans have no label recorded.`}</FieldDescription> : null}
    {label.onHand > 0 ? <>
      {E.chips(["Keep the rest", "Discard the rest"], decision.choice === undefined ? -1 : Number(decision.choice === "discard"), {
        label: `Leftover ${label.name} labels`, disabled, "aria-describedby": `${id}-working ${id}-help`,
        onChange: index => onDecision?.({ choice: index === 0 ? "keep" : "discard", confirmDiscard: false }),
      })}
      <FieldDescription id={`${id}-help`}>Keep if this beer will be canned again with the same label. Discard if it will not.</FieldDescription>
    </> : null}
    {otherRunsNeedLabels ? <>
      {E.info(label.otherRunQty === null
        ? `Label needs for other open runs are unknown. Discarding about ${materialQty(left)} left may leave those runs short.`
        : `Other open runs need ${materialQty(label.otherRunQty)} ${label.name} labels. Discarding about ${materialQty(left)} left may leave those runs short.`)}
      {decision.choice === "discard" ? E.row("Discard anyway", "Discard the remaining labels even though other open runs may need them.",
        E.sw(decision.confirmDiscard === true, "Discard anyway", checked => onDecision?.({ confirmDiscard: checked }), disabled)) : null}
    </> : null}
    {po ? E.info(<>{po.number} is not received.{canReceive ? <> {E.link(`Receive ${po.number}`, `/purchase-orders/${po.id}`)}</> : null}</>) : null}
    {needsDefer && po ? <>
      {E.row("Close without recording labels", "Record available stock now; defer only the labels still missing.",
        E.sw(decision.defer === true, "Close without recording labels", checked => onDecision?.({ defer: checked }), disabled, { "aria-describedby": `${id}-receipt-help` }))}
      <FieldDescription id={`${id}-receipt-help`}>{`Receiving ${po.number} later records these labels as used on this run.`}</FieldDescription>
    </> : null}
  </FieldGroup>;
}

/** `timeZone` is breweries.timezone: an original close's created_at prints as its day there. */
export function PackagingMaterialHistory({ records, timeZone }: { records: PackagingMaterialRecord[]; timeZone: string }) {
  return <>{E.ttl("Material record history")}{records.length ? records.map(record => <section key={record.id} className="flex flex-col gap-2">
    {E.fld(record.corrects_id ? "Correction" : "Original close", record.correction_reason ?? formatDate(record.created_at, timeZone))}
    {hasPackagingMaterials(record) ? <>
      <div className="hidden md:block">
        {E.tbl(["Planned material", "Quantity"], record.planned.map(row => [row.name, `${materialQty(row.qty)} ${row.unit}`]), ["l", "r"])}
        {E.tbl(["Material / source", "Used", "Lost", "Unused"], record.actuals.map(row => [`${row.material_name} · ${row.location_name} / ${row.bin_name} · ${row.lot_code ?? "untracked"} (${row.unit})`, materialQty(row.qty_used), materialQty(row.qty_loss), materialQty(row.qty_unused)]), ["l", "r", "r", "r"])}
      </div>
      <div className="flex flex-col gap-3 md:hidden">
        {record.planned.map(row => <div key={row.materialId} className="min-w-0 wrap-anywhere">{E.fld(`${row.name} · planned`, `${materialQty(row.qty)} ${row.unit}`)}</div>)}
        {record.actuals.map((row, index) => <section key={index} className="min-w-0 rounded-lg border p-3 wrap-anywhere">
          {E.ttl(row.material_name)}
          {E.fld("Source", `${row.location_name} / ${row.bin_name}`)}
          {E.fld("Lot", row.lot_code ?? "Untracked stock")}
          {E.fld("Used", `${materialQty(row.qty_used)} ${row.unit}`)}
          {E.fld("Damaged / lost", `${materialQty(row.qty_loss)} ${row.unit}`)}
          {E.fld("Unused returned", `${materialQty(row.qty_unused)} ${row.unit}`)}
        </section>)}
      </div>
    </> : E.info("No packaging materials.")}
  </section>) : E.info("This run closed before confirmed material records were available.")}</>;
}

export function PackagingMaterialCorrection({ plan, rows, locations, bins, reason, disabled, ready, retry, onReason, onChange, onAdd, onRemove, onSubmit, messages }: {
  plan: PackagingClosePlan; rows: PackagingActualDraft[]; locations: { id: string; name: string }[]; bins: { id: string; location_id: string; name: string }[];
  reason: string; disabled?: boolean; ready?: boolean; retry?: boolean; onReason?: (value: string) => void;
  onChange?: (key: string, patch: Partial<PackagingActualDraft>) => void; onAdd?: (materialId?: string) => void; onRemove?: (key: string) => void; onSubmit?: () => void; messages?: React.ReactNode;
}) {
  const maySubmit = ready ?? packagingCorrectionReady(reason, rows, plan);
  return <section className="flex flex-col gap-3">
    {E.ttl("Correct material actuals")}
    {E.info("Corrections preserve the original record, reverse its material movements and record replacements. Finished outputs and tank draw stay unchanged. Downstream stock use, a completed batch or a filed report prevents correction.")}
    {E.edit("Correction reason", reason, "text", undefined, { required: true, disabled, onChange: onReason })}
    <PackagingMaterialActuals plan={plan} rows={rows} locations={locations} bins={bins} disabled={disabled} restoring onChange={onChange} onAdd={onAdd} onRemove={onRemove} />
    {messages}
    <Button type="button" disabled={!maySubmit || (disabled && !retry)} onClick={onSubmit}>{retry ? "Retry unchanged correction" : "Correct material actuals"}</Button>
  </section>;
}
