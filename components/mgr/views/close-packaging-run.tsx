"use client";

// components/mgr/views/close-packaging-run.tsx — Close packaging run.
// The page supplies the action for the run's current state.
import type { ReactNode } from "react";
import { PlanCancelled } from "./plan-actions";
import { E } from "@/components/mgr/e";
import { formatDate } from "@/lib/date-format";
import { PackagingMaterialActuals } from "./packaging-materials";
import { IrreversibleSubmit } from "@/components/mgr/irreversible-submit";
import type { PackagingActualDraft } from "@/lib/mgr/packaging-actuals";
import { packagingCloseReason, type PackagingCloseFieldsModel, type ClosePackagingRunViewModel } from "@/lib/mgr/close-packaging-run-view";
import { packageQtyError } from "@/lib/mgr/schedule-packaging-run-view";

export function ClosePackagingRunView({
  model,
  action,
  planActions,
}: {
  model: ClosePackagingRunViewModel;
  action?: ReactNode;
  planActions?: ReactNode;
}) {
  const header = <>
    {E.back(model.backTo ?? "Packaging", <span className="flex flex-wrap items-center gap-2">{model.title}{E.status(model.state)}</span>, undefined, model.backHref)}
    {model.plannedOn !== undefined ? E.fld(model.cancelled ? "Cancelled" : "Planned", formatDate(model.plannedOn)) : null}
    {model.source !== undefined ? E.fld("Source", model.source) : null}
    {model.plannedOutputs ? <>
      {E.ttl("Planned outputs")}
      <div className="hidden md:block">{E.tbl(["SKU", "Planned units", "Recorded units"], model.plannedOutputs, ["l", "r", "r"])}</div>
      <div className="flex flex-col gap-3 md:hidden">{model.plannedOutputs.map(([name, planned, recorded], index) => <section key={index} className="min-w-0 rounded-lg border p-3 wrap-anywhere">
        {E.ttl(name)}
        {E.fld("Planned units", planned)}
        {E.fld("Recorded units", recorded)}
      </section>)}</div>
    </> : null}
  </>;
  return (
    <>
      {header}
      {model.cancelled ? <PlanCancelled /> : <>
        {planActions}
        {action}
      </>}
    </>
  );
}

/** Close packaging run's fields and verb. The verb says why it is withheld (packagingCloseReason); a retry of the
 *  unchanged close needs no reason, since its saved request is resent as it was. Choosing a location fills its only bin.
 *  The live form re-reads the material plan when the verb is pressed, so there is no separate review button (#1508).
 *  Each output is one row with its actual on the right; the run's other fields share a two-column grid when the
 *  form is wide enough, and the materials follow as one row per source (PackagingMaterialActuals).
 *  `addable` are the beer's packages this run did not plan; picking one adds its row at once. */
export function PackagingCloseFields({ model, disabled, retry, addable = [], onAddPackage, onField, onOutput, onActual, onAdd, onRemove, onSubmit, messages }: {
  model: PackagingCloseFieldsModel; disabled?: boolean; retry?: boolean;
  onField?: (field: "bblDrawn" | "lotCode" | "packagedOn" | "bestBy" | "locationId" | "binId", value: string) => void;
  addable?: { value: string; label: string }[]; onAddPackage?: (skuId: string) => void;
  onOutput?: (id: string, value: string) => void; onActual?: (key: string, patch: Partial<PackagingActualDraft>) => void;
  onAdd?: (materialId?: string) => void; onRemove?: (key: string) => void; onSubmit?: () => void; messages?: ReactNode;
}) {
  const reason = retry ? null : packagingCloseReason(model);
  return <div className="@container flex min-w-0 flex-col gap-3">
    {E.ttl("Outputs")}
    {model.outputs.map(row => <div key={row.id}>{E.row(row.name, `${row.planned.toLocaleString("en-US")} planned · ${row.recorded === null ? "not recorded" : `${row.recorded.toLocaleString("en-US")} recorded`}`,
      E.edit("Actual units to record", row.qty, "number", undefined, { id: `close-output-${row.id}`, "aria-label": `Actual units to record · ${row.name}`, hideLabel: true, min: 0, step: row.whole ? 1 : "any", disabled, required: true, error: packageQtyError(row.qty, row.whole), onChange: value => onOutput?.(row.id, value) }))}</div>)}
    {addable.length ? <div className="md:max-w-xs">{E.pick("Add package", "", addable, { hideLabel: true, placeholder: "Add package", disabled, onChange: onAddPackage })}</div> : null}
    <div className="grid gap-4 @min-[24rem]:grid-cols-2">
      {E.edit("Barrels drawn", model.bblDrawn, "number", undefined, { min: 0, step: "any", disabled, required: true, onChange: value => onField?.("bblDrawn", value) })}
      {E.edit("Lot code", model.lotCode, "text", undefined, { disabled, required: true, onChange: value => onField?.("lotCode", value) })}
      {E.edit("Packaged on", model.packagedOn, "date", undefined, { disabled, required: true, onChange: value => onField?.("packagedOn", value) })}
      {E.edit("Best by · optional", model.bestBy, "date", undefined, { disabled, onChange: value => onField?.("bestBy", value) })}
      {E.pick("Finished goods location", model.locationId, model.locations.map(row => ({ value: row.id, label: row.name })), { disabled, required: true, onChange: value => onField?.("locationId", value) })}
      {E.pick("Finished goods bin", model.binId, model.bins.filter(row => row.location_id === model.locationId).map(row => ({ value: row.id, label: row.name })), { disabled, required: true, onChange: value => onField?.("binId", value) })}
    </div>
    <PackagingMaterialActuals plan={model.plan} rows={model.actuals} locations={model.locations} bins={model.bins} disabled={disabled} onChange={onActual} onAdd={onAdd} onRemove={onRemove} />
    {messages}
    {E.pin(<IrreversibleSubmit label={retry ? "Retry unchanged close" : "Close packaging run"} type="button" reason={reason} disabled={disabled && !retry} onClick={onSubmit} />)}
  </div>;
}
