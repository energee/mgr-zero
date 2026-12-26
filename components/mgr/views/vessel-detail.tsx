"use client";
import { useId, useState, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { FieldGroup } from "@/components/ui/field";
import { vesselCapacityError, type VesselDetailViewModel } from "@/lib/mgr/vessel-detail-view";
import { BatchAdditions } from "./batch-additions";
import { ReadingHistory } from "./reading-history";
import { ConfirmDeleteControl, DeleteSection } from "./confirm-delete";
import { VESSEL_CAPACITY_MIN, VESSEL_CAPACITY_MAX } from "@/lib/vessel-capacity";

/** Confirm, then delete one vessel (delete_vessel); one with batch history is retired instead. */
export function RemoveVesselControl({ vessel, ...rest }: { vessel: string; busy?: boolean; error?: string | null; onDelete?: () => Promise<boolean> }) {
  return <ConfirmDeleteControl title="Delete vessel" {...rest}
    name={<>Delete <strong>{vessel}</strong>?</>}
    warning="A vessel that has held beer is retired instead: it leaves the cellar and its batch history stays." />;
}

/** The editable vessel facts under their heading. `fold` closes them behind that heading until it is selected. */
function Facts({ fold, children }: { fold: boolean; children: ReactNode }) {
  return fold
    ? <details className="mt-3"><summary className="cursor-pointer"><h2 className="inline text-base font-semibold">Vessel facts</h2></summary><div className="mt-3 flex flex-col gap-4">{children}</div></details>
    : <>{E.group("Vessel facts")}{children}</>;
}

/** `editable` is false for a brewer: the vessel facts read as text, with no Save or Delete (vessels are admin-managed).
 *  A model with no `readings` is Add vessel: nothing has happened in it yet, so only the facts are drawn.
 *  A saved vessel leads with its beer and readings, so an admin's facts form is folded under Vessel facts.
 *  `reason` (vesselReason) says what Save vessel still needs. The latest observation and Today-owned due state
 *  lead into Add reading; then the batch's additions, the reading history and cellar work. */
export function VesselDetailView({ model, onName, onType, onCapacity, messages, submitting = false, reason, editable = true, remove, footer, actions }: {
  model: VesselDetailViewModel; onName?: (value: string) => void; onType?: (value: string) => void; onCapacity?: (value: string) => void;
  messages?: ReactNode; submitting?: boolean; reason?: string | null; editable?: boolean; remove?: ReactNode; footer?: ReactNode; actions?: ReactNode;
}) {
  const capacityId = useId();
  const last = model.readings?.history.find(row => !row.voided);
  // A drawn fixture (no onCapacity) shows its capacity error at once; a live one waits until the field is left.
  const [showCapacityError, setShowCapacityError] = useState(!onCapacity);
  return <>
    {E.back("Cellar", model.title, undefined, model.backHref)}
    {model.retired && E.info("Retired: out of the cellar and takes no new beer. Its batch history stays.")}
    {model.readings && <>
      {model.occupancy ? E.nav(model.occupancy.title, model.occupancy.detail, model.occupancy.warning ? "w" : "", undefined, model.occupancy.href) : E.blank("Empty")}
      {model.occupancy && <>
        {E.ttl("Fermentation")}
        {model.readingOverdueSince ? E.note(`Reading overdue since ${model.readingOverdueSince}`, "alert") : model.readingOverdueSince === null ? E.polite("No reading overdue.") : null}
        {last ? <>
          {E.fld("Last reading", last.title)}
          {E.row(last.detail, undefined, last.action ?? last.who)}
        </> : E.polite("No readings yet.")}
        {model.readingHref && E.btn("Add reading", "p", model.readingHref)}
      </>}
      {model.additions && <BatchAdditions additions={model.additions} />}
      {model.startedFrom && E.polite(<>Any earlier additions are on {E.link(model.startedFrom.label, model.startedFrom.href)}.</>)}
      {model.readings.history.length ? <ReadingHistory rows={model.readings.history} /> : !model.occupancy ? E.blank("No readings yet") : null}
      {actions && <>{E.group("Cellar work")}{actions}</>}
    </>}
    {editable ? <Facts fold={Boolean(model.readings)}>
      <FieldGroup>
        {E.edit("Name", model.name, "text", undefined, { onChange: onName, disabled: submitting, required: true })}
        {E.pick("Type", model.type, (model.typeOptions.map(type => ({ value: type, label: type }))), { onChange: onType, disabled: submitting })}
        {E.edit("Capacity (bbl)", model.capacity, "number", undefined, {
          onChange: onCapacity, onBlur: () => setShowCapacityError(true), disabled: submitting, required: true, min: String(VESSEL_CAPACITY_MIN), max: String(VESSEL_CAPACITY_MAX), step: String(VESSEL_CAPACITY_MIN),
          id: capacityId, error: showCapacityError ? vesselCapacityError(model.capacity) : undefined,
        })}
      </FieldGroup>
      {messages}
      {footer !== undefined ? footer : E.pin(E.submit("Save vessel", { submitting, reason }))}
      {remove && <DeleteSection title="Delete vessel" rule="A vessel that has held beer is retired instead, and its batch history stays.">{remove}</DeleteSection>}
    </Facts> : <>
      {E.group("Vessel facts")}
      {E.fld("Name", model.name)}
      {E.fld("Type", model.type)}
      {E.fld("Capacity (bbl)", model.capacity)}
    </>}
  </>;
}
