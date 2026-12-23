// lib/mgr/schedule-batch-view.ts — view-model for the New batch sheet, and
// what its Schedule batch still needs.
import { numberNotationError } from "@/lib/mgr/quantity-input";
import { submitReason } from "@/lib/mgr/submit-reason";
import { isPastDay } from "@/lib/date-format";

export type ScheduleBatchViewModel = {
  recipeId?: string;
  recipe: string;
  recipeOptions: { id: string; label: string }[];
  brandId?: string;
  brand: string;
  brandOptions: { id: string; label: string }[];
  plannedBbl: string;
  date: string;
  today?: string;
  note: string;
  recipesHref?: string;
  /** null means this role cannot create a brand. */
  brandsHref?: string | null;
};

/** Mirrors schedule_batch's positive numeric(10,3) barrel bounds: a value that rounds to 0 at three decimals
 *  (below 0.0005) would fail `planned_bbl > 0`. */
export function plannedBarrelsError(value: string): string | undefined {
  const notation = numberNotationError(value);
  if (notation) return notation;
  const barrels = Number(value);
  if (!Number.isFinite(barrels) || barrels <= 0) return "Enter planned barrels above zero.";
  if (Math.round(barrels * 1000) === 0) return "Enter at least 0.001 barrels; planned barrels are stored to three decimal places.";
  if (barrels > 9_999_999.999) return "Enter at most 9,999,999.999 barrels.";
}

/** Only the date and planned barrels commit the slot; brand and recipe are optional intent. */
export function scheduleBatchReason({ date, plannedBbl }: { date: string; plannedBbl: string }): string | null {
  const missing: string[] = [];
  if (!date) missing.push("a date");
  if (plannedBarrelsError(plannedBbl)) missing.push("planned barrels above zero");
  return submitReason(missing);
}

/** Planning in the past is legal; distinguish intent from a recorded brew day. */
export function pastPlanWarning(date: string, today?: string): string | undefined {
  if (!isPastDay(date, today)) return undefined;
  return "This planned date is in the past for your brewery. You can save this plan; it does not record a brew day or change Brewed on.";
}

/** The brand New batch holds after a recipe pick: the one already chosen, else the recipe's own (#1508). */
export const brandAfterRecipePick = (chosen: string, recipeBrandId: string | null | undefined) => chosen || recipeBrandId || "";
