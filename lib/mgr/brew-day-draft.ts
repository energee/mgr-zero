// lib/mgr/brew-day-draft.ts — what is entered on a planned batch's Brew day tab,
// kept in sessionStorage per actor, brewery and batch until the brew is recorded,
// so a reload or a look at another page during the brew does not lose it (#2468).
// A sibling of order-draft.ts and recipe-draft.ts: each draft has its own shape,
// so it has its own schema.
import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";
import type { BrewIngredient, BrewTimelineViewModel } from "./brew-prep-view";
import { GRAVITY_UNITS } from "./gravity-unit";
import { materialSourceKey } from "./material-source";
import { BREW_DAY_STAGES } from "./recipe-process-view";

const ingredient = z.object({
  key: z.string(), lineId: z.string().optional(), name: z.string(), materialId: z.string(), stage: z.enum(BREW_DAY_STAGES),
  plan: z.number(), unit: z.string(), packSize: z.number(),
  source: z.object({ materialId: z.string(), locationId: z.string(), binId: z.string(), lotId: z.string().nullable(), lot: z.string().nullable(), bin: z.string() }).nullable(),
  packs: z.string(), loose: z.string(), confirmed: z.boolean().optional(), water: z.literal(true).optional(),
}) satisfies z.ZodType<BrewIngredient>;
const brewDayDraft = z.object({
  /** Only the fields someone entered; every other field follows the page. */
  entries: z.object({
    process: z.record(z.string(), z.string()), ingredients: z.array(ingredient),
    vesselId: z.string(), initialBbl: z.string(), brewedOn: z.string(),
    startingGravity: z.object({ text: z.string(), unit: z.enum(GRAVITY_UNITS) }),
    ingredientsPending: z.boolean(), confirmEmpty: z.boolean(),
  }).partial(),
  /** The ingredientBasis they were entered against. */
  basis: z.string().optional(),
});
export type BrewDayDraft = z.infer<typeof brewDayDraft>;

/** Kept entries are private to this actor, brewery, batch and browser tab. */
export function brewDayDraftKey(context: CommandContextExpectation, batchId: string) {
  return `mgr:brew-day:${context.actorId}:${context.breweryId}:${batchId}`;
}

/** The page's ingredient lines as the plan and saved Prep give them. A line's source counts only once Prep saved it
 *  (the line is then confirmed): new stock alone must not undo what the brewer confirmed. */
export function ingredientBasis(lines: BrewIngredient[]): string {
  return JSON.stringify(lines.map(({ source, ...line }) => [line, line.confirmed && source && materialSourceKey(source)]));
}

/** Whether the entries change anything on the page. A blank reading ("") and an undone confirmation (false) do not. */
export function changesPage(page: BrewTimelineViewModel, entries: BrewDayDraft["entries"]): boolean {
  const filled = (model: BrewTimelineViewModel) => JSON.stringify(model, (_, value: unknown) => value === "" || value === false ? undefined : value);
  return filled({ ...page, ...entries }) !== filled(page);
}

/** The kept draft, or null when there is none. A malformed record throws; the form says so. */
export function readBrewDayDraft(saved: string | null): BrewDayDraft | null {
  return saved === null ? null : brewDayDraft.parse(JSON.parse(saved));
}
