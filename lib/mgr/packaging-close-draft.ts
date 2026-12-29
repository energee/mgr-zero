// Unfinished close entries belong to one person, brewery, run and browser tab.
import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";

const choices = z.object({
  typed: z.object({ lotCode: z.string(), packagedOn: z.string().nullable(), bestBy: z.string(), locationId: z.string(), binId: z.string() }),
  quantities: z.record(z.string(), z.string()),
  typedDraw: z.string().nullable(),
  changed: z.object({
    rows: z.array(z.object({ key: z.string(), materialId: z.string(), locationId: z.string(), binId: z.string(), lotId: z.string().nullable(), used: z.string(), loss: z.string(), unused: z.string() })),
    edited: z.array(z.string()),
  }),
});
const draft = z.object({ revision: z.string(), choices });
export type PackagingCloseChoices = z.infer<typeof choices>;

export function packagingCloseDraftKey(context: CommandContextExpectation, runId: string) {
  return `mgr:packaging-close:${context.actorId}:${context.breweryId}:${runId}`;
}

/** A changed plan invalidates only its material edits, not the physical counts or lot details. */
export function readPackagingCloseDraft(saved: string | null, revision: string, locations: { id: string }[], bins: { id: string; location_id: string }[]) {
  if (saved === null) return null;
  const kept = draft.parse(JSON.parse(saved));
  const planChanged = kept.revision !== revision;
  const typed = kept.choices.typed;
  const locationId = locations.some(location => location.id === typed.locationId) ? typed.locationId : "";
  const binId = bins.some(bin => bin.id === typed.binId && bin.location_id === locationId) ? typed.binId : "";
  return { choices: { ...kept.choices, typed: { ...typed, locationId, binId }, changed: planChanged ? { rows: [], edited: [""] } : kept.choices.changed }, planChanged };
}

/** Storage failures reach the form, as they do for Ship. */
export function writePackagingCloseDraft(storage: Pick<Storage, "setItem">, key: string, revision: string, choices: PackagingCloseChoices) {
  storage.setItem(key, JSON.stringify({ revision, choices }));
}
