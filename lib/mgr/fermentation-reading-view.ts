import { READING_BOUNDS } from "@/lib/composer/offline-policy";
import { breweryDate, dateTimeInputInstant, formatDate } from "@/lib/date-format";
import { formatGravity, INVALID_GRAVITY, gravityUnitShort, parseGravity, type GravityUnit } from "./gravity-unit";
import { isNumber, numberNotationError } from "./quantity-input";
import { submitReason } from "./submit-reason";
import type { VesselReading } from "./vessel-detail-view";
import { sgToPlato } from "@/lib/recipe-gravity";

/** Warn about hydrometer-style text in a Plato field without changing or rejecting a valid low reading. */
export function gravityUnitHint(value: string, unit: GravityUnit): string | undefined {
  const text = value.trim();
  if (unit !== "plato" || !/^[01]\.\d{3}$/.test(text)) return undefined;
  const sg = Number(text);
  if (sg < 0.990 || sg > 1.200) return undefined;
  return `Looks like specific gravity. ${text} is about ${sgToPlato(sg).toFixed(1)} °P.`;
}

/** Why a tank takes no reading at `observedAt` (brewery wall-clock text), as record_fermentation_reading refuses it: more
 *  than ten minutes ahead, or before the day the tank took the beer. `instant` is the moment the text was filled from,
 *  which tells apart the two times of an hour the clocks repeat. */
export function readingTimeError(observedAt: string, { timeZone, startedAt, instant }: { timeZone: string; startedAt: string; instant?: string }): string | undefined {
  let at: number;
  // An empty time has its own reason, and saving explains one the clocks skip or repeat.
  try { at = Date.parse(dateTimeInputInstant(observedAt, timeZone, instant)); } catch { return undefined; }
  const now = Date.now(), day = (time: number) => breweryDate(timeZone, new Date(time));
  if (at > now + 10 * 60_000) return "Enter a time that is not in the future.";
  // A tank whose start is dated ahead still takes a reading now.
  const firstDay = day(Math.min(Date.parse(startedAt), now));
  return day(at) < firstDay ? `Enter a time on or after ${formatDate(firstDay)}, the day the tank took this beer.` : undefined;
}

/** One parse drives field errors, readiness and the fresh outbox payload. `timeError` is readingTimeError's; a
 *  correction leaves it out, so a reading already misdated can still be corrected. */
export function readingValidation(values: { observedAt: string; tempF: string; gravity: string; ph: string }, unit: GravityUnit, timeError?: string) {
  const parsedGravity = parseGravity(values.gravity, unit);
  const gravityPlato = typeof parsedGravity === "number" ? parsedGravity : undefined;
  const tempF = Number(values.tempF);
  const ph = values.ph.trim() === "" ? undefined : Number(values.ph);
  const gravityHelp = unit === "sg"
    ? "Enter a gravity like 1.050 or 1050, or leave it blank."
    // The field's ⓘ already says negative °P is valid, so the error does not repeat it.
    : "Enter a gravity in °P like 12.5, or leave it blank.";
  const errors = {
    observedAt: timeError,
    tempF: !isNumber(values.tempF) || tempF < READING_BOUNDS.tempF.min || tempF > READING_BOUNDS.tempF.max
      ? numberNotationError(values.tempF) ?? "Enter a temperature from 25 to 212 °F."
      : undefined,
    gravity: parsedGravity === INVALID_GRAVITY ? gravityHelp : undefined,
    ph: ph !== undefined && (!isNumber(values.ph) || ph < READING_BOUNDS.ph.min || ph > READING_BOUNDS.ph.max)
      ? numberNotationError(values.ph) ?? "Enter a pH from 0 to 14, or leave it blank."
      : undefined,
  };
  const reason = submitReason([
    ...(!values.observedAt ? ["an observation time"] : []),
    ...(errors.observedAt ? ["a valid observation time"] : []),
    ...(errors.tempF ? ["a temperature from 25 to 212 °F"] : []),
    ...(errors.gravity ? [`a valid gravity in ${gravityUnitShort(unit)} or a blank gravity`] : []),
    ...(errors.ph ? ["a pH from 0 to 14, or a blank pH"] : []),
  ]);
  return {
    errors,
    reason,
    gravityPlato,
    measurements: reason ? null : { tempF, gravityPlato, ph },
  };
}

type CorrectionValues = { tempF: string; gravity: string; ph: string; note: string };

/** A logged reading as its Correct sheet's starting text. */
export const correctionValues = (reading: VesselReading, unit: GravityUnit): CorrectionValues => ({
  tempF: reading.temp_f?.toString() ?? "", ph: reading.ph?.toString() ?? "", note: reading.note ?? "",
  gravity: reading.gravity_plato === null ? "" : unit === "sg" ? formatGravity(reading.gravity_plato, unit) : String(reading.gravity_plato),
});

/** The right values for a logged reading, as void_fermentation_reading's `replacement`: null while `reason` holds.
 *  Any one measurement is enough, and something must differ from the saved reading. */
export function readingCorrection(values: CorrectionValues, reading: VesselReading, unit: GravityUnit) {
  const initial = correctionValues(reading, unit);
  const { errors: fieldErrors, gravityPlato } = readingValidation({ ...values, observedAt: reading.at }, unit);
  const errors = { ...fieldErrors, tempF: values.tempF.trim() ? fieldErrors.tempF : undefined };
  const reason = submitReason([
    ...(Object.values(errors).some(Boolean) ? ["valid measurements"] : []),
    ...([values.tempF, values.gravity, values.ph].some(value => value.trim()) ? [] : ["a temperature, gravity or pH"]),
    ...((Object.keys(initial) as (keyof CorrectionValues)[]).some(key => values[key] !== initial[key]) ? [] : ["a changed value"]),
  ]);
  const typed = (value: string) => value.trim() ? Number(value) : undefined;
  return { errors, reason, replacement: reason ? null : {
    tempF: typed(values.tempF), ph: typed(values.ph), note: values.note.trim() || undefined,
    // SG text is rounded, so an untouched gravity goes back as it was stored.
    gravityPlato: values.gravity === initial.gravity ? reading.gravity_plato ?? undefined : gravityPlato,
  } };
}

/** Where the reading sheet goes when it closes: the page it was opened from
 *  (`?from=` — Cellar, Batches, or one batch), else the tank's Vessel detail.
 *  Only those app paths are accepted, so the link cannot send anyone off-site (#1508). */
export function readingReturnHref(from: string | string[] | undefined, vesselId: string): string {
  return typeof from === "string" && /^\/(cellar|batches(\/[0-9a-f-]{36})?)$/.test(from) ? from : `/cellar/vessels/${vesselId}`;
}

/** Save and next tank's destination: that tank's reading sheet, keeping this sheet's `?from=` so the round still closes
 *  where it began. readingReturnHref checks the value again on the next page. */
export function nextReadingHref(from: string | string[] | undefined, occupancyId: string): string {
  return `/cellar/${occupancyId}/reading${typeof from === "string" ? `?from=${encodeURIComponent(from)}` : ""}`;
}
