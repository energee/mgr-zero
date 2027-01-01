// app/(app)/packaging/[id]/page.tsx — one packaging run: planned facts and
// its planned outputs, with the one next action for its state (run-actions.tsx):
// Start run (picking the tank too when none was) or close; before it starts,
// edit its packages and tank, reschedule or cancel the plan; once started, cancel a run started by
// mistake (plan-actions.tsx). A closed run (RunClosedView) keeps the planned
// facts beside its close day and count history, with Correct counts and Correct material actuals;
// when its tank is left with a small heel, it prompts the admin or brewer to
// Complete batch (heelPrompt), and an empty tank can be freed separately.
// A run whose tank was released
// awaiting counts only links back to Packaging, at the reconciliation section for
// a role that sees it. get_packaging_run is the read.
import { cache, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { CancelRun, ChangePlan } from "../../plan-actions";
import { hasPackagingMaterials, type PackagingClosePlan, type PackagingMaterialRecord } from "@/lib/mgr/packaging-actuals";
import { ClosePackagingRunView } from "@/components/mgr/views/close-packaging-run";
import { RunClosedView } from "@/components/mgr/views/run-closed";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { breweryToday, canRun } from "@/lib/commands/registry";
import { runPageQuery as runCommand } from "@/lib/mgr/page-query";
import "@/lib/commands/all";
import { breweryDate, formatDate } from "@/lib/date-format";
import { orNotFound } from "@/lib/mgr/not-found";
import { runNo } from "@/lib/mgr/doc-no";
import { emptyTankPrompt, heelPrompt, type HeelOccupancy, type RunClosedViewModel, type PackagingCountCorrectionRecord } from "@/lib/mgr/run-closed-view";
import { BatchCompletionForm } from "@/app/(app)/cellar/batch-completion-form";
import { FreeTankButton } from "@/app/(app)/cellar/cellar-release-form";
import { CountCorrection } from "./count-correction";
import { MaterialCorrection } from "./material-correction";
import { PickAndStartForm, StartRunButton, CloseRunForm, ClearCloseRunDraft } from "./run-actions";
import { PACKAGING_STATE, packagingPhase } from "@/lib/mgr/production-workflow";
import { ScheduleRunForm } from "../schedule-run-form";
import type { ScheduleRunData } from "@/lib/mgr/schedule-packaging-run-view";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { data } = await getPackagingRunPageData(id);
  return { title: runTitle(data.run) };
}

type Run = {
  id: string; run_no: number; brand_id: string; occupancy_id: string | null; planned_on: string;
  cancelled_at: string | null; started_at: string | null; closed_at: string | null; bbl_drawn: number | null; note: string | null;
  brand_name: string | null; vessel_name: string | null; packaging_pending?: boolean;
};

/** The run's heading and its browser tab. */
const runTitle = (run: Pick<Run, "run_no" | "brand_name">) => `${runNo(run.run_no)} · ${run.brand_name ?? "—"}`;

type Output = { id: string; sku_id: string; qty_planned: number; qty_actual: number | null; sku_name: string | null; whole: boolean; bbl_per_unit: number | null; bbl: number | null };
type Location = { id: string; name: string };
type Bin = { id: string; location_id: string; name: string };

const getPackagingRunPageData = cache(async function getPackagingRunPageData(id: string) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  const data = await orNotFound(runCommand("get_packaging_run", { runId: id }, ctx, "this packaging run")) as {
    run: Run; outputs: Output[]; lot: RunClosedViewModel["lot"]; counts_correctable: boolean; materials_correctable: boolean; finished_bin: { location_id: string; bin_id: string } | null;
  };
  return { brewery, ctx, data };
});

export default async function PackagingRunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { brewery, ctx, data } = await getPackagingRunPageData(id);
  const { run, outputs, lot } = data;
  const title = runTitle(run);
  if (run.packaging_pending) return <>
    {E.hd(title)}
    {E.info("This tank was emptied. An admin or brewer must reconcile the final package counts before the batch can be completed.")}
    {E.link("Back to Packaging", canRun(ctx, "list_late_packaging_sources") ? "/packaging#pending-reconciliation" : "/packaging")}
  </>;
  const phase = packagingPhase(run, Boolean(run.occupancy_id));
  const picking = phase === "needs_source";
  const editing = phase === "planned" || phase === "needs_source";
  const closing = phase === "started";
  const needsMaterials = closing || phase === "closed";
  // Only someone who may complete the batch is asked to; warehouse closes runs but cannot complete.
  const askHeel = phase === "closed" && !!run.occupancy_id && canRun(ctx, "complete_batch");
  const [tanks, locations, bins, today, closePlan, packages, materialHistory, countHistory, planPackages, planRuns] = (await Promise.all([
    editing || askHeel ? runCommand("get_packaging_tanks", {}, ctx) : { occupancies: [], planned: [] },
    needsMaterials ? runCommand("list_locations", {}, ctx) : [],
    needsMaterials ? runCommand("list_bins", {}, ctx) : [],
    closing || askHeel ? breweryToday(ctx) : "",
    closing ? runCommand("get_packaging_close_plan", { runId: id }, ctx) : null,
    closing ? runCommand("list_skus", { active: true, brandId: run.brand_id }, ctx) : [],
    phase === "closed" ? runCommand("get_packaging_material_record", { runId: id }, ctx) : { records: [] },
    phase === "closed" ? runCommand("get_packaging_output_corrections", { runId: id }, ctx) : { corrections: [] },
    editing ? runCommand("list_skus", { brandId: run.brand_id }, ctx) : [],
    editing ? runCommand("list_packaging_runs", {}, ctx) : [],
  ])) as [{ occupancies: (HeelOccupancy & ScheduleRunData["occupancies"][number])[]; planned: { occupancy_id: string | null }[] }, Location[], Bin[], string, PackagingClosePlan | null, { id: string; name: string }[], { records: PackagingMaterialRecord[] }, { corrections: PackagingCountCorrectionRecord[] }, ScheduleRunData["skus"], ScheduleRunData["runs"]];
  const { occupancies, planned } = tanks;
  const editPlan = editing ? <ScheduleRunForm
    key={`${run.occupancy_id}:${outputs.map(output => output.id).join(",")}`}
    edit={{ runId: id, draft: { brandId: run.brand_id, occupancyId: run.occupancy_id ?? "", plannedOn: run.planned_on, qty: Object.fromEntries(outputs.map(output => [output.sku_id, String(output.qty_planned)])) } }}
    brands={[{ id: run.brand_id, name: run.brand_name ?? "—" }]}
    occupancies={occupancies} skus={planPackages} runs={planRuns}
    today={breweryDate(brewery.timeZone)} catalogHref={canRun(ctx, "create_sku") ? "/catalog" : null}
  /> : null;
  // A closed run needs the current plan only to correct its latest record, and a record with no materials has nothing to correct.
  const latest = materialHistory.records.at(-1);
  const correctionPlan = data.materials_correctable && latest && hasPackagingMaterials(latest) ? await runCommand("get_packaging_close_plan", { runId: id }, ctx) as PackagingClosePlan : null;
  if (run.closed_at) {
    const lastCount = countHistory.corrections.at(-1);
    // After a correction, Correct counts starts from that record, not from the run read before it: the counts and the
    // ID sent with them then match, so a newer correction is refused instead of overwritten.
    const counted = lastCount ? {
      bblDrawn: lastCount.replacement_bbl_drawn,
      outputs: outputs.map(row => ({ ...row, qty_actual: lastCount.replacement_outputs.find(count => count.sku_id === row.sku_id)?.qty_actual ?? 0 })),
    } : { bblDrawn: run.bbl_drawn, outputs };
    const emptyTank = askHeel ? emptyTankPrompt(run.occupancy_id, occupancies, planned) : null;
    const heel = askHeel ? heelPrompt(run.occupancy_id, occupancies, planned) : null;
    return (
      <RunClosedView
        roles={brewery.roles}
        model={{
          title, state: PACKAGING_STATE[phase], backTo: "Packaging", backHref: "/packaging", source: run.vessel_name ?? "No source yet",
          plannedOn: run.planned_on, closedAt: run.closed_at, bblDrawn: run.bbl_drawn, lot, outputs, records: materialHistory.records, countHistory: countHistory.corrections, timeZone: brewery.timeZone,
          heel: emptyTank ? `${emptyTank.vessel_name ?? "This tank"} is empty. Free this tank without completing the batch or changing beer in its other tanks.${heel ? ` ${heel.text}` : ""}` : heel?.text,
        }}
        complete={<>
          {emptyTank && <FreeTankButton source={emptyTank} today={today} />}
          {heel && <BatchCompletionForm batches={[heel.batch]} />}
        </>}
        action={<>
          <ClearCloseRunDraft runId={run.id} />
          {data.counts_correctable ? <CountCorrection key={lastCount?.id} runId={run.id} previousCorrectionId={lastCount?.id ?? null} {...counted} finishedBin={data.finished_bin} locations={locations} bins={bins} /> : null}
          {latest && correctionPlan ? <MaterialCorrection key={latest.id} runId={run.id} record={latest} plan={correctionPlan} locations={locations} bins={bins} /> : null}
        </>}
      />
    );
  }
  let action: ReactNode = null;
  if (picking) action = <PickAndStartForm runId={run.id} occupancies={occupancies} />;
  else if (phase === "planned") action = <StartRunButton runId={run.id} />;
  else if (closing) action = <>
    <CloseRunForm runId={run.id} outputs={outputs} packages={packages} locations={locations} bins={bins} today={today} initialPlan={closePlan!} />
    <CancelRun runId={run.id} />
  </>;
  return (
    <ClosePackagingRunView
      model={{
        title, state: PACKAGING_STATE[phase], backTo: "Packaging", backHref: "/packaging",
        plannedOn: run.planned_on, cancelled: !!run.cancelled_at, startedOn: run.started_at ? formatDate(run.started_at, brewery.timeZone) : undefined, source: run.vessel_name ?? "No source yet",
        plannedOutputs: closing ? undefined : outputs.map((o) => [o.sku_name ?? o.sku_id.slice(0, 8), Number(o.qty_planned), o.qty_actual === null ? "Not recorded" : Number(o.qty_actual)]),
      }}
      planActions={editing ? <ChangePlan kind="packaging_run" id={run.id} plannedOn={run.planned_on} edit={editPlan} /> : null}
      action={run.cancelled_at ? <ClearCloseRunDraft runId={run.id} /> : action}
    />
  );
}
