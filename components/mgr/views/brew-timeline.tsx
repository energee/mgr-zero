// components/mgr/views/brew-timeline.tsx — a batch's Brew day tab as a
// timeline in process order: Mash → Lauter → Boil → Whirlpool → Knockout. Each
// stage heads with its recipe target and holds its ingredients (one tap
// confirms a row as pulled; Edit opens the same packs + loose field Prep uses)
// and its process readings; Edit also picks a source when stock is given.
// Knockout includes the tank's optional first gravity reading.
// On a phone the stages fold so one is open at a time, each heading
// saying how many of its ingredients are confirmed and whether any is short of
// plan; from md up all show. Confirm
// all confirms every row at once; Record brew day stays in reach at the foot of
// a phone (BrewFooter), and Change plan is folded below. What happens after
// knockout (CellarPlan) follows the stages, for reading only. The live batch page
// mounts it for a planned batch; ./brew-day.tsx still draws recorded and
// cancelled batches (history, corrections, brew turns). Planned water additions
// are rows like any ingredient (waterAdditionRows); only one whose unit cannot
// become its material's base unit is listed under Mash as a reminder, recorded
// with Correct turn after the brew. A row is green only once confirmed at plan
// or above with a source within stock (timelineTone).
"use client";
import { Fragment, useId, useState, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { IrreversibleSubmit, stopEnterSubmit } from "@/components/mgr/irreversible-submit";
import { DatePicker } from "@/components/mgr/date-picker";
import { FieldGroup } from "@/components/ui/field";
import { Icon } from "@/components/mgr/icon";
import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { UNSCALED_WATER, anyPulled, confirmAll, currentStage, knockoutReady, pullDetail, pulledQty, rowChoices, rowTitle, stageProgress, timelineReason, timelineStages, timelineTone, type BrewIngredient, type BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";
import { INGREDIENTS_PENDING, knockoutBblError, processErrors, vesselOptions } from "@/lib/mgr/brew-day-view";
import { gravityPlaceholder, gravityUnitShort, INVALID_GRAVITY, parseGravity } from "@/lib/mgr/gravity-unit";
import { packs } from "@/lib/mgr/pack-qty";
import { toTicks } from "@/lib/mgr/quantity-input";
import { processFields } from "./brew-day";
import { BrewFooter, BrewTabs, CellarPlan, ChangePlanFold, DetailParts, PackQuantity, PlannedLine, REFUSAL, SourceActions, SourcePick } from "./brew-prep";

const processLabel = Object.fromEntries(processFields) as Record<string, string>;

/** Closed stages show on desk anyway: the fold is a phone affordance. */
const STAGE = "@container group/stage min-w-0 rounded border p-3 md:[&::details-content]:[content-visibility:visible] md:[&::details-content]:block";

const PROCESS_GRID = "grid min-w-0 grid-cols-2 gap-3 @min-[44rem]:grid-cols-4 @min-[44rem]:gap-x-6";

/** On a phone a row's Edit and Confirm take their own full-width line under the detail, at a 44px glove-friendly height. */
const ROW_ACTIONS = "max-md:[&_[data-slot=item-actions]]:basis-full";
const ACTION = "max-md:h-11 max-md:flex-1";

/** planActions (reschedule / cancel) is folded at the foot (ChangePlanFold), outside the record form, so its own fields
 *  never submit Record brew day. tabHrefs are the live page's tab links (see BrewTabs). brand is the batch's brand pick
 *  and recipe, under the planned line and outside the record form. */
export function BrewTimelineView({ model, busy = false, disabled = false, error, onChange, onRecord, planActions, brand, tabHrefs }: {
  model: BrewTimelineViewModel; busy?: boolean; disabled?: boolean; error?: string | null; planActions?: ReactNode; brand?: ReactNode; tabHrefs?: Record<string, string>;
  onChange?: (patch: Partial<BrewTimelineViewModel>) => void;
  onRecord?: () => void;
}) {
  const id = useId(), [draft, setDraft] = useState(model), [editing, setEditing] = useState<string | null>(null);
  const value = onChange ? model : draft;
  const locked = busy || disabled;
  const change = (patch: Partial<BrewTimelineViewModel>) => { setDraft({ ...value, ...patch }); onChange?.(patch); };
  const patchRow = (key: string, patch: Partial<BrewIngredient>) => change({ ingredients: value.ingredients.map(row => row.key === key ? { ...row, ...patch } : row), confirmEmpty: false });
  const vessel = value.vessels.find(item => item.id === value.vesselId);
  const open = currentStage(value), reason = timelineReason(value);
  const errors = processErrors(value.process);
  const { text, unit } = value.startingGravity;
  const reading = (key: string) => <Fragment key={key}>{E.edit(processLabel[key], value.process[key] ?? "", "number", undefined, { id: `${id}-${key}`, error: errors[key], disabled: locked, step: key.endsWith("Minutes") ? "1" : "any", onChange: next => change({ process: { ...value.process, [key]: next } }) })}</Fragment>;
  const ingredient = (row: BrewIngredient) => {
    const choices = rowChoices(row, value.ingredients, value.sources ?? []), name = rowTitle(row, value.ingredients);
    const pulled = pulledQty(row);
    return <div key={row.key} className={ROW_ACTIONS}>
      {E.row(name, <DetailParts text={!row.lineId && toTicks(pulled) === toTicks(row.plan) ? pullDetail(row) : `pulled ${packs(pulled, row.packSize, row.unit)} · ${pullDetail(row)}`} />,
        <div className="flex items-center gap-1 max-md:w-full">
          <Button type="button" size="sm" variant="ghost" className={ACTION} aria-label={`Edit ${name}`} aria-expanded={editing === row.key} disabled={locked} onClick={() => setEditing(editing === row.key ? null : row.key)}>Edit</Button>
          <Button type="button" size="sm" variant={row.confirmed ? "secondary" : "outline"} className={ACTION} aria-pressed={Boolean(row.confirmed)} aria-label={`${name} pulled`} disabled={locked} onClick={() => patchRow(row.key, { confirmed: !row.confirmed })}>{row.confirmed ? "Pulled" : "Confirm"}</Button>
        </div>,
        timelineTone(row, value.sources, value.ingredients), undefined,
        editing === row.key ? <div className="flex flex-col gap-2">
          <PackQuantity row={{ ...row, name }} disabled={locked} onChange={patch => patchRow(row.key, patch)} />
          {choices.length > 0 && <SourcePick row={row} choices={choices} disabled={locked} onChange={source => patchRow(row.key, { source })} />}
          <SourceActions row={row} rows={value.ingredients} sources={value.sources} disabled={locked} onChange={ingredients => change({ ingredients, confirmEmpty: false })} />
        </div> : undefined)}
    </div>;
  };
  return <>
    {E.back("Batches", model.title, undefined, model.backHref)}
    <BrewTabs on={1} hrefs={tabHrefs} />
    <PlannedLine planned={model.planned} note={model.note} />
    {model.unscaledWater && E.note(UNSCALED_WATER)}
    {brand}
    <form className="flex flex-col gap-4" onKeyDown={stopEnterSubmit} onSubmit={event => { event.preventDefault(); if (!locked && !reason) onRecord?.(); }}>
      <fieldset disabled={locked}><label className="flex items-center gap-2">{E.sw(Boolean(value.ingredientsPending), "Ingredients pending", ingredientsPending => { change({ ingredientsPending, confirmEmpty: false }); setEditing(null); })}Ingredients pending</label></fieldset>
      {value.ingredientsPending && E.polite(INGREDIENTS_PENDING)}
      {!value.ingredientsPending && value.ingredients.some(row => !row.confirmed) && <div className="self-start">{E.act("Confirm all", "success", undefined, () => change({ ingredients: confirmAll(value.ingredients), confirmEmpty: false }), locked)}</div>}
      {timelineStages(value).map(stage => <details key={stage.stage} name={id + "-stage"} open={stage.stage === open || undefined} className={STAGE}>
        <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-x-2 md:cursor-auto md:list-none">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <Icon icon={ArrowDown01Icon} className="-rotate-90 self-center group-open/stage:rotate-0 md:hidden" />
            <span className="font-medium">{stage.label}</span>
            {!value.ingredientsPending && stageProgress(stage.ingredients) && <span className="text-xs text-muted-foreground">{stageProgress(stage.ingredients)}</span>}
          </span>
          {value.targets[stage.stage] && <span className="text-sm text-muted-foreground">{value.targets[stage.stage]}</span>}
        </summary>
        <div className="mt-2 flex flex-col gap-3">
          {!value.ingredientsPending && stage.ingredients.map(ingredient)}
          {!value.ingredientsPending && stage.stage === "mash" && (value.waterAdditions ?? []).map((row, index) => <Fragment key={index}>{E.fld(row.materialName, `${row.qty} ${row.unit} planned · add with Correct turn after recording`)}</Fragment>)}
          {stage.stage === "knockout" ? <>
            <FieldGroup className={PROCESS_GRID}>
              {E.pick("Vessel", value.vesselId, vesselOptions(value.vessels), { onChange: vesselId => change({ vesselId }), disabled: locked, required: true, placeholder: "Choose vessel", id: id + "-vessel" })}
              {E.edit("Knockout barrels", value.initialBbl, "number", undefined, { onChange: initialBbl => change({ initialBbl }), id: id + "-bbl", error: knockoutBblError(value.initialBbl), disabled: locked, required: true, min: "0", step: "any" })}
              <fieldset disabled={locked}><DatePicker label="Brewed on" value={value.brewedOn} max={value.today} onChange={brewedOn => change({ brewedOn })} /></fieldset>
              {stage.process.map(reading)}
            </FieldGroup>
            {E.edit(`Starting gravity (${gravityUnitShort(unit)}) · optional`, text, "text", undefined, {
              id: id + "-gravity", disabled: locked, inputMode: unit === "sg" ? "decimal" : undefined, placeholder: gravityPlaceholder(unit),
              onChange: text => change({ startingGravity: { text, unit } }),
              error: parseGravity(text, unit) === INVALID_GRAVITY ? `Enter a gravity like ${gravityPlaceholder(unit)} or leave it blank.` : undefined,
              help: "Saves the tank’s first reading for ABV and attenuation.",
            })}
            {knockoutReady(value)
              ? E.tape([[<>Knockout {value.initialBbl} bbl {E.arrow()} {vessel?.name}</>, "loss baseline"]])
              : E.fld("Knockout baseline", "Shows once the vessel, barrels and brew date can be recorded")}
          </> : stage.process.length > 0 && <div className="md:max-w-2xl">{stage.stage === "whirlpool"
            ? <FieldGroup className={PROCESS_GRID}>{stage.process.map(reading)}</FieldGroup>
            : E.cols(...stage.process.map(reading))}</div>}
        </div>
      </details>)}
      <section className="rounded border p-3"><CellarPlan rows={value.later} /></section>
      {!value.ingredientsPending && !anyPulled(value) && <fieldset disabled={locked}><label className="flex items-center gap-2">{E.sw(Boolean(value.confirmEmpty), "Confirm no ingredients used", confirmEmpty => change({ confirmEmpty }))}Confirm no ingredients used</label></fieldset>}
      <BrewFooter>
        <div className={REFUSAL}><CommandFormMessage error={error} /></div>
        <IrreversibleSubmit label="Record brew day" reason={reason} submitting={busy} disabled={locked} busy="Recording…" />
      </BrewFooter>
    </form>
    <ChangePlanFold open={value.overdue}>{planActions}</ChangePlanFold>
  </>;
}
