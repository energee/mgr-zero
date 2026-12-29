"use client";
import { CancelStartedRun, PlanActions } from "@/components/mgr/views/plan-actions";
import { toast } from "sonner";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { formatDate } from "@/lib/date-format";
import type { ReactNode } from "react";

// Binds the shared PlanActions to the reschedule/cancel commands of one plan kind.
// A saved reschedule toasts its new date: the button goes back to asking for a
// different date, which alone reads as a refusal.

const COMMANDS = {
  batch: { reschedule: "reschedule_batch", cancel: "cancel_batch", idKey: "batchId" },
  packaging_run: { reschedule: "reschedule_packaging_run", cancel: "cancel_packaging_run", idKey: "runId" },
} as const;

export function ChangePlan({ kind, id, plannedOn, edit }: { kind: keyof typeof COMMANDS; id: string; plannedOn: string; edit?: ReactNode }) {
  const { busy, error, run } = useCommandAction();
  const { reschedule, cancel, idKey } = COMMANDS[kind];
  return <PlanActions plannedOn={plannedOn} busy={busy} error={error} edit={kind === "packaging_run" ? edit : undefined}
    onReschedule={date => { void run(reschedule, { [idKey]: id, plannedOn: date }, () => toast.success(`Rescheduled to ${formatDate(date)}`)); }}
    onCancel={() => run(cancel, { [idKey]: id })} />;
}

/** Cancel run on a started run's page, for a run started by mistake. It shares the run's lock with the close form. */
export function CancelRun({ runId }: { runId: string }) {
  const { busy, error, run } = useCommandAction(runId);
  return <CancelStartedRun busy={busy} error={error} onCancel={() => run("cancel_packaging_run", { runId })} />;
}
