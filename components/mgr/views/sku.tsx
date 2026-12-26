// components/mgr/views/sku.tsx — SKU sheet drawing, shared by sku-form.tsx (create), SkuEditForm (edit) and pour-form.tsx (a pour, locked). The live forms
// pass `controls` to take the fields over; everything visible is drawn here.
// A field's help is behind its ⓘ; only what a change does to orders already placed is written out (#1518).
"use client";

import type { ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { FieldDescription } from "@/components/ui/field";
import { RegistryInput } from "@/components/mgr/views/registry-fields";
import { batchShareError, pourOuncesError, type SkuViewModel } from "@/lib/mgr/sku-view";
import { useTouchedLines } from "@/lib/mgr/touched-lines";
import { upcError } from "@/lib/mgr/upc";

// Field slots for useTouchedLines: an error shows once its live field is left.
const UPC = 0;
const SHARE = 1;

type Controls = {
  pourName?: (value: string) => void;
  ounces?: (value: string) => void;
  format?: (value: string) => void;
  active?: (value: boolean) => void;
  portalFromStock?: (value: boolean) => void;
  upc?: (value: string) => void;
  batchSharePercent?: (value: string) => void;
  kegPool?: (value: string) => void;
};

export function SkuView({
  model,
  controls = {},
  /** A SKU already in use cannot change format; create another SKU instead. */
  locked,
  /** `null` drops the row: live create has no active flag, a new SKU is active. */
  activeRow,
  /** Live create adds its optional Name here. */
  fields,
  messages,
  footer,
}: {
  model: SkuViewModel;
  controls?: Controls;
  locked?: boolean;
  activeRow?: ReactNode;
  fields?: ReactNode;
  messages?: ReactNode;
  footer?: ReactNode;
}) {
  // New SKU is packaged; a pour is created and edited on its price group (PourForm, locked).
  const kind = model.kind ?? "packaged";
  const touched = useTouchedLines(!controls.upc);
  return (
    <>
      {locked ? E.fld("Type", kind === "poured" ? "Pour" : "Packaged") : null}
      {kind === "poured" ? <PourFields model={model} controls={controls} /> : <>
      {locked
        ? E.fld("Format", model.format, E.help(model.volumeInfo, "About Format"))
        : E.pick("Format", model.format, model.formatOptions.map((name) => ({ value: name, label: name })), { id: "sku-format", onChange: controls.format, help: model.volumeInfo })}
      {activeRow !== undefined
        ? activeRow
        : E.row("Active", "available to price and sell",
          E.sw(model.active, "Active", controls.active))}
      {/* Portal stock offer; a release still offers the SKU when this is off. Not on New SKU (on by default). */}
      {locked ? E.row("Orderable from stock", "portal buyers can order it from packaged stock",
        E.sw(model.portalFromStock, "Orderable from stock", controls.portalFromStock)) : null}
      {fields}
      {E.edit("UPC · optional", model.upc, "text", undefined, { id: "sku-upc", onChange: controls.upc, onBlur: () => touched.touch(UPC), error: touched.shown(UPC) ? upcError(model.upc) : undefined })}
      {model.showKegPool ? E.pick("Keg pool", model.kegPool ?? "", model.kegPoolOptions ?? [{ value: "", label: "None" }], { id: "sku-keg-pool", onChange: controls.kegPool, help: "Wholesale orders charge this pool's deposit per keg; None charges no deposit.",
        ...(locked ? { "aria-describedby": "sku-keg-pool-change", description: <FieldDescription id="sku-keg-pool-change">Orders not yet shipped use the new pool; deposits on submitted orders stay.</FieldDescription> } : {}) }) : null}
      {/* A new SKU has no share yet: the field appears on Edit SKU. */}
      {model.batchSharePercent !== undefined ? E.edit("Batch package share (%)", model.batchSharePercent, "number", undefined, { id: "sku-batch-share", help: "All of a brand's SKU shares together may not exceed 100%. Clear it to stop projecting packaging materials for this SKU.", onChange: controls.batchSharePercent, onBlur: () => touched.touch(SHARE), error: touched.shown(SHARE) ? batchShareError(model.batchSharePercent) : undefined, min: 0, max: 100, step: "any" }) : null}
      </>}
      {messages}
      {footer !== undefined ? footer : E.btn("Save SKU")}
    </>
  );
}

/** The serving-size field's useTouchedLines slot. */
const OUNCES = 0;

/** A pour's serving size and optional name. Its own component, so the touched
 *  state lives with the pour fields alone. The serving-size error waits until
 *  the field is left. */
function PourFields({ model, controls }: { model: SkuViewModel; controls: Controls }) {
  const touched = useTouchedLines(!controls.ounces);
  const ouncesError = touched.shown(OUNCES) ? pourOuncesError(model.ounces ?? "") : undefined;
  return <>
    {E.edit("Serving size · oz", model.ounces ?? "", "text", undefined, { id: "pour-ounces", onChange: controls.ounces, onBlur: () => touched.touch(OUNCES), error: ouncesError, inputMode: "decimal", required: Boolean(controls.ounces), help: "Drawn from a keg. Glasses are not held as inventory." })}
    <details open={model.pourName ? true : undefined}><summary className="cursor-pointer text-sm font-medium">Rename · optional</summary><div className="pt-3"><RegistryInput label="Name" value={model.pourName ?? ""} onChange={controls.pourName} placeholder={Number(model.ounces) > 0 ? `${Number(model.ounces)} oz pour` : "Pint"} /></div></details>
  </>;
}
