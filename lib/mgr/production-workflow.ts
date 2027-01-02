import type { WorkflowDecision } from "@/lib/mgr/workflow";
import { fermentationState, type RecentGravity } from "./batches-view";
import { recipeCopyState } from "./recipe-view";

type BatchLifecycle = { cancelled_at: string | null; closed_at: string | null; brewed_on: string | null };
type RunLifecycle = { cancelled_at: string | null; closed_at: string | null; started_at: string | null; packaging_pending?: boolean };

/** An open occupancy also proves a batch has started, including transfer-started batches. */
export function batchPhase(batch: BatchLifecycle, occupied = false) {
  if (batch.cancelled_at) return "cancelled";
  if (batch.closed_at) return "completed";
  return batch.brewed_on || occupied ? "active" : "planned";
}

/** A run's source is chosen before it starts; closed and cancelled records never offer live work. */
export function packagingPhase(run: RunLifecycle, hasSource: boolean) {
  if (run.cancelled_at) return "cancelled";
  if (run.closed_at) return "closed";
  if (run.started_at) return "started";
  return hasSource ? "planned" : "needs_source";
}

/** A run's phase in words, on its own page and in its batch's Packaging history. */
export const PACKAGING_STATE: Record<ReturnType<typeof packagingPhase>, string> = {
  needs_source: "Scheduled", planned: "Scheduled", started: "Started", closed: "Closed", cancelled: "Cancelled",
};

/** A run whose tank was emptied before its packages were counted; it is reconciled, not started or closed. */
export const PENDING_RECONCILIATION = "Pending reconciliation";

/** An active vessel is not known to be empty until its occupancy was reviewed. */
export function vesselPhase(active: boolean, occupied?: boolean) {
  if (!active) return "retired";
  if (occupied === undefined) return "available";
  return occupied ? "occupied" : "empty";
}

/** Cellar actions need a tank to work on, not an arbitrary first tank from a list. */
export function cellarWorkflow(occupied: boolean): WorkflowDecision {
  return occupied ? { state: "occupied", recovery: "Choose the tank before recording a reading, transfer or addition." } : {
    state: "empty", attention: ["no_matching_occupancy"],
    recovery: "No tank in this list is available to read, transfer or add to.",
  };
}

type CompletionReview = { closedAt: string | null; inTankRequiresConfirmation?: boolean };
type BrewDayResult = { batch: BatchLifecycle; occupancy: unknown | null };
type BrewPlanResult = { batch: BatchLifecycle };
type PackagingRunResult = { run: RunLifecycle & { occupancy_id: string | null } };
type RecordResult = { records: unknown[] };
type ReadingResult = Omit<RecentGravity, "gravity_plato"> & { gravity_plato: number | null; occupancy_id?: string | null; void_reason?: string };

/** The database owns the threshold and volume formula; only its explicit acknowledgement flag gates completion. */
export function batchCompletionState(preview: CompletionReview | null, acknowledged = false): "completed" | "review_required" | "acknowledgement_required" | "ready" {
  if (preview?.closedAt) return "completed";
  if (!preview || preview.inTankRequiresConfirmation === undefined) return "review_required";
  return preview.inTankRequiresConfirmation && !acknowledged ? "acknowledgement_required" : "ready";
}

export function batchCompletionWorkflow(preview: CompletionReview | null, acknowledged = false): WorkflowDecision {
  const state = batchCompletionState(preview, acknowledged);
  if (state === "completed") return { state };
  if (state === "review_required") return {
    state: "review_required", attention: ["completion_preview_required"],
    actions: [{ command: "get_batch_completion_preview", label: "Review batch completion" }],
    recovery: "Review the current cellar ledger before completing this batch.",
  };
  if (state === "acknowledgement_required") return {
    state: "acknowledgement_required", attention: ["in_tank_loss_acknowledgement_required"],
    actions: [{ command: "complete_batch", label: "Complete batch", blockedBy: "in_tank_loss_acknowledgement_required" }],
    recovery: "Acknowledge the exact reviewed beer still in tanks before writing it off as loss. Review again if the tanks change.",
  };
  return { state: "ready", actions: [{ command: "complete_batch", label: "Complete batch" }] };
}

/** A shortage is advisory while planning; closing still checks the actual material use against stock. */
export function packagingMaterialsWarning(planned: { short?: number | string }[]): string | undefined {
  return planned.some(material => Number(material.short) > 0)
    ? "Shortages do not prevent saving this plan. Closing requires enough stock for confirmed used plus lost quantities."
    : undefined;
}

export function packagingMaterialsWorkflow(planned: { short?: number | string }[]): WorkflowDecision {
  const warning = packagingMaterialsWarning(planned);
  if (warning) return {
    state: "materials_short", attention: ["packaging_material_shortage"],
    recovery: warning,
  };
  return { state: "materials_planned" };
}

function brewDayWorkflow(batch: BatchLifecycle, occupied?: boolean): WorkflowDecision {
  const state = batchPhase(batch, occupied);
  if (state === "cancelled" || state === "completed") return { state };
  if (state === "planned") return {
    state, actions: [
      { command: "get_brew_day_plan", label: "Review prep and brew day" },
      { command: "reschedule_batch", label: "Reschedule batch" },
      { command: "cancel_batch", label: "Cancel batch plan" },
    ],
    recovery: "Review the planned ingredients, exact sources and vessel before recording brew day.",
  };
  return {
    state, actions: [
      { command: "get_batch_completion_preview", label: "Review batch completion" },
      { command: "get_brew_record", label: "Review brew records" },
      { command: "list_occupancies", label: "Review current tanks" },
    ],
    recovery: "Review the completion preview before closing the batch. It checks every tank and unfinished packaging run.",
  };
}

function packagingRunWorkflow(run: RunLifecycle & { occupancy_id: string | null }): WorkflowDecision {
  if (run.packaging_pending) return {
    state: "packaging_pending",
    recovery: "An admin or brewer must reconcile the original tank stay from Pending packaging reconciliation.",
  };
  const state = packagingPhase(run, Boolean(run.occupancy_id));
  if (state === "cancelled") return { state };
  if (state === "closed") return {
    state, actions: [{ command: "get_packaging_material_record", label: "Review recorded packaging materials" }],
    recovery: "The run cannot reopen. Review its recorded materials before considering a correction; correction eligibility is checked when saving.",
  };
  if (state === "started") return {
    state, actions: [
      { command: "get_packaging_close_plan", label: "Review packaging close plan" },
      { command: "close_packaging_run", label: "Close packaging run", blockedBy: "packaging_close_review_required" },
      { command: "cancel_packaging_run", label: "Cancel a run started by mistake" },
    ],
    attention: ["packaging_close_review_required"],
    recovery: "Review the current material plan, actual output, barrels drawn, packaged-on date and finished goods bin before closing.",
  };
  return {
    state, actions: [
      { command: "list_occupancies", label: "Review available source tanks" },
      { command: "update_packaging_run", label: state === "needs_source" ? "Pick source and start run" : "Start run", blockedBy: "source_occupancy_review_required" },
      { command: "reschedule_packaging_run", label: "Reschedule run" },
      { command: "cancel_packaging_run", label: "Cancel run plan" },
    ],
    attention: state === "needs_source" ? ["source_occupancy_required"] : undefined,
    recovery: "Confirm the exact source tank still holds the beer for this brand before starting the run.",
  };
}

/** Called only after a successful registered read; casts describe that query's existing result.
 * Lists describe their scope and never select a record for a write. */
export function productionWorkflow(name: string, data: unknown): WorkflowDecision | undefined {
  switch (name) {
    case "get_recipe": {
      if (!data || typeof data !== "object" || !("recipe" in data) || !data.recipe
        || !("versions" in data) || !Array.isArray(data.versions) || !("version" in data)) return;
      const selected = data.version;
      const latest: unknown = data.versions[0];
      if (latest !== undefined && typeof latest !== "number") return;
      let version = null;
      if (selected !== null) {
        if (typeof selected !== "object" || !("version" in selected) || typeof selected.version !== "number"
          || !data.versions.includes(selected.version)) return;
        version = selected.version;
      } else if (data.versions.length) return;
      const copy = recipeCopyState(version, latest);
      if (copy === "earlier") return {
        state: "earlier_recipe", actions: [{ command: "get_recipe", label: "Read the current recipe without a version" }],
        recovery: "Earlier copies are read-only. Use this again loads a draft on the current recipe.",
      };
      const unwritten = copy === "unwritten";
      const save = { command: "create_recipe_version", label: unwritten ? "Save the first copy" : "Save a new copy" };
      const state = unwritten ? "unwritten_recipe" : "current_recipe";
      // schedule_batch refuses a recipe that starts from a base, so it is not offered.
      if ("startsFrom" in data && data.startsFrom) return {
        state, actions: [save],
        recovery: "This recipe starts from a base, so it is not scheduled: it is split from a batch of its base.",
      };
      return {
        state,
        actions: [save, { command: "schedule_batch", label: "Schedule with this recipe", ...(unwritten && { blockedBy: "recipe_version_required" }) }],
        recovery: unwritten ? "Save a copy before scheduling with this recipe. A batch can also be scheduled without a recipe."
          : "Saving a new copy moves scheduled, unbrewed batches to it. Brewed batches keep their copy.",
      };
    }
    case "list_recipes":
      if (!Array.isArray(data)) return;
      return data.length ? { state: "matching_recipes", actions: [{ command: "get_recipe", label: "Review a recipe" }] }
        : { state: "no_matching_recipes", recovery: "Check the search before creating another recipe." };
    case "get_brew_day": {
      const result = data as BrewDayResult;
      return brewDayWorkflow(result.batch, Boolean(result.occupancy));
    }
    case "get_brew_day_plan": {
      const result = data as BrewPlanResult;
      return brewDayWorkflow(result.batch);
    }
    case "get_batch_completion_preview":
      return batchCompletionWorkflow(data as CompletionReview);
    case "get_packaging_run": {
      const result = data as PackagingRunResult;
      return packagingRunWorkflow(result.run);
    }
    case "get_brew_record": {
      const result = data as RecordResult;
      return {
        state: result.records.length ? "recorded" : "no_brew_records",
        actions: [{ command: "get_brew_day", label: "Review current batch" }],
        recovery: "Review the batch before choosing a current brew turn to correct. A batch started by transfer has no brew turn of its own.",
      };
    }
    case "get_packaging_material_plan": {
      const result = data as { planned: { short?: number | string }[] };
      return packagingMaterialsWorkflow(result.planned);
    }
    case "get_packaging_close_plan":
      return {
        state: "material_plan_reviewed",
        actions: [{ command: "get_packaging_run", label: "Review current packaging run" }],
        recovery: "The material plan alone does not establish that a run is started or eligible for correction. Review the run and confirm actuals before saving.",
      };
    case "get_packaging_material_record": {
      const result = data as RecordResult;
      return {
        state: result.records.length ? "recorded" : "no_material_record",
        actions: [{ command: "get_packaging_run", label: "Review current packaging run" }],
        recovery: "Review the run before correcting its latest material record. Batch closure and stock use can prevent a correction.",
      };
    }
    case "list_occupancies": {
      const rows = data as unknown[];
      return cellarWorkflow(rows.length > 0);
    }
    case "list_vessels": {
      const vessels = data as { active: boolean }[];
      return {
        state: vessels.some(vessel => vessel.active) ? "active_vessels" : "no_active_vessels",
        recovery: "Choose a vessel and review its current occupancy before managing it. A vessel holding beer cannot be deleted.",
      };
    }
    case "list_batches": {
      const rows = data as unknown[];
      return { state: rows.length ? "batches_available" : "no_matching_batches", recovery: "Choose a batch to review its prep, brew records or completion preview." };
    }
    case "list_packaging_runs": {
      const rows = data as unknown[];
      return { state: rows.length ? "runs_available" : "no_open_runs", recovery: "Choose a run to review its exact source and next step." };
    }
    case "list_fermentation_readings": {
      const gravities = (data as ReadingResult[]).filter(reading => reading.gravity_plato !== null && !reading.void_reason);
      // A batch's readings can span tanks, and two tanks' beer makes no trend.
      const recent = gravities.filter(reading => reading.occupancy_id === gravities[0].occupancy_id).slice(0, 2) as RecentGravity[];
      const state = fermentationState(recent);
      return {
        state: state === "Finished" ? "gravity_stable" : state === "Fermenting" ? "fermenting" : "insufficient_gravity_readings",
        actions: [{ command: "list_occupancies", label: "Review current tanks" }],
        recovery: "Gravity trend alone does not authorize packaging or completion. Confirm the current tank and review the relevant plan.",
      };
    }
    default:
      return undefined;
  }
}
