// components/mgr/views/cellar-transfer.tsx — Cellar transfer sheet: From
// (an occupancy), To (a vessel), the planned or new batch an empty To tank may start (a new batch names the recipe it
// takes, splitRecipe), the day the beer moved,
// the barrels moving, the blend or transfer preview, and what happens to the beer left in the source. The form wraps it in cellar-transfer-form.tsx.
"use client";
import { useId, type ReactNode } from "react";
import { BRIGHT_ON, E, type PickEmpty } from "@/components/mgr/e";
import { Qty } from "@/components/mgr/qty";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import { brandPickOptions, nameWithAlias } from "@/lib/mgr/labels";
import { occupancyIdentity as identity, destinationChange, NEW_BATCH, remainderText, splitRecipe, transferDestinations, transferPreview, transferReason, type CellarTransferViewModel, type TransferFields } from "@/lib/mgr/cellar-transfer-view";

/** The To list's empty note when the source is the only vessel (#1481); see addVesselHref. */
const noOtherVessel = (href: string | null | undefined): PickEmpty => href === null
  ? { text: "No other vessel. Ask Admin to add one." }
  : { text: "No other vessel.", label: "Add a vessel", href };

/** The line under New batch's brand: the recipe split_batch will give the new batch, or that it gets none. */
const splitRecipeLine = (recipe: ReturnType<typeof splitRecipe>) => recipe
  ? `Recipe: ${recipe.title}${recipe.baseTitle ? `, starts from ${recipe.baseTitle}` : ""}.`
  : "No recipe: the new batch starts without one. Set it on the batch's page.";

export function CellarTransferFooter(props: { formId?: string; submitting?: boolean; disabled?: boolean; reason?: string | null }) {
  return <IrreversibleSubmit label="Record transfer" {...props} />;
}

export function CellarTransferView({ model, onChange, messages, footer, submitting = false }: {
  model: CellarTransferViewModel; onChange?: (patch: Partial<TransferFields>) => void;
  messages?: ReactNode; footer?: ReactNode; submitting?: boolean;
}) {
  const source = model.occupancies.find(o => o.occupancy_id === model.fromId);
  const destinations = transferDestinations(model);
  const target = destinations.find(v => v.id === model.toId);
  const occupied = model.occupancies.find(o => o.vessel_id === target?.id);
  const preview = transferPreview(source?.bbl, model.volume, model.loss);
  const held = transferPreview(source?.bbl, model.volume, "").remainder;
  const earlier = model.on < model.today;
  const allLost = preview.remainder === 0 && preview.loss > 0;
  const keeping = preview.remainder === model.keepBbl;
  const fromHelp = useId();
  const toHelp = useId();
  const batchHelp = useId();
  const restId = useId();
  const targetVolume = Number(((occupied?.bbl ?? 0) + preview.moving).toFixed(8));
  /** The batch this transfer starts, as the preview names it; only an empty destination can start one. */
  const newBrand = model.brands.find(b => b.id === model.newBrandId);
  const starting = occupied ? undefined : model.toBatchId === NEW_BATCH
    ? newBrand && `a new ${nameWithAlias(newBrand)} batch`
    : model.plannedBatches.find(b => b.id === model.toBatchId)?.label;
  return <>
    <fieldset disabled={submitting} className="flex flex-col gap-3">
      {E.pick("From", model.fromId, [{ value: "", label: "Source occupancy" }, ...(model.occupancies.map(o => ({ value: o.occupancy_id, label: (o.vessel_name ?? "Unnamed vessel") + " · " + (identity(o)) + " · " + o.bbl + " bbl" })))], { onChange: onChange ? fromId => onChange({ fromId, loss: "", keepBbl: null }) : undefined, required: true, "aria-describedby": fromHelp, description: <FieldDescription id={fromHelp}>The tank the beer leaves.</FieldDescription> })}
      {E.pick("To", model.toId, [{ value: "", label: "Destination vessel" }, ...destinations.map(v => { const o = model.occupancies.find(o => o.vessel_id === v.id); return { value: v.id, label: v.name + " · " + (o ? `${identity(o)} · ${o.bbl} / ${v.capacity_bbl} bbl` : "empty") }; })], { onChange: onChange ? (nextValue: string) => onChange?.(destinationChange(model, nextValue)) : undefined, required: true, "aria-describedby": toHelp, description: <FieldDescription id={toHelp}>The tank the beer goes into. One that already holds beer is a blend.</FieldDescription>, empty: noOtherVessel(model.addVesselHref) })}
      {target && !occupied && (model.plannedBatches.length > 0 || model.brands.length > 0) && E.pick("Split into another batch", model.toBatchId, [{ value: "", label: "No, keep this beer in its batch" }, ...model.plannedBatches.map(b => ({ value: b.id, label: b.label })), ...(model.brands.length ? [{ value: NEW_BATCH, label: "A new batch" }] : [])], { onChange: onChange ? (nextValue: string) => onChange?.({ toBatchId: nextValue }) : undefined, "aria-describedby": batchHelp, description: <FieldDescription id={batchHelp}>The beer moved becomes that batch.</FieldDescription> })}
      {target && !occupied && model.toBatchId === NEW_BATCH && E.pick("New batch's brand", model.newBrandId, brandPickOptions(model.brands, { value: "", label: "Brand" }), { onChange: onChange ? (nextValue: string) => onChange?.({ newBrandId: nextValue }) : undefined, required: true, description: model.newBrandId ? <FieldDescription>{splitRecipeLine(splitRecipe(model.newBrandId, model.recipes))}</FieldDescription> : undefined })}
      {E.edit("Transferred on", model.on, "date", undefined, { onChange: onChange ? on => onChange({ on, loss: "", keepBbl: null }) : undefined, max: model.today, required: true })}
      <Qty label="Barrels moving" value={model.volume} unit="bbl" onChange={onChange ? volume => onChange({ volume, loss: "", keepBbl: null }) : undefined} />
      {source && target && preview.valid && E.info(`${occupied ? "Blend" : "Transfer"} preview: ${target.name} ${occupied?.bbl ?? 0} + ${preview.moving} = ${targetVolume} / ${target.capacity_bbl} bbl${occupied ? ` · keeps ${identity(occupied) || "its existing batch identity"}` : starting ? ` · starts ${starting}` : " · opens a new occupancy"}.`)}
      {source && E.fld(`Remainder in ${source.vessel_name ?? "source"}`, remainderText(source, preview.remainder))}
      {source && preview.valid && held !== undefined && held > 0 && <Field>
        <FieldLabel id={restId}>What happens to the remainder</FieldLabel>
        <ToggleGroup type="single" size="sm" className="flex-wrap justify-start" aria-labelledby={restId}
          value={allLost ? "loss" : keeping ? "hold" : ""}
          onValueChange={value => {
            if (value === "loss") onChange?.({ loss: String(held), keepBbl: null });
            if (value === "hold") onChange?.(allLost ? { loss: "", keepBbl: held } : { keepBbl: preview.remainder });
          }}>
          <ToggleGroupItem value="hold" className={BRIGHT_ON}>Leave in {source.vessel_name ?? "source"}</ToggleGroupItem>
          <ToggleGroupItem value="loss" disabled={earlier} className={BRIGHT_ON}>Record as loss</ToggleGroupItem>
        </ToggleGroup>
        {earlier && <FieldDescription>For an earlier transfer, leave the beer in the tank first. Then choose Record remaining loss from the Transfer menu.</FieldDescription>}
      </Field>}
      {!earlier && E.edit("Loss (bbl) · optional", model.loss, "number", undefined, { onChange: onChange ? loss => onChange({ loss, keepBbl: null }) : undefined, min: "0", step: "any" })}
    </fieldset>
    {messages}
    {footer !== undefined ? footer : E.pin(<CellarTransferFooter submitting={submitting} reason={transferReason(model)} />)}
  </>;
}
