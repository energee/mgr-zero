"use client";
import { Fragment, useId, useState, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { formatDate } from "@/lib/date-format";
import { recipeTitle, sentenceCase } from "@/lib/mgr/labels";
import { bblExact, formatVolume } from "@/lib/volume";
import { runNo } from "@/lib/mgr/doc-no";
import { packagedBbl } from "@/lib/mgr/packaging-runs-view";
import { PACKAGING_STATE, packagingPhase } from "@/lib/mgr/production-workflow";
import { RecordTable } from "./record-table";
import { Button } from "@/components/ui/button";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { DatePicker } from "@/components/mgr/date-picker";
import { brewCorrectionModel, brewDayLines, brewTurnModel, currentBrewRecords, showsTurnKnockout, brewSourceKey, canRecordBrewDay, knockoutBblError, knockoutNeeds, processErrors, vesselOptions, type BatchLossHistory, type BrewActualDraft, type BrewDayViewModel, type BrewPlan } from "@/lib/mgr/brew-day-view";

import { actualQty, turnLine } from "@/lib/mgr/brew-day-view";
import { brewTargets, cellarPlanRows, sourceChoices } from "@/lib/mgr/brew-prep-view";
import { perBblDisplay, type IngredientStage } from "@/lib/mgr/recipe-process-view";
import { submitReason } from "@/lib/mgr/submit-reason";
import { CellarPlan } from "./brew-prep";
import { INGREDIENT_STAGE_OPTIONS } from "./ingredient";

/** record_brew_day process keys and their labels; the Brew day timeline (./brew-timeline) regroups them by stage. */
export const processFields = [["preBoilBbl", "Pre-boil barrels"], ["boilMinutes", "Boil minutes"], ["whirlpoolMinutes", "Whirlpool minutes"], ["whirlpoolTempF", "Whirlpool °F"], ["whirlpoolRestMinutes", "Whirlpool rest minutes"], ["knockoutTempF", "Knockout °F"], ["mashWaterGal", "Mash water gallons"], ["spargeWaterGal", "Sparge water gallons"], ["targetMashPh", "Mash pH"]] as const;

import { PlanCancelled } from "./plan-actions";

function LossHistory({ baselineBbl, losses }: BatchLossHistory) {
  const rows = [];
  let lost = 0;
  for (const loss of losses) {
    lost += loss.bbl;
    const yieldPct = baselineBbl > 0 ? `${Math.round((baselineBbl - lost) * 1000 / baselineBbl) / 10}%` : "Unavailable";
    const type = loss.kind === "completion" ? "Completion · batch-wide" : "Transfer";
    const original = loss.originalBbl !== undefined && loss.originalBbl !== loss.bbl ? ` (was ${bblExact(loss.originalBbl, 8)})` : "";
    rows.push({ key: loss.id, cells: [formatDate(loss.on), loss.vesselName, type, bblExact(loss.bbl, 8) + original, yieldPct] });
  }
  return <>
    {E.ttl("Loss history")}
    {!rows.length ? E.polite("No losses recorded.") : <>
      {E.polite(`Yield is the share of the adjusted batch volume (${bblExact(baselineBbl, 8)}) left after each loss, including beer already packaged.`)}
      <RecordTable headers={["Date", "Tank", "Type", "Lost", "Cumulative yield"]} align={["l", "l", "l", "r", "r"]} sortable={false} rows={rows} />
    </>}
  </>;
}

function PackagingHistory({ runs }: { runs: NonNullable<BrewDayViewModel["packagingRuns"]> }) {
  return <>
    {E.ttl("Packaging history")}
    {!runs.length ? E.polite("No packaging runs yet.") : <RecordTable
      headers={["Run", "Date", "Status", "Packages", "Packaged", "Lot"]}
      align={["l", "l", "l", "l", "r", "l"]}
      sortable={false}
      rows={runs.toSorted((a, b) => (b.packaged_on ?? b.planned_on).localeCompare(a.packaged_on ?? a.planned_on)).map(run => {
        const closed = Boolean(run.closed_at);
        // The query leaves cancelled runs out. An unstarted run reads the same word with or without a tank, so the source does not matter here.
        const status = PACKAGING_STATE[packagingPhase({ ...run, cancelled_at: null }, true)];
        const date = closed ? run.packaged_on : run.planned_on;
        const quantities = run.formats.map(output => {
          const qty = closed ? output.qty_actual : output.qty_planned;
          return qty === null ? `${output.format}: not recorded` : `${qty} × ${output.format}`;
        }).join(" · ");
        const bbl = closed && run.formats.length ? packagedBbl(run.formats) : undefined;
        return {
          key: run.id, href: run.href,
          cells: [runNo(run.run_no), date && formatDate(date), status,
            !closed && quantities ? `Planned: ${quantities}` : quantities,
            // A tenth of a barrel, as Packaging prints the same run; under one barrel a tenth would hide it.
            bbl === undefined ? null : bbl < 1 ? formatVolume(bbl) : bblExact(bbl, 1), run.lot_code],
        };
      })}
    />}
  </>;
}

/** `actions` are a recorded batch's cellar verbs for its open occupancy (Reading, Transfer, Addition,
 *  Complete batch), drawn first so the batch page is not a dead end (#1508). */
export function BrewDayView({ model, busy = false, error, onChange, onRecord, actions }: {
  model: BrewDayViewModel; busy?: boolean; error?: string | null;
  onChange?: (patch: Partial<BrewDayViewModel>) => void;
  onRecord?: () => void; actions?: ReactNode;
}) {
  const id = useId(), [draft, setDraft] = useState(model);
  const value = onChange ? model : draft;
  const change = (patch: Partial<BrewDayViewModel>) => { setDraft({ ...value, ...patch }); onChange?.(patch); };
  const patchActual = (key: string, patch: Partial<BrewActualDraft>) => change({ actuals: (value.actuals ?? []).map(item => item.key === key ? { ...item, ...patch } : item), confirmEmpty: false });
  /** A row's source pick. An added turn's recipe row is named for its ingredient and lists only that material. */
  const sourcePick = (row: BrewActualDraft, number: number) => {
    const line = turnLine(value, row), sources = value.sources ?? [];
    const options = line ? sourceChoices(sources, line.material_id)
      : sources.map(source => ({ value: brewSourceKey(source), label: `${source.material_name} · ${source.lot_code ?? "Untracked"} · ${source.location_name} / ${source.bin_name} · ${source.qty} ${source.unit} available` }));
    return E.pick(line ? `${line.materialName} source` : `Material source ${number}`, row.source, options, {
      id: `${id}-${row.key}-source`, required: true, forward: true, placeholder: "Choose exact source",
      empty: line && { text: `No ${line.materialName} in stock.` },
      onChange: source => patchActual(row.key, { source }),
    });
  };
  const vessel = value.vessels.find(item => item.id === value.vesselId);
  const ready = canRecordBrewDay(value);
  const errors = processErrors(value.process ?? {});
  const currentRecords = currentBrewRecords(model.records ?? []);
  const reconciling = value.records?.find(record => record.id === value.correctionRecordId)?.ingredients_pending;
  const knockoutBaseline = value.correctionRecordId ? `${value.initialBbl} bbl · recorded turn`
    : submitReason(knockoutNeeds(value)) ?? <>{value.initialBbl} bbl {E.arrow()} {vessel?.name}</>;
  const header = <>
    {E.back("Batches", model.title, undefined, model.backHref)}
    {model.planned && E.fld(model.cancelled ? "Cancelled" : "Planned", model.planned)}
    {model.note && E.fld("Note", model.note)}
  </>;
  return <>
    {header}
    {model.cancelled ? <PlanCancelled /> : value.recorded ? <>
      {actions}
      {E.fld("Vessel", model.vesselName ? E.link(model.vesselName, model.vesselHref) : "Not in a tank")}
      {model.startedFrom
        ? E.fld("Started from", <>{model.startedFrom.href ? E.link(model.startedFrom.label, model.startedFrom.href) : model.startedFrom.label} · {bblExact(model.startedFrom.bbl, 3)} by transfer</>)
        : E.fld("Knockout", model.initialBbl ? model.initialBbl + " bbl" : "Unavailable after the occupancy closes")}
      {E.fld(model.startedFrom ? "Started on" : "Brewed on", model.brewedOn ? formatDate(model.brewedOn) : "Unavailable")}
      {model.completion && <>
        {E.fld("Completed", model.completion.on)}
        {E.fld("Packaged", model.completion.packagedBbl === null ? "Unknown" : bblExact(model.completion.packagedBbl, 8))}
        {E.fld("Loss at completion", model.completion.writeOffBbl === null ? "None" : bblExact(model.completion.writeOffBbl, 8))}
      </>}
      {model.lossHistory && <LossHistory {...model.lossHistory} />}
      {model.packagingRuns && <PackagingHistory runs={model.packagingRuns} />}
      {!(model.records?.length) && E.note(model.startedFrom
        ? "No brew sheet. This batch started from a transfer, so its brew-day ingredients are on the batch it came from."
        : "Historical frozen brew sheet unavailable. This brew predates confirmed material records.")}
      {model.startedFrom && <>
        {E.fld("Recipe", `${planRecipe(model.plan) ?? "No recipe"}${model.baseRecipe ? ` · starts from ${model.baseRecipe}` : ""}`)}
        {model.plan?.version && <CellarPlan title="Cellar plan" rows={cellarPlanRows(model.plan, model.startedFrom.bbl)} />}
      </>}
      {(model.records ?? []).map(record => {
        const current = currentRecords.includes(record);
        return <section key={record.id} className="flex flex-col gap-2 rounded border p-3">
          {E.ttl(`Turn ${record.turn} · ${record.corrects_id ? "Corrected brew record" : "Original brew record"}`)}
          {showsTurnKnockout(model.records ?? [], model.initialBbl) && E.fld("Confirmed knockout", `${record.initial_bbl} bbl`)}
          {record.correction_reason && E.fld("Correction reason", record.correction_reason)}
          <BrewPlanSheet plan={record.plan_snapshot} bbl={record.initial_bbl} frozen />
          {record.additions.map(row => <Fragment key={row.id}>{E.fld(row.material_name, `${row.confirmed_qty} ${row.unit} · ${sentenceCase(row.stage)} · ${row.lot_code ?? "Untracked"} · ${row.location_name} / ${row.bin_name}`)}</Fragment>)}
          {record.ingredients_pending && current && E.info("Ingredients pending. Ingredient quantities are unknown, not confirmed zero. No material use was posted. Reconcile ingredients for this turn below. Packages closed before reconciliation remain uncosted.")}
          {record.ingredients_pending && !current && E.polite("Ingredients were pending on this historical revision; a newer revision replaced it.")}
          {!record.ingredients_pending && !record.additions.length && E.polite("No ingredients recorded for this turn.")}
          {processFields.map(([key, label]) => record.process[key] === undefined ? null : <Fragment key={key}>{E.fld(label, String(record.process[key]))}</Fragment>)}
        </section>;
      })}
      {currentRecords.length > 0 && E.pin(<>
        {currentRecords.map(record => <Fragment key={record.id}>{E.act(record.ingredients_pending ? `Reconcile ingredients · Turn ${record.turn}` : `Correct turn ${record.turn}`, undefined, undefined, () => change(brewCorrectionModel(model, record)), busy)}</Fragment>)}
        {!model.completion && model.vesselId ? E.act("Add brew turn", undefined, undefined, () => change(brewTurnModel(model)), busy) : null}
      </>, "md:flex-wrap")}
      {!model.completion && E.info(`${model.startedFrom ? "Started by transfer" : "Already brewed"}. Cellar transfers and fermentation readings continue from the current occupancy, when one is open.`)}
    </> : <form className="flex flex-col gap-4" onSubmit={event => { event.preventDefault(); if (!busy && ready) onRecord?.(); }}>
      {reconciling && <>
        {E.ttl("Reconcile ingredients")}
        {E.note("Ingredients below start at the recipe's planned amounts for this turn, not what was used. Check each against the brew sheet and change, add or remove lines to match. If none were used, remove every line and confirm it. Give a correction reason. This creates a new revision; the recorded process is kept. Packaging costs already frozen without ingredient costs stay uncosted.")}
      </>}
      {value.correctionRecordId ? E.fld("Vessel", "Fixed by the recorded turn") : E.pick("Vessel", value.vesselId, vesselOptions(value.vessels), { onChange: vesselId => change({ vesselId }), disabled: busy || Boolean(value.addingTurn), required: true, placeholder: "Choose vessel", id: id + "-vessel" })}
      {E.edit("Knockout barrels", value.initialBbl, "number", undefined, { onChange: (nextValue: string) => change({ initialBbl: nextValue }), id: id + "-bbl", error: knockoutBblError(value.initialBbl), disabled: busy, required: true, min: "0", step: "any" })}
      <fieldset disabled={busy || Boolean(value.correctionRecordId)}><DatePicker label="Brewed on" value={value.brewedOn} onChange={brewedOn => change({ brewedOn })} /></fieldset>
      {E.fld("Knockout baseline", knockoutBaseline)}
      {value.correctionRecordId && E.edit("Correction reason", value.correctionReason ?? "", "text", undefined, { onChange: correctionReason => change({ correctionReason }), required: true, disabled: busy })}
      <BrewPlanSheet plan={value.plan} bbl={Number(value.initialBbl)} frozen={Boolean(value.correctionRecordId)} />
      {!value.correctionRecordId && <fieldset disabled={busy}><label className="flex items-center gap-2">{E.sw(Boolean(value.ingredientsPending), "Ingredients pending", ingredientsPending => change({ ingredientsPending, confirmEmpty: false }))}Ingredients pending</label></fieldset>}
      {value.ingredientsPending
        ? E.info("Record the real brew date, knockout volume and process now. Ingredient quantities are unknown—not zero. No material use is posted, including recipe prefills. Fermentation readings can continue; reconcile ingredients on this batch later. Packages closed before reconciliation remain uncosted.")
        : <>
          {E.ttl("Confirm actual ingredients")}
          {E.note("Confirm each exact source and amount. Leave later fermentation, dry-hop and packaging additions out of this turn. For water additions, enter actual use in the material's stock unit.")}
          {(value.actuals ?? []).map((row, index) => <fieldset key={row.key} disabled={busy} className="flex flex-col gap-2 rounded border p-3">
            {sourcePick(row, index + 1)}
            {E.pick("Stage", row.stage, INGREDIENT_STAGE_OPTIONS, { onChange: stage => patchActual(row.key, { stage: stage as IngredientStage }) })}
            {E.edit("Actual quantity", actualQty(value, row), "number", undefined, { min: "0", step: "0.0001", required: true, onChange: qty => patchActual(row.key, { qty }) })}
            {E.btn("Remove ingredient", busy ? "g disabled" : "g", undefined, () => change({ actuals: value.actuals!.filter(item => item.key !== row.key) }))}
          </fieldset>)}
          {E.btn("Add ingredient", busy ? "g disabled" : "g", undefined, () => change({ actuals: [...(value.actuals ?? []), { key: crypto.randomUUID(), source: "", stage: "other", qty: "" }], confirmEmpty: false }))}
          {!value.actuals?.length && <fieldset disabled={busy}><label className="flex items-center gap-2">{E.sw(Boolean(value.confirmEmpty), "Confirm no ingredients used", confirmEmpty => change({ confirmEmpty }))}Confirm no ingredients used</label></fieldset>}
        </>}
      {E.ttl("Confirmed process observations")}
      {E.note("Leave observations blank when not measured. Recipe targets remain in the frozen plan.")}
      {processFields.map(([key, label]) => <Fragment key={key}>{E.edit(label, value.process?.[key] ?? "", "number", undefined, { disabled: busy, error: errors[key], step: key.endsWith("Minutes") ? "1" : "any", onChange: next => change({ process: { ...value.process, [key]: next } }) })}</Fragment>)}
      {ready && E.tape([[knockoutBaseline, "loss baseline"]])}
      <CommandFormMessage error={error} />
      <Button type="submit" data-variant="irreversible" className="w-full bg-irreversible text-irreversible-foreground hover:bg-irreversible/90 md:w-fit" disabled={busy || !ready}>{value.correctionRecordId ? "Confirm correction" : value.addingTurn ? "Record brew turn" : "Record brew day"}</Button>
    </form>}
  </>;
}

/** The stages the sheet prints a brewTargets row for; the mash reads as its own steps above them. */
const SHEET_TARGETS = ["boil", "whirlpool", "knockout"] as const;

/** A plan's recipe as "Hazy IPA v4": its title (recipeTitle) and version; undefined for a plan with no recipe. */
function planRecipe(plan: BrewPlan = {}) {
  const version = plan.version?.version;
  const title = plan.recipe || plan.recipeBrand ? recipeTitle({ name: plan.recipe ?? null, brand: plan.recipeBrand ?? null }) : undefined;
  return title && version ? `${title} v${version}` : title;
}

/** A plan as a folded read-out: brew-day lines and targets, then what happens after knockout. `bbl` is this turn's own
 *  barrels, its knockout once recorded, so cellar totals never read planned barrels. */
function BrewPlanSheet({ plan = {}, bbl, frozen }: { plan?: BrewPlan; bbl: number; frozen: boolean }) {
  const recipe = planRecipe(plan);
  const targets = brewTargets(plan);
  return <>
      <details><summary className="font-medium">{frozen ? "Frozen recipe plan" : "Pinned recipe plan"}</summary>
        {E.fld("Recipe", recipe ?? "No recipe")}
        {brewDayLines(plan).map(row => <Fragment key={row.id}>{E.fld(row.materialName, `${perBblDisplay(row.per_bbl_qty)} ${row.unit} per bbl · ${sentenceCase(row.stage)}`)}</Fragment>)}
        {(plan.version?.mash_schedule ?? []).map((row, index) => <Fragment key={index}>{E.fld(row.name, `${row.temp_f ?? row.tempF ?? "—"} °F · ${row.minutes} min`)}</Fragment>)}
        {(plan.waterAdditions ?? []).map((row, index) => <Fragment key={index}>{E.fld(row.materialName, frozen ? `${row.qty} ${row.unit} planned` : `${row.qty} ${row.unit} planned; confirm actual use in ${row.baseUnit}`)}</Fragment>)}
        {SHEET_TARGETS.map(stage => targets[stage] && <Fragment key={stage}>{E.fld(sentenceCase(stage), targets[stage])}</Fragment>)}
        <CellarPlan rows={cellarPlanRows(plan, bbl)} />
      </details>
  </>;
}
