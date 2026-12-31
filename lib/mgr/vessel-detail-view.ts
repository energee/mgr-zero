// lib/mgr/vessel-detail-view.ts — view-model for Vessel detail (inventory and
// live), its capacity field error, and what its Save vessel still needs.
import type { ReactNode } from "react";
import type { BatchAddition } from "./cellar-addition-view";
import { formatGravity, type GravityUnit } from "./gravity-unit";
import { formatAgo } from "@/lib/date-format";
import { numberNotationError } from "@/lib/mgr/quantity-input";
import { submitReason } from "@/lib/mgr/submit-reason";
import { vesselCapacity } from "@/lib/vessel-capacity";

export type VesselReading = { id: string; at: string; temp_f: number | null; gravity_plato: number | null; ph: number | null; note: string | null };
/** A list_fermentation_readings row; `void_reason` is set only on a voided one. */
export type LoggedReading = VesselReading & { occupancy_id: string | null; vessel_name: string | null; void_reason?: string };
/** One line of ReadingHistory. `voided` is the reason a reading was voided; `action` corrects a live one. */
export type ReadingRow = { key: string; title: string; detail: string; who?: string; voided?: string; action?: ReactNode };
export const VESSEL_TYPES = ["Fermenter", "Brite", "Barrel", "Kettle", "Other"];

export function formatVesselReading(reading: VesselReading, unit: GravityUnit): string {
  return [reading.gravity_plato == null ? undefined : formatGravity(reading.gravity_plato, unit), reading.temp_f == null ? undefined : `${reading.temp_f} °F`, reading.ph == null ? undefined : `pH ${reading.ph}`, reading.note].filter(Boolean).join(" · ");
}
// One tank's newest reading and how long ago it was taken, as Batches lists it.
// The note and exact time are left out: a list line stays short, and Vessel
// detail shows both.
export function formatLatestReading(reading: VesselReading | undefined | null, unit: GravityUnit, now: Date = new Date()): string {
  return reading ? `${formatVesselReading({ ...reading, note: null }, unit)} · ${formatAgo(reading.at, now)}` : "No readings yet";
}
export type VesselDetailViewModel = {
  backHref?: string;
  title: string;
  /** The open occupancy; its row only opens the batch, so it is a row link, not a verb (#1026). */
  occupancy?: { title: string; detail: string; warning?: boolean; href?: string };
  readingHref?: string;
  /** The overdue timestamp from get_today, formatted in the brewery's zone; null means it is not overdue. */
  readingOverdueSince?: string | null;
  /** Absent on Add vessel: a vessel not saved yet has no occupancy or
   *  readings, so the view draws only its facts (#1116). */
  readings?: { history: ReadingRow[] };
  /** Every addition to the batch in the tank now, whichever tank each went into. */
  additions?: BatchAddition[];
  /** The batch the beer was split off from. Additions made before that are on its page, not in `additions`. */
  startedFrom?: { label: string; href: string };
  name: string;
  type: string;
  typeOptions: string[];
  capacity: string;
  /** Retired by delete_vessel: out of the cellar, history kept, nothing left to delete. */
  retired?: boolean;
};

/** A typed capacity the vessel cannot take, shown under the field. A blank
 *  one is not an error: the capacity is then missing (vesselReason). */
export function vesselCapacityError(capacity: string): string | undefined {
  if (capacity.trim() === "") return undefined;
  const notation = numberNotationError(capacity);
  if (notation) return notation;
  const value = Number(capacity);
  if (!Number.isFinite(value)) return "Enter a valid capacity in bbl.";
  const parsed = vesselCapacity.safeParse(value);
  return parsed.success ? undefined : parsed.error.issues[0].message;
}

/** What Save vessel waits for: a name and an exactly representable capacity, then, on a vessel already saved
 *  (`saved`, its facts as loaded), a change to one of them. */
export function vesselReason({ name, type, capacity }: { name: string; type?: string; capacity: string }, saved?: { name: string; type: string; capacity: string }): string | null {
  const missing: string[] = [];
  if (!name.trim()) missing.push("a name");
  if (capacity.trim() === "" || vesselCapacityError(capacity)) missing.push("a valid capacity");
  const unchanged = saved && name === saved.name && type === saved.type && Number(capacity) === Number(saved.capacity);
  return submitReason(missing.length || !unchanged ? missing : ["a change to the vessel"]);
}
