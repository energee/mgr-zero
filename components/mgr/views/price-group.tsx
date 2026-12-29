// GroupForm edits the name, position and optional cost ceiling. Each package has a UPC editor. Confirm both pour removal and group deletion.
"use client";
import { Fragment, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { priceGroupFieldErrors, type PriceGroupViewModel } from "@/lib/mgr/price-group-view";
import { useTouchedLines } from "@/lib/mgr/touched-lines";
import { ConfirmDeleteControl, DeleteSection } from "./confirm-delete";

export type { PriceGroupViewModel };

type ConfirmProps = { busy?: boolean; error?: string | null; onDelete?: () => Promise<boolean> };

/** Confirm, then delete one pour (delete_format) from its price group. */
export function RemovePourControl({ pour, group, ...rest }: ConfirmProps & { pour: string; group: string }) {
  return <ConfirmDeleteControl title={`Remove ${pour}`} triggerLabel="Remove" size="sm" busyLabel="Removing…" {...rest}
    name={<>Remove the <strong>{pour}</strong> pour from {group}?</>}
    warning="Refused while its price cells are filled, or while a Square mapping, menu line or recorded sale uses it." />;
}

/** Confirm, then delete the price group (delete_price_group). */
export function DeletePriceGroupControl({ group, ...rest }: ConfirmProps & { group: string }) {
  return <ConfirmDeleteControl title={`Delete ${group}`} triggerLabel="Delete" {...rest}
    name={<>Delete the <strong>{group}</strong> price group? This cannot be undone.</>}
    warning="A group a brand sits on, a pour belongs to, or a cell is filled for cannot be deleted." />;
}

type Controls = Partial<Record<"name" | "position" | "costCeiling", (value: string) => void>>;

export function PriceGroupView({ model, controls = {}, readOnly = false, validationAttempted = false, back, messages, footer, remove, addPour, renderPour, renderBarcode, nameError }: {
  model: PriceGroupViewModel; controls?: Controls; readOnly?: boolean; validationAttempted?: boolean; back?: ReactNode; messages?: ReactNode; footer?: ReactNode; remove?: ReactNode; addPour?: ReactNode;
  /** Live: the save's refusal of the name, such as a duplicate. */
  nameError?: string;
  renderPour?: (pour: { id: string; name: string; ounces: string }) => ReactNode;
  /** Live: the row's edit control for one format's UPC. */
  renderBarcode?: (barcode: { formatId: string; format: string; upc: string }) => ReactNode;
}) {
  const touched = useTouchedLines(validationAttempted);
  const errors = readOnly ? {} : priceGroupFieldErrors(model);
  return (
    <>
      {back !== undefined ? back : E.back("Price groups", model.name, undefined, model.backHref)}
      {readOnly ? <>
        {E.fld("Group name", model.name)}
        {E.fld("Position", model.position)}
        {E.fld("Cost ceiling ($/bbl)", model.costCeilingInput ? `$${model.costCeilingInput}` : "none")}
      </> : <>
      {E.edit("Group name", model.name, "text", undefined, { id: "price-group-name", onChange: controls.name, required: true, error: nameError })}
      {/* list_price_groups orders by position (gaps kept), and suggestPriceGroup reads ceilings in that order. */}
      {E.edit("Position", model.position, "number", undefined, { id: "price-group-position", onChange: controls.position, onBlur: () => touched.touch(0), error: (!controls.position || touched.shown(0)) ? errors.position : undefined, min: 1, step: 1, required: true, help: "This group’s row in the price grid: lower numbers sit higher." })}
      {E.edit("Cost ceiling ($/bbl) · optional", model.costCeilingInput, "number", undefined, { id: "price-group-ceiling", onChange: controls.costCeiling, onBlur: () => touched.touch(1), error: (!controls.costCeiling || touched.shown(1)) ? errors.costCeiling : undefined, min: 0, max: 21474836.47, step: "any", help: "A brand’s page suggests the first group, from the top row down, whose ceiling is at or above the brand’s recipe cost." })}
      </>}
      {model.previousCeilingLabel && model.previousCeiling
        ? E.fld(model.previousCeilingLabel, model.previousCeiling)
        : null}
      {model.prices !== undefined ? E.fld("Prices", model.prices) : null}
      {model.pours && (
        <>
          {E.ttl("Pours")}
          {model.pours.length === 0
            ? E.polite("No pours yet. Every beer on the group uses the sizes you add.")
            : model.pours.map((pour) => (
              <Fragment key={pour.id}>
                {E.row(pour.name, `${pour.ounces} oz`, readOnly ? null : renderPour ? renderPour(pour) : <div className="flex gap-2">{E.btn("Edit pour", "g")}<RemovePourControl pour={pour.name} group={model.name} /></div>)}
              </Fragment>
            ))}
          {addPour}
        </>
      )}
      {model.barcodes && (
        <>
          {E.ttl("Barcodes", undefined, E.help("Every SKU on this group scans as the group's code for its format, unless the SKU has its own. Kegs usually have none.", "About Barcodes"))}
          {model.barcodes.map((b) => (
            <Fragment key={b.formatId}>
              {renderBarcode ? renderBarcode(b) : E.fld(`UPC · ${b.format}`, b.upc || "none")}
            </Fragment>
          ))}
        </>
      )}
      {messages}
      {footer}
      {remove && <DeleteSection title="Delete price group" rule="Only a group with no brands, prices or pours can be deleted.">{remove}</DeleteSection>}
    </>
  );
}
