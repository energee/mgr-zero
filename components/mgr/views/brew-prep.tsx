// components/mgr/views/brew-prep.tsx — a batch's Prep tab: the brew-day pull
// list, drawn in the order Pick sheet's format (./pick.tsx). Lines start at plan
// in whole packs plus loose base units; the brewer touches only exceptions.
// Also exports the batch's Prep / Brew day tab bar, the packs + loose field and
// the exact-source pick that the Brew day timeline (./brew-timeline.tsx) reuses
// for its Edit, and the after-knockout list (CellarPlan) that the timeline and
// the recorded plan sheet (./brew-day.tsx) draw too.
"use client";
import { Fragment, useId, useState, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { TabBar } from "@/components/mgr/qty";
import { Button } from "@/components/ui/button";
import { addSource, canAddSource, CHANGE_PLAN_ID, UNSCALED_WATER, isShort, needsSource, noStockNote, prepReason, pullDetail, pullTone, rowChoices, rowTitle, showsPacks, type sourceChoices, type BrewDayStage, type BrewIngredient, type BrewPrepViewModel } from "@/lib/mgr/brew-prep-view";
import { vesselOptions, type BrewMaterialSource } from "@/lib/mgr/brew-day-view";
import { materialSourceKey } from "@/lib/mgr/material-source";
import { sentenceCase } from "@/lib/mgr/labels";
import { cn } from "@/lib/utils";

/** Batch detail tabs use the page’s `?tab=` links. */
export function BrewTabs({ on, hrefs }: { on: 0 | 1; hrefs?: Record<string, string> }) {
  return <TabBar names={["Prep", "Brew day"]} on={on} cls="w-fit" hrefs={hrefs} label="Batch step" />;
}

/** Pulled packs (decimals allowed) × pack size, plus loose base units from a partly used bag. A material with no pack
 *  size has one field in its base unit, named by that unit; a line under one pack (showsPacks) has only the loose field.
 *  Each stepper's −/+ names its item. `id` goes on the first field drawn, which Short focuses. */
export function PackQuantity({ row, onChange, disabled = false, id }: { row: BrewIngredient; onChange: (patch: Partial<Pick<BrewIngredient, "packs" | "loose">>) => void; disabled?: boolean; id?: string }) {
  const unit = (text: string) => <span className="text-sm text-muted-foreground">{text}</span>;
  const packsField = E.edit(`${row.name} ${row.packSize === 1 ? row.unit : "packs"}`, row.packs, "number", undefined, { onChange: packs => onChange({ packs }), min: "0", step: "any", disabled, hideLabel: true, id });
  const looseField = (fieldId?: string) => E.edit(`${row.name} loose ${row.unit}`, row.loose, "number", undefined, { onChange: loose => onChange({ loose }), min: "0", step: "any", disabled, hideLabel: true, id: fieldId });
  let fields: ReactNode;
  if (row.packSize === 1) fields = <>{packsField}{unit(row.unit)}</>;
  else if (showsPacks(row)) fields = <>{packsField}{unit(`× ${row.packSize} ${row.unit}`)}{unit("+")}{looseField()}{unit(row.unit)}</>;
  else fields = <>{looseField(id)}{unit(row.unit)}</>;
  // A Field spans its column; here the fields sit inline with their units.
  return <div className="flex flex-wrap items-center gap-2 [&>[data-slot=field]]:w-fit">{fields}</div>;
}

/** A line's detail with each " · " part kept whole, so a lot code like PIL-2410 never breaks at its hyphen. */
export function DetailParts({ text }: { text: string }) {
  return <>{text.split(" · ").map((part, index) => <Fragment key={index}>{index > 0 && " · "}<span className="whitespace-nowrap">{part}</span></Fragment>)}</>;
}

/** Wraps a refusal inside BrewFooter: its own line above the verbs on desk, and no gap in the bar while there is none. */
export const REFUSAL = "empty:hidden md:basis-full";

/** A tab's verbs (and Confirm order's): stuck to the bottom of the phone's scroll so they stay in reach on a long list;
 *  on desk, right-aligned just after the content. A refusal goes in here, wrapped in REFUSAL, or a phone never shows it. The negative margins reach the page column's padding (app-shell's p-4). */
export function BrewFooter({ children }: { children: ReactNode }) {
  return <div className="sticky -bottom-4 z-10 -mx-4 flex flex-col gap-2 border-t bg-background px-4 py-3 md:static md:mx-0 md:flex-row md:flex-wrap md:items-center md:justify-end md:border-0 md:bg-transparent md:p-0">{children}</div>;
}

/** The verbs of an unsaved change: stuck to the bottom of the page's or sheet's scroll at every width, so they are in
 *  reach wherever the change was made. The negative offsets reach the page column's padding (app-shell: p-4, md:py-6,
 *  and md:px-8 as --page-bleed) or, where --page-bleed is unset, the sheet's (record-sheet: px-4, md:px-6 md:pb-6).
 *  On paper it stays in its place, where it covers nothing. A phone with a home indicator pads the sheet further; the shadow covers that strip. --bar is the surface under it, the page or the sheet, as on the brand page's bar. */
export function SaveBar({ children }: { children: ReactNode }) {
  return <div className="sticky -bottom-4 z-10 -mx-4 flex flex-col gap-2 border-t bg-(--bar) px-4 py-3 shadow-[0_2rem_0_var(--bar)] [--bar:var(--background)] in-data-[slot=sheet-content]:[--bar:var(--popover)] md:-bottom-6 md:-mx-[var(--page-bleed,1.5rem)] md:flex-row md:items-end md:justify-end md:gap-4 md:px-[var(--page-bleed,1.5rem)] print:static">{children}</div>;
}

/** What happens after knockout: the rows cellarPlanRows made, on Prep, Brew day and the recorded plan sheet, under
 *  "Later, in cellar"; a batch started from a transfer, which has no brew day before it, titles it "Cellar plan". */
export function CellarPlan({ rows, title = "Later, in cellar" }: { rows: [string, string][]; title?: string }) {
  return <>
    {E.ttl(title)}
    {rows.map(([label, detail], index) => <Fragment key={index}>{E.fld(label, <DetailParts text={detail} />)}</Fragment>)}
  </>;
}

/** Reschedule and Cancel plan (planActions), folded at the foot of both tabs so the day's work comes first. Callers draw
 *  it outside their form, so its date field never submits Done pulling or Record brew day. An overdue plan's fold starts
 *  open, and its CHANGE_PLAN_ID anchor is where the Batches row lands, so clearing a stale plan is one tap away (#1582). */
export function ChangePlanFold({ children, open }: { children?: ReactNode; open?: boolean }) {
  if (!children) return null;
  return <details id={CHANGE_PLAN_ID} open={open} className="scroll-m-20 rounded border p-3"><summary className="cursor-pointer text-sm font-medium">Reschedule or cancel</summary><div className="mt-2">{children}</div></details>;
}

/** The planned barrels and date, then the note, as one line under the tabs; nothing when neither is set. */
export function PlannedLine({ planned, note }: { planned?: string; note?: string }) {
  const text = [planned, note].filter(Boolean).join(" · ");
  return text ? E.fld("Planned", text) : null;
}

/** On desk each pull line is one row: name and detail, then its fields at the right (Item wraps them under on a phone). */
const DESK_LINE = "md:[&_[data-slot=item]]:flex-nowrap md:[&_[data-slot=item-footer]]:basis-auto md:[&_[data-slot=item-footer]]:shrink-0 md:[&_[data-slot=item-footer]]:justify-end";

/** A line's exact-source pick among its material's stock (sourceChoices); the caller draws it only when there are choices. */
export function SourcePick({ row, choices, onChange, disabled = false }: {
  row: BrewIngredient; choices: ReturnType<typeof sourceChoices>; onChange: (source: BrewIngredient["source"]) => void; disabled?: boolean;
}) {
  return <div className="min-w-0 max-w-full [&_[data-slot=field]]:min-w-0 [&_[data-slot=field]]:max-w-full [&_[data-slot=select-trigger]]:w-full [&_[data-slot=select-trigger]]:min-w-0 [&_[data-slot=select-trigger]]:max-w-full [&_[data-slot=select-value]]:truncate">
    {E.pick("Source", row.source ? materialSourceKey(row.source) : "", choices, { onChange: key => onChange(choices.find(choice => choice.value === key)?.source ?? null), disabled, placeholder: "Choose exact source" })}
  </div>;
}

/** A row's source verbs, on both tabs: Add another source under a line whose other lots or bins can still give, and
 *  Remove on a row it added (#2731). `onChange` takes the whole changed list. */
export function SourceActions({ row, rows, sources, onChange, disabled = false }: {
  row: BrewIngredient; rows: BrewIngredient[]; sources?: BrewMaterialSource[]; onChange: (rows: BrewIngredient[]) => void; disabled?: boolean;
}) {
  return <>
    {row.lineId && <Button type="button" size="sm" variant="ghost" className="w-fit" aria-label={`Remove ${rowTitle(row, rows)}`} disabled={disabled} onClick={() => onChange(rows.filter(other => other.key !== row.key))}>Remove</Button>}
    {canAddSource(row, rows, sources) && <Button type="button" size="sm" variant="ghost" className="w-fit" aria-label={`Add another source for ${row.name}`} disabled={disabled} onClick={() => onChange(addSource(row, rows))}>Add another source</Button>}
  </>;
}

/** Short and Choose lot act in place: Short moves to the line's first amount field to enter what was pulled (Pick's Short
 *  opens the same amount entry); Choose lot opens the line's source pick when `sources` holds stock of its material.
 *  A material with no stock gets no Choose lot: one note above the list (noStockNote) names them all. Done pulling is withheld with prepReason beside it; while a line needs
 *  a source, tapping the reason scrolls to the first one and focuses its amount field, as Weekly count's does (#1508). */
export function BrewPrepView({ model, onChange, onPrint, onSave, messages, planActions, brand, submitting = false, tabHrefs }: {
  model: BrewPrepViewModel;
  /** The batch's brand pick and recipe, under the planned line and outside the pull form. */
  brand?: ReactNode;
  onChange?: (patch: Partial<BrewPrepViewModel>) => void;
  onPrint?: () => void;
  /** Done pulling submits the pull form. */
  onSave?: () => void;
  /** Reschedule / cancel, folded at the foot (ChangePlanFold), outside the pull form. */
  planActions?: ReactNode;
  messages?: ReactNode;
  submitting?: boolean;
  tabHrefs?: Record<string, string>;
}) {
  const id = useId(), [draft, setDraft] = useState(model), [choosing, setChoosing] = useState<string | null>(null);
  const value = onChange ? model : draft;
  const change = (patch: Partial<BrewPrepViewModel>) => { setDraft({ ...value, ...patch }); onChange?.(patch); };
  const patchLine = (key: string, patch: Partial<BrewIngredient>) => change({ ingredients: value.ingredients.map(row => row.key === key ? { ...row, ...patch } : row) });
  const byStage = (stage: string) => value.ingredients.filter(row => row.stage === stage);
  const waterByStage = (stage: string) => (value.waterAdditions ?? []).filter(row => (row.stage === "kettle" ? "boil" : row.stage) === stage);
  const reason = prepReason(value), noStock = noStockNote(value), unsourced = value.ingredients.find(needsSource);
  const lineId = (key: string) => `${id}-${key}-line`, qtyId = (key: string) => `${id}-${key}-qty`;
  const reasonTap = reason && unsourced
    ? <button type="button" className="text-left underline underline-offset-2" onClick={() => { document.getElementById(lineId(unsourced.key))?.scrollIntoView({ block: "center" }); document.getElementById(qtyId(unsourced.key))?.focus({ preventScroll: true }); }}>{reason}</button>
    : reason;
  return <>
    {E.back("Batches", model.title, undefined, model.backHref)}
    <BrewTabs on={0} hrefs={tabHrefs} />
    <PlannedLine planned={model.planned} note={model.note} />
    {model.unscaledWater && E.note(UNSCALED_WATER)}
    {brand}
    <form className="contents" onSubmit={event => { event.preventDefault(); if (!submitting && !reason) onSave?.(); }}>
      <div className="md:max-w-sm">{E.pick("Vessel", value.vesselId, vesselOptions(value.vessels), { onChange: vesselId => change({ vesselId }), placeholder: "Choose vessel" })}</div>
      {noStock && E.note(noStock)}
      <div>
        {["mash", "sparge", "boil", "whirlpool"].filter(stage => byStage(stage).length || waterByStage(stage).length).map(stage => <Fragment key={stage}>
          {E.ttl(sentenceCase(stage))}
          {byStage(stage).map(row => {
            const choices = rowChoices(row, value.ingredients, value.sources ?? []), name = rowTitle(row, value.ingredients), fieldId = qtyId(row.key);
            return <div key={row.key} id={lineId(row.key)} className={cn(choosing !== row.key && DESK_LINE, "min-w-0 [&_[data-slot=item-footer]]:min-w-0 [&_[data-slot=item-footer]]:max-w-full [&_[data-slot=item-description]]:line-clamp-none [&_[data-slot=item-description]]:wrap-anywhere")}>
              {E.row(name, <DetailParts text={pullDetail(row)} />, "", pullTone(row, value.ingredients, value.sources), undefined, <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                <PackQuantity row={{ ...row, name }} id={fieldId} onChange={patch => patchLine(row.key, patch)} disabled={submitting} />
                {isShort(row, value.ingredients) && <Button type="button" size="sm" variant="outline" onClick={() => document.getElementById(fieldId)?.focus()}>Short</Button>}
                {choosing === row.key
                  ? <div className="w-full min-w-0 max-w-full"><SourcePick row={row} choices={choices} disabled={submitting} onChange={source => patchLine(row.key, { source })} /></div>
                  : !row.source && (value.sources === undefined || choices.length > 0) && E.submit("Choose lot", { type: "button", size: "sm", variant: "outline", disabled: submitting, onClick: choices.length ? () => setChoosing(row.key) : undefined })}
                <SourceActions row={row} rows={value.ingredients} sources={value.sources} disabled={submitting} onChange={ingredients => change({ ingredients })} />
              </div>)}
            </div>;
          })}
          {waterByStage(stage).map(row => <Fragment key={row.id}>{E.fld(row.materialName, `${row.qty} ${row.unit} planned`)}</Fragment>)}
        </Fragment>)}
      </div>
      <CellarPlan rows={model.later} />
      <BrewFooter>
        <div className={REFUSAL}>{messages}</div>
        <Button type="button" variant="outline" onClick={onPrint}>Print pull list</Button>
        {E.submit("Done pulling", { reason: reasonTap, submitting })}
      </BrewFooter>
    </form>
    <ChangePlanFold open={value.overdue}>{planActions}</ChangePlanFold>
  </>;
}
