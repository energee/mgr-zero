// lib/mgr/brew-day-draft.ts — what is entered on a planned batch's Brew day tab,
// kept in sessionStorage per actor, brewery and batch until the brew is recorded,
// so a reload or a look at another page during the brew does not lose it (#2468).
// A sibling of order-draft.ts and recipe-draft.ts: each draft has its own shape,
// so it has its own schema. A recorded batch's Add brew turn or Correct turn is kept
// here too, under its own key and against the turns it was typed over (#2730).
import { z } from "zod";
import type { CommandContextExpectation } from "@/lib/commands/registry";
import { brewCorrectionModel, brewDayLines, brewTurnModel, currentBrewRecords, type BrewDayViewModel } from "./brew-day-view";
import type { BrewIngredient, BrewTimelineViewModel } from "./brew-prep-view";
import { GRAVITY_UNITS } from "./gravity-unit";
import { materialSourceKey } from "./material-source";
import { BREW_DAY_STAGES, INGREDIENT_STAGES } from "./recipe-process-view";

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
export function changesPage<Page extends BrewTimelineViewModel | BrewDayViewModel>(page: Page, entries: Partial<Page>): boolean {
  const filled = (model: Page) => JSON.stringify(model, (_, value: unknown) => value === "" || value === false ? undefined : value);
  return filled({ ...page, ...entries }) !== filled(page);
}

/** The kept draft, or null when there is none. A malformed record throws; the form says so. */
export function readBrewDayDraft(saved: string | null): BrewDayDraft | null {
  return saved === null ? null : brewDayDraft.parse(JSON.parse(saved));
}

const brewTurnDraft = z.object({
  /** The record being corrected; absent for a new turn. */
  correctionRecordId: z.string().optional(),
  /** Only the fields someone changed; every other field starts as the turn opens (brewTurnModel, brewCorrectionModel). */
  entries: z.object({
    process: z.record(z.string(), z.string()), initialBbl: z.string(), brewedOn: z.string(),
    actuals: z.array(z.object({ key: z.string(), source: z.string(), recipeIngredientId: z.string().optional(), stage: z.enum(INGREDIENT_STAGES), qty: z.string().optional() })),
    ingredientsPending: z.boolean(), confirmEmpty: z.boolean(), correctionReason: z.string(),
  }).partial(),
  /** How many turns the batch had, and the plan's brew-day lines, when it was opened. */
  turns: z.number(), lines: z.string(),
});
/** An open turn or correction: the form as it opened, and what was changed on it since. */
export type BrewTurn = { opened: BrewDayViewModel; entries: z.infer<typeof brewTurnDraft>["entries"] };

/** A kept turn is private to this actor, brewery, batch and browser tab. */
export function brewTurnDraftKey(context: CommandContextExpectation, batchId: string) {
  return `mgr:brew-turn:${context.actorId}:${context.breweryId}:${batchId}`;
}

const turnCount = (page: BrewDayViewModel) => currentBrewRecords(page.records ?? []).length;
const planLines = (page: BrewDayViewModel) => JSON.stringify(brewDayLines(page.plan ?? {}));

/** Storage errors reach the form. */
export function writeBrewTurnDraft(storage: Pick<Storage, "setItem">, key: string, { opened, entries }: BrewTurn) {
  const { correctionRecordId } = opened;
  storage.setItem(key, JSON.stringify({ correctionRecordId, entries, turns: turnCount(opened), lines: planLines(opened) }));
}

/** The kept turn reopened on this page, or null when there is none. A correction whose record was corrected since is
 *  "changed", and so is a new turn once the batch gained a turn (it may be this one), was completed or left its tank.
 *  `newPlan`: the plan's lines are different now, so a new turn takes its ingredients from them. A malformed record
 *  throws; the form says so. */
export function readBrewTurnDraft(saved: string | null, page: BrewDayViewModel): (BrewTurn & { newPlan: boolean }) | "changed" | null {
  if (saved === null) return null;
  const { correctionRecordId, entries, turns, lines } = brewTurnDraft.parse(JSON.parse(saved));
  if (correctionRecordId) {
    const record = currentBrewRecords(page.records ?? []).find(item => item.id === correctionRecordId);
    return record ? { opened: brewCorrectionModel(page, record), entries, newPlan: false } : "changed";
  }
  if (turns !== turnCount(page) || page.completion || !page.vesselId) return "changed";
  const newPlan = lines !== planLines(page);
  if (newPlan) { delete entries.actuals; delete entries.confirmEmpty; }
  return { opened: brewTurnModel(page), entries, newPlan };
}
