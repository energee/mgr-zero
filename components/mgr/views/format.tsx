"use client";

import { useId, useState, type FormEventHandler, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CommandFormFooter } from "@/components/mgr/command-form";
import { SIZE_LABEL } from "@/lib/mgr/keg-labels";
import { sentenceCase } from "@/lib/mgr/labels";
import { E } from "@/components/mgr/e";
import { FormatRowsView, type FormatRow } from "@/components/mgr/views/format-rows";
import { VolumeField } from "@/components/mgr/volume-field";
import { type formatControls, formatSizing, type FormatViewModel } from "@/lib/mgr/format-view";
import { validFormatRows } from "@/lib/format-edit-rules";

type Controls = Partial<ReturnType<typeof formatControls>>;
const NO_ROWS: FormatRow[] = [{ id: "", qty: "1" }];

function FormatSelect({ label, value, options, onChange }: { label: string; value: string; options: string[]; onChange?: (value: string) => void }) {
  const choices = options.map(option => ({ value: option, label: SIZE_LABEL[option] ?? (option === "custom" ? "Custom size" : sentenceCase(option)) }));
  return E.pick(label, value, choices, { onChange, displayValue: choices.find(option => option.value === value)?.label });
}

export function FormatView({ model, createAction, controls = {}, messages, footer, onSubmit, materials, contents, editing = false, canCompose = !editing, componentOptions = [], componentRows = NO_ROWS, onComponentRowsChange = () => {}, deleteAction, formId, nameError, canSetPalletFit = false }: {
  model: FormatViewModel;
  /** Admin only: the advisory Pallet fit field. */
  canSetPalletFit?: boolean;
  /** Live: the name is taken, by another format or the save's refusal. Opens the name field. */
  nameError?: string;
  createAction?: ReactNode;
  controls?: Controls;
  messages?: ReactNode;
  /** The save verb beside deleteAction under the body; null leaves the row out (the live form pins FormatFooter as its dialog's footer). */
  footer?: ReactNode;
  onSubmit?: FormEventHandler<HTMLFormElement>;
  materials?: ReactNode;
  contents?: ReactNode;
  editing?: boolean;
  canCompose?: boolean;
  componentOptions?: { id: string; name: string }[];
  componentRows?: FormatRow[];
  onComponentRowsChange?: (rows: FormatRow[]) => void;
  deleteAction?: ReactNode;
  formId?: string;
}) {
  const generatedFormId = useId();
  const id = formId ?? generatedFormId;
  const [bomRows, setBomRows] = useState<FormatRow[]>(() => model.bom.map(line => ({ id: line.material, qty: line.qty, onBreak: line.onBreak === "consumed" ? "consumed" : "return_to_stock" })));
  const [confirmClear, setConfirmClear] = useState(false);
  const sizing = formatSizing(model);
  const keg = model.packageType === "keg";
  return <>
    {createAction}
    <form id={id} onSubmit={onSubmit ?? (event => event.preventDefault())} className="flex flex-col gap-4">
      <FormatSelect label="Container" value={model.packageType} options={model.packageOptions} onChange={controls.packageType} />
      {model.composed ? E.fld("Total beer volume", "Calculated from package contents") : <>
        {keg && <FormatSelect label="Keg size" value={model.kegSize} options={model.kegSizeOptions} onChange={controls.kegSize} />}
        {(!keg || model.kegSize === "custom") && <div className="flex flex-col gap-4">
          <VolumeField label={keg ? "Custom keg volume" : "Size of one container"} value={model.volumeValue} units={model.volumeUnits} on={model.volumeUnitIndex} onValueChange={controls.volumeValue} onUnitChange={controls.volumeUnit} />
          {!keg && E.edit("Containers per package", model.unitsPerCase, "number", undefined, { onChange: controls.unitsPerCase, min: 1, step: 1, required: true, "aria-label": "Containers per package" })}
        </div>}
        {sizing.valid && <div className="py-3" aria-live="polite"><p className="text-xs text-muted-foreground">Beer per package</p><p className="text-lg font-medium tabular-nums">{sizing.volumeLabel}</p></div>}
      </>}
      <details open={model.name || model.composed || nameError ? true : undefined}>
        <summary className="cursor-pointer text-sm font-medium">{model.composed ? "Format name · required" : model.name ? "Rename" : "Rename · optional"}</summary>
        <div className="pt-3">{E.edit("Format name", model.name, "text", undefined, { onChange: controls.name, required: model.composed, placeholder: sizing.valid ? sizing.name : "Name this format", "aria-label": "Format name", id: `${id}-name`, error: nameError })}</div>
      </details>
      {!model.name && sizing.valid && <p className="text-sm text-muted-foreground">Saves as <strong className="font-medium text-foreground">{sizing.name}</strong></p>}
      {canCompose && <details className="pt-3"><summary className="cursor-pointer text-sm font-medium">Build from other packages</summary><label className="mt-3 flex items-center gap-2 text-sm">{E.sw(model.composed, "Calculate volume from smaller packages", controls.composed)}Calculate volume from smaller packages.</label></details>}
      {model.composed && !editing && <section className="flex flex-col gap-3 pt-3" aria-label="Package contents">
        <h3 className="text-sm font-medium">Package contents</h3>
        <FormatRowsView kind="components" rows={componentRows} options={componentOptions} valid={validFormatRows(componentRows, componentOptions.map(o => o.id), false)} onChange={onComponentRowsChange} confirmClear={false} onConfirmClear={() => {}} />
        <p className="text-xs text-muted-foreground">Choose packages with their own volume; packages already built from contents cannot be nested. Create format saves the format and its contents together. Volume is derived from the saved contents.</p>
      </section>}
      {canSetPalletFit && <div className="flex flex-col gap-1">
        {E.edit("Pallet fit", model.palletFit, "number", undefined, { onChange: controls.palletFit, min: 1, step: 1, id: `${id}-pallet-fit`, "aria-describedby": `${id}-pallet-fit-help` })}
        <p id={`${id}-pallet-fit-help`} className="text-xs text-muted-foreground">How many of this package fill one layer or pallet the way you load. Leave blank to skip. Advisory only.</p>
      </div>}
      {canSetPalletFit && model.packageType === "keg" && <div className="flex flex-col gap-1">
        {E.edit("Fit when mixed", model.palletFitMixed, "number", undefined, { onChange: controls.palletFitMixed, min: 1, step: 1, id: `${id}-pallet-fit-mixed`, "aria-describedby": `${id}-pallet-fit-mixed-help` })}
        <p id={`${id}-pallet-fit-mixed-help`} className="text-xs text-muted-foreground">How many fill a layer shared with another keg size, such as 6 half kegs beside sixtels. Leave blank to use the pallet fit.</p>
      </div>}
      {canSetPalletFit && <div className="flex flex-col gap-1">
        {E.edit("Packaging weight (lb)", model.packagingLb, "number", undefined, { onChange: controls.packagingLb, min: 0, step: 0.1, id: `${id}-packaging-lb`, "aria-describedby": `${id}-packaging-lb-help` })}
        <p id={`${id}-packaging-lb-help`} className="text-xs text-muted-foreground">What the empty package adds: a keg shell, or the cans and cardboard. {model.beerLb ? `The beer in it weighs about ${model.beerLb} lb. ` : ""}The portal adds the two for the weight of a pallet.</p>
      </div>}
      {canSetPalletFit && <div className="flex flex-col gap-1">
        {E.edit("Height (in)", model.heightIn, "number", undefined, { onChange: controls.heightIn, min: 0, step: 0.1, id: `${id}-height-in`, "aria-describedby": `${id}-height-in-help` })}
        <p id={`${id}-height-in-help`} className="text-xs text-muted-foreground">How tall one keg stands, or one case sits in a layer. The portal stacks layers up to your pallet height. Leave blank to count no height.</p>
      </div>}
      {editing && <p className="text-xs text-muted-foreground">Shared by every SKU using this format. Sizing changes affect future calculations and open plans; recorded movement volumes stay unchanged.</p>}
      {sizing.error && E.info(sizing.error, "alert")}
      {messages}
    </form>
    {model.composed && contents}
    <details className="pt-3">
      <summary className="cursor-pointer text-sm font-medium">Packaging materials · optional</summary>
      <div className="mt-3 flex flex-col gap-3 text-sm">
        {materials !== undefined ? materials : model.bom.length ? <><FormatRowsView kind="bom" rows={bomRows} options={model.bom.map(line => ({ id: line.material, name: line.material }))} valid={validFormatRows(bomRows, model.bom.map(line => line.material), confirmClear)} onChange={setBomRows} confirmClear={confirmClear} onConfirmClear={setConfirmClear} />{E.btn("Save materials")}</> : <p className="text-muted-foreground">Save the format first, then add trays, labels, or other materials here. Materials are optional.</p>}
      </div>
    </details>
    {footer !== null && <FormatFooter deleteAction={deleteAction} save={footer ?? <Button type="submit" form={id}>Save format</Button>} />}
  </>;
}

/** Delete and Save, right-aligned. */
export function FormatFooter({ deleteAction, save }: { deleteAction?: ReactNode; save: ReactNode }) {
  return <CommandFormFooter className="flex-row justify-end">{deleteAction}{save}</CommandFormFooter>;
}
