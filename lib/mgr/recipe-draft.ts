// lib/mgr/recipe-draft.ts — the recipe page's unsaved change, kept in
// sessionStorage per actor, brewery and recipe, so leaving the page in the same
// tab does not lose it (decision 6). It holds editor text only, never a command
// or its result, except the request id of a create_recipe that has no answer
// yet (newRecipeShape). A sibling of pick-counts.ts: a recipe draft has its own shape,
// so it has its own schema. The editor starts as the current saved copy
// (versionToDraft), so the sheet counts as changed only once it differs from
// that copy (shouldKeepDraft): that is when the page shows its save bar, when
// the draft is kept, and whether Use this again has anything to load. A recipe
// being created is kept too, with the fields above its sheet (#2467).
import { z } from "zod";
import type { NewRecipeValues } from "@/components/mgr/views/new-recipe";
import type { CommandContextExpectation } from "@/lib/commands/registry";
import { INGREDIENT_STAGES } from "./recipe-process-view";
import type { RecipeDraft } from "./recipe-view";

const draftShape = z.object({
  // Numeric fields are held as typed text; draftBlocker checks them when saving.
  // A draft kept before the batch size joined it fails here and is dropped, with the form's message.
  batchBbl: z.string(),
  numbers: z.object({
    preBoil: z.string(), boilMin: z.string(), whirlpoolMin: z.string(), whirlpoolTemp: z.string(),
    whirlpoolRest: z.string(), knockoutTemp: z.string(), efficiency: z.string(), attenuation: z.string(),
  }),
  notes: z.string(),
  lines: z.array(z.object({ materialId: z.string(), perBblQty: z.string(), basis: z.object({ qty: z.number().positive(), bbl: z.number().min(0.001) }).optional(), stage: z.enum(INGREDIENT_STAGES), timingMinutes: z.string() })),
  mashSchedule: z.array(z.object({ name: z.string(), kind: z.string(), tempF: z.number(), minutes: z.number() })),
  fermentationSchedule: z.array(z.object({ name: z.string(), kind: z.string(), tempF: z.number(), days: z.number() })),
  water: z.object({
    targetProfileId: z.string(), sourceProfileId: z.string(), mashGal: z.string(), spargeGal: z.string(), targetMashPh: z.string(),
    additions: z.array(z.object({ materialId: z.string(), qty: z.number(), unit: z.string(), stage: z.string() })),
  }),
}) satisfies z.ZodType<RecipeDraft>;
// What only a recipe being created keeps: the fields above its sheet and, once create_recipe has been sent with no
// answer yet, that request's id. Sending it again under the same id returns the recipe it made, not a second one.
const newRecipeShape = z.object({
  fields: z.object({ name: z.string(), brandId: z.string(), note: z.string(), baseId: z.string() }) satisfies z.ZodType<NewRecipeValues>,
  requestId: z.string().optional(),
});
type NewRecipe = z.infer<typeof newRecipeShape>;
// The resize basis survives a reload but is not itself a change to the recipe (shouldKeepDraft).
const keptDraft = z.object({
  baseVersionId: z.string().nullable(), newRecipe: newRecipeShape.optional(),
  draft: draftShape.extend({
    resizeBasis: z.object({ batchBbl: z.string(), preBoil: z.string(), water: draftShape.shape.water }).optional(),
  }),
});
type DraftStorage = Pick<Storage, "setItem">;

/** A kept draft is private to this actor, brewery, recipe and browser tab. A recipe not created yet has no id: "new". */
export function recipeDraftKey(context: CommandContextExpectation, recipeId = "new") {
  return `mgr:recipe-draft:${context.actorId}:${context.breweryId}:${recipeId}`;
}

/** The kept draft, or null when nothing is stored. A draft started from another
 *  version comes back with stale: true, so the form can say so rather than drop
 *  the brewer's work. A malformed record throws; the form decides what to do. */
export function readRecipeDraft(saved: string | null, baseVersionId: string | null): { draft: RecipeDraft; newRecipe?: NewRecipe; stale: boolean } | null {
  if (saved === null) return null;
  const kept = keptDraft.parse(JSON.parse(saved));
  return { draft: kept.draft, newRecipe: kept.newRecipe, stale: kept.baseVersionId !== baseVersionId };
}

/** Keep the draft with the version it started from. Storage errors reach the form. */
export function writeRecipeDraft(storage: DraftStorage, key: string, baseVersionId: string | null, draft: RecipeDraft, newRecipe?: NewRecipe) {
  storage.setItem(key, JSON.stringify({ baseVersionId, draft, newRecipe }));
}

/** True once the brewer has changed the draft from the copy it started as. An untouched
 *  copy is not kept, so opening the editor and leaving shows no notice on return.
 *  Both sides go through the schema first, so key order inside a line does not count as a change. */
export function shouldKeepDraft(initial: RecipeDraft, current: RecipeDraft): boolean {
  return JSON.stringify(draftShape.parse(initial)) !== JSON.stringify(draftShape.parse(current));
}
