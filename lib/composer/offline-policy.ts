import { z } from "zod";
import { hasAnyRole } from "@/lib/mgr/roles";
import type { StaffRole } from "@/lib/commands/registry";

/** Plausible reading ranges, shared by the command schema and the reading form
 *  (#468). Both fit their columns (temp_f numeric(5,1), ph numeric(4,2)), so an
 *  out-of-range value is a 400 the outbox treats as permanent, never a 500. */
export const READING_BOUNDS = {
  // Below freezing brine (cold crash, glycol) through boiling (hot-side check).
  tempF: { min: 25, max: 212 },
  ph: { min: 0, max: 14 },
} as const;

/** A planned or observed mash pH, shared by record_brew_day's schema and the
 *  Brew day form (#1476). Narrower than a fermentation reading's 0 to 14. */
export const MASH_PH_BOUNDS = { min: 4, max: 7 } as const;

const measurements = {
  tempF: z.number().min(READING_BOUNDS.tempF.min).max(READING_BOUNDS.tempF.max).optional(),
  gravityPlato: z.number().optional(),
  ph: z.number().min(READING_BOUNDS.ph.min).max(READING_BOUNDS.ph.max).optional(),
  note: z.string().optional(),
};
/** Temperature is optional (an imported brew-day pH or gravity check may have
 *  none), but a reading must measure something. The cellar form still asks for it. */
const measured = (i: { tempF?: number; gravityPlato?: number; ph?: number }) => i.tempF !== undefined || i.gravityPlato !== undefined || i.ph !== undefined;
const MEASURED = { message: "a reading needs a temperature, gravity or pH" };

/** The right values for a voided reading (void_fermentation_reading); it keeps that reading's time and tank. */
export const readingReplacementInput = z.object(measurements).strict().refine(measured, MEASURED);

// A reading names its tank, its batch, or both (docs/plans/readings-on-batch.md).
// The cellar form always sends the tank; a batch alone is for imported history.
export const fermentationReadingInput = z.object({
  occupancyId: z.string().uuid().optional(),
  batchId: z.string().uuid().optional(),
  at: z.string().datetime({ offset: true }),
  ...measurements,
}).strict()
  .refine((i) => i.occupancyId || i.batchId, { message: "a reading needs a tank or a batch" })
  .refine(measured, MEASURED);

/** A refused reading needs review, not another automatic send. */
export function readingRecoveryActions(state: "queued" | "uncertain" | "fix" | "permission_changed", roles?: readonly StaffRole[]) {
  const allowed = roles === undefined || hasAnyRole(roles, fermentationReadingOfflinePolicy.roles);
  const permissionRestored = state === "permission_changed" && roles !== undefined && allowed;
  return {
    retryable: allowed && (state === "queued" || state === "uncertain" || permissionRestored),
    fixable: allowed && (state !== "permission_changed" || permissionRestored),
  };
}

export const fermentationReadingOfflinePolicy = {
  name: "record_fermentation_reading" as const,
  input: fermentationReadingInput,
  roles: ["admin", "brewer"] as const,
  idempotency: "dedupe" as const,
  offlineReplay: true,
};
