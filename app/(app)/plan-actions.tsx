"use client";
import { CancelStartedRun, PlanActions } from "@/components/mgr/views/plan-actions";
import { toast } from "sonner";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { formatDate } from "@/lib/date-format";
import type { ReactNode } from "react";

// Binds the shared PlanActions to the reschedule/cancel commands of one plan kind.
// A saved change toasts what the plan now is: the button goes back to asking for a
// change, which alone reads as a refusal. Only a batch passes plannedBbl.

const COMMANDS = {
  batch: { reschedule: "reschedule_batch", cancel: "cancel_batch", idKey: "batchId" },
  packaging_run: { reschedule: "reschedule_packaging_run", cancel: "cancel_packaging_run", idKey: "runId" },
} as const;

export function ChangePlan({ kind, id, plannedOn, plannedBbl, edit }: { kind: keyof typeof COMMANDS; id: string; plannedOn: string; plannedBbl?: number; edit?: ReactNode }) {
  const { busy, error, run } = useCommandAction();
  const { reschedule, cancel, idKey } = COMMANDS[kind];
  // The plan in the key: when it changes, here or elsewhere, the fields start from the new one, so an old value is never sent back.
  return <PlanActions key={`${plannedOn}:${plannedBbl}`} plannedOn={plannedOn} plannedBbl={plannedBbl} busy={busy} error={error} edit={kind === "packaging_run" ? edit : undefined}
    onReschedule={(date, bbl) => { void run(reschedule, { [idKey]: id, plannedOn: date, ...(bbl !== undefined && { plannedBbl: bbl }) },
      () => toast.success(bbl === undefined ? `Rescheduled to ${formatDate(date)}` : `Planned for ${formatDate(date)} · ${bbl} bbl`)); }}
    onCancel={() => run(cancel, { [idKey]: id })} />;
}

/** Cancel run on a started run's page, for a run started by mistake. It shares the run's lock with the close form. */
export function CancelRun({ runId }: { runId: string }) {
  const { busy, error, run } = useCommandAction(runId);
  return <CancelStartedRun busy={busy} error={error} onCancel={() => run("cancel_packaging_run", { runId })} />;
}
