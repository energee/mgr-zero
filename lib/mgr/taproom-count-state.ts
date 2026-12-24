import { z } from "zod";
import { canRetireCommandFailure } from "@/lib/commands/failure";
import type { CommandContextExpectation } from "@/lib/commands/registry";
import { packageName } from "@/lib/mgr/brand-lines";
import { bblExact } from "@/lib/volume";
import { submitReason } from "@/lib/mgr/submit-reason";
import type { TaproomLineMovementType } from "@/lib/supabase/rpc-results";

export type TaproomCountSnapshotLine = {
  bin_id: string;
  bin_name: string;
  sku_id: string;
  sku_name: string;
  brand_id: string;
  brand_name: string;
  bbl_per_unit: number;
  lot_id: string | null;
  qty_before: number;
};

export type TaproomCountSnapshot = {
  location_id: string;
  counted_on: string;
  prior_count: { id: string; counted_on: string } | null;
  revision: string;
  lines: TaproomCountSnapshotLine[];
};

type CapturedPriorCount = TaproomCountSnapshot["prior_count"];

export type TaproomCountInput = {
  locationId: string;
  countedOn: string;
  revision: string;
  lines: { binId: string; skuId: string; lotId: string | null; qtyCounted: number; disposition?: "destroyed" }[];
};

export type CountDraftLine = {
  key: string;
  binId: string;
  binName: string;
  skuId: string;
  skuName: string;
  brandId: string;
  brandName: string;
  bblPerUnit: number;
  lotId: string | null;
  qtyBefore: number;
  quantity: string;
  disposition?: "sold" | "destroyed";
};

type FrozenAttempt = { kind: "submitting" | "unknown"; requestId: string; payload: TaproomCountInput; message?: string };
/** `cleared`: moving to this worksheet dropped typed counts (restoreCount); the next change resets it. */
type CountAttempt = FrozenAttempt | { kind: "idle"; cleared?: boolean } | { kind: "stale" | "error"; message: string };
export type CountFailureKind = "unknown" | "stale" | "error";

export type TaproomCountState = {
  draft: { locationId: string; countedOn: string; priorCount: CapturedPriorCount; revision: string; lines: CountDraftLine[] };
  projection: unknown;
  attempt: CountAttempt;
};

export type TaproomCorrectionLine = {
  id: string;
  sku_name: string | null;
  bin_name: string | null;
  lot_id: string | null;
  lot_code: string | null;
  qty_before: number;
  qty_counted: number;
  movement_type?: TaproomLineMovementType;
};

export type TaproomCorrectionInput = {
  countId: string;
  corrections: { lineId: string; qtyCounted: number }[];
  reason: string;
};

type FrozenCorrectionAttempt = { kind: "submitting" | "unknown"; requestId: string; payload: TaproomCorrectionInput; message?: string };
export type TaproomCorrectionState = {
  countId: string;
  reason: string;
  lines: (TaproomCorrectionLine & { quantity: string })[];
  attempt: FrozenCorrectionAttempt | { kind: "idle" | "saved" } | { kind: "error"; message: string };
};

export function correctionStateFromReceipt(countId: string, lines: TaproomCorrectionLine[]): TaproomCorrectionState {
  return {
    countId,
    reason: "",
    lines: lines.map((line) => ({ ...line, qty_before: Number(line.qty_before), qty_counted: Number(line.qty_counted), quantity: String(Number(line.qty_counted)) })),
    attempt: { kind: "idle" },
  };
}

function correctionLocked(state: TaproomCorrectionState) {
  return state.attempt.kind === "submitting" || state.attempt.kind === "unknown" || state.attempt.kind === "saved";
}

export function updateCorrectionQuantity(state: TaproomCorrectionState, lineId: string, quantity: string): TaproomCorrectionState {
  if (correctionLocked(state)) return state;
  return { ...state, attempt: { kind: "idle" }, lines: state.lines.map((line) => line.id === lineId && line.movement_type !== "destruction" ? { ...line, quantity } : line) };
}

export function updateCorrectionReason(state: TaproomCorrectionState, reason: string): TaproomCorrectionState {
  if (correctionLocked(state)) return state;
  return { ...state, reason, attempt: { kind: "idle" } };
}

function correctionPayload(state: TaproomCorrectionState): TaproomCorrectionInput {
  const reason = state.reason.trim();
  if (!reason) throw new Error("Enter a reason for the count correction.");
  const corrections = state.lines.flatMap((line) => {
    if (line.movement_type === "destruction") return [];
    if (!/^\d+$/.test(line.quantity)) throw new Error("Correct to whole packaged units.");
    const qtyCounted = Number(line.quantity);
    if (!Number.isSafeInteger(qtyCounted)) throw new Error("Correct to whole packaged units.");
    if (qtyCounted > line.qty_before) throw new Error("A count correction cannot exceed the recorded stock before the count.");
    return qtyCounted === line.qty_counted ? [] : [{ lineId: line.id, qtyCounted }];
  });
  if (corrections.length === 0) throw new Error("Please change at least one counted quantity.");
  return { countId: state.countId, corrections, reason };
}

export function beginCorrectionAttempt(state: TaproomCorrectionState, requestId: string): TaproomCorrectionState {
  if (state.attempt.kind === "saved" || state.attempt.kind === "submitting") return state;
  if (state.attempt.kind === "unknown") return { ...state, attempt: { ...state.attempt, kind: "submitting", message: undefined } };
  return { ...state, attempt: { kind: "submitting", requestId, payload: correctionPayload(state) } };
}

export function failCorrectionAttempt(state: TaproomCorrectionState, kind: "unknown" | "error", message: string): TaproomCorrectionState {
  if (kind === "unknown" && state.attempt.kind === "submitting") return { ...state, attempt: { ...state.attempt, kind, message } };
  return { ...state, attempt: { kind: "error", message } };
}

export function completeCorrectionAttempt(state: TaproomCorrectionState): TaproomCorrectionState {
  return { ...state, attempt: { kind: "saved" } };
}

const bucketKey = (line: Pick<TaproomCountSnapshotLine, "bin_id" | "sku_id" | "lot_id">) =>
  `${line.bin_id}:${line.sku_id}:${line.lot_id ?? "untracked"}`;
const baselineChangedMessage = "A newer saved count changed the comparison baseline. Start a fresh recount.";
const savedCountMessage = "A count is already saved for this date. Open the saved count instead.";

export function countDraftFromSnapshot(snapshot: TaproomCountSnapshot, projection: unknown): TaproomCountState {
  const state: TaproomCountState = {
    draft: {
      locationId: snapshot.location_id,
      countedOn: snapshot.counted_on,
      priorCount: snapshot.prior_count,
      revision: snapshot.revision,
      lines: snapshot.lines.map((line) => ({
        key: bucketKey(line), binId: line.bin_id, binName: line.bin_name, skuId: line.sku_id, skuName: line.sku_name,
        brandId: line.brand_id, brandName: line.brand_name, bblPerUnit: Number(line.bbl_per_unit),
        lotId: line.lot_id, qtyBefore: Number(line.qty_before), quantity: "", disposition: "sold",
      })),
    },
    projection,
    attempt: { kind: "idle" },
  };
  return projectionMatchesCountDraft(state) ? state : { ...state, attempt: { kind: "stale", message: baselineChangedMessage } };
}

const keptCount = z.object({
  countedOn: z.string(), priorCountId: z.string().nullable(),
  lines: z.record(z.string(), z.object({ quantity: z.string(), qtyBefore: z.number(), disposition: z.enum(["sold", "destroyed"]).optional() })),
});
type KeptCount = z.infer<typeof keptCount>;

/** The typed counts, with the recorded stock and the starting point each was typed against. */
function keepCount({ countedOn, priorCount, lines }: TaproomCountState["draft"]): KeptCount {
  return { countedOn, priorCountId: priorCount?.id ?? null,
    lines: Object.fromEntries(lines.map(({ key, quantity, qtyBefore, disposition }) => [key, { quantity, qtyBefore, disposition }])) };
}

/** Puts kept counts back on a new worksheet. A bucket whose recorded stock changed, or that is new, is
 *  left as it was. A newer saved count or another day starts a different count, so nothing is put back.
 *  A typed count that was not put back marks the attempt `cleared`, so the page can say so, unless a count
 *  for that day or later has been saved since. */
export function restoreCount(state: TaproomCountState, kept: KeptCount): TaproomCountState {
  const { draft } = state;
  const sameCount = kept.countedOn === draft.countedOn && kept.priorCountId === (draft.priorCount?.id ?? null);
  const lines = draft.lines.map(line => {
    const typed = kept.lines[line.key];
    return sameCount && typed?.qtyBefore === line.qtyBefore ? { ...line, quantity: typed.quantity, disposition: typed.disposition } : line;
  });
  const typedCount = (entries: { quantity: string }[]) => entries.filter(entry => entry.quantity !== "").length;
  const savedSince = draft.priorCount !== null && draft.priorCount.id !== kept.priorCountId && draft.priorCount.counted_on >= kept.countedOn;
  const cleared = !savedSince && typedCount(lines) < typedCount(Object.values(kept.lines));
  return { ...state, draft: { ...draft, lines }, attempt: cleared && state.attempt.kind === "idle" ? { kind: "idle", cleared } : state.attempt };
}

/** An unfinished count is private to this actor, brewery, taproom and browser tab. */
export function countDraftKey(context: CommandContextExpectation, locationId: string) {
  return `mgr:weekly-count:${context.actorId}:${context.breweryId}:${locationId}`;
}

export function saveKeptCount(storage: Pick<Storage, "setItem">, key: string, draft: TaproomCountState["draft"]) {
  storage.setItem(key, JSON.stringify(keepCount(draft)));
}

/** A malformed record throws. */
export function readKeptCount(storage: Pick<Storage, "getItem">, key: string): KeptCount | null {
  const saved = storage.getItem(key);
  return saved === null ? null : keptCount.parse(JSON.parse(saved));
}

/** The draft's buckets by SKU, then bin, name for the screen. `row` stays the
 *  bucket's place in the snapshot: the worksheet row its printed label carries. */
export function worksheetOrder<L extends Pick<CountDraftLine, "skuName" | "binName">>(lines: L[]) {
  return lines.map((line, index) => ({ line, row: index + 1 }))
    .sort((a, b) => a.line.skuName.localeCompare(b.line.skuName) || a.line.binName.localeCompare(b.line.binName));
}

/** The worksheet under one heading per brand, brands by name. Rows keep worksheetOrder's order and printed numbers. */
export function worksheetGroups<L extends Pick<CountDraftLine, "skuName" | "binName" | "brandId" | "brandName">>(lines: L[]) {
  const groups = new Map<string, { brandId: string; brandName: string; rows: { line: L; row: number }[] }>();
  for (const entry of worksheetOrder(lines)) {
    const { brandId, brandName } = entry.line;
    const group = groups.get(brandId) ?? { brandId, brandName, rows: [] };
    group.rows.push(entry);
    groups.set(brandId, group);
  }
  return [...groups.values()].sort((a, b) => a.brandName.localeCompare(b.brandName));
}

/** What a saved count found, for its history row: units sold and destroyed, or that everything matched. */
export function countOutcome(count: { observations: number; depleted_units: number; destroyed_units: number }) {
  const found = [count.depleted_units > 0 && `${count.depleted_units} sold`, count.destroyed_units > 0 && `${count.destroyed_units} destroyed`].filter(Boolean);
  const outcome = found.length > 0 ? found : count.observations > 0 ? ["all matched"] : [];
  return [`${count.observations} counted`, ...outcome].join(" · ");
}

/** What tells one saved line from another with the same SKU: its bin when bins differ, and its lot.
 *  A reader who may not see lot codes (Taproom only) gets the worksheet row its printed label carries. */
export function savedLineDetail(line: { bin_name: string | null; lot_id: string | null; lot_code: string | null }, row: number, show: { showBin: boolean; showLotCode: boolean }) {
  const lot = line.lot_id ? (show.showLotCode && line.lot_code ? `Lot ${line.lot_code}` : `Worksheet row ${row}`) : null;
  return [show.showBin && (line.bin_name ?? "Saved bin"), lot].filter(Boolean).join(" · ");
}

// A frozen or stale count accepts no edits until it is recovered or recounted.
export function countLocked(state: TaproomCountState) {
  return state.attempt.kind === "unknown" || state.attempt.kind === "submitting" || state.attempt.kind === "stale";
}

// True when the entered quantity is a whole number of units below the recorded stock.
export function isShortage(line: Pick<CountDraftLine, "quantity" | "qtyBefore">) {
  return /^\d+$/.test(line.quantity) && Number.isSafeInteger(Number(line.quantity)) && Number(line.quantity) < line.qtyBefore;
}

/** What is wrong with one bucket's entry. A count above recorded stock is named in full, so Taproom can pass
 *  it on to Warehouse; `lot` is the bucket's lot as the reader's label shows it. */
export function countQuantityError(line: Pick<CountDraftLine, "quantity" | "qtyBefore" | "brandName" | "skuName" | "binName">, lot?: string): string | undefined {
  if (line.quantity === "") return "Count every displayed bucket explicitly, including zero.";
  if (!/^\d+$/.test(line.quantity) || !Number.isSafeInteger(Number(line.quantity))) return "Count remaining whole packaged units; a partial keg counts as one until gone.";
  const over = Number(line.quantity) - line.qtyBefore;
  if (over > 0) return `${[line.brandName, packageName(line.brandName, line.skuName), line.binName, lot].filter(Boolean).join(" · ")}: counted ${Number(line.quantity)}, recorded ${line.qtyBefore}, ${over} over. Ask Warehouse to investigate.`;
}

export function countSubmitReason(state: TaproomCountState): string | null {
  if (state.attempt.kind === "unknown") return null;
  if (state.attempt.kind === "submitting") return submitReason(["the current count to finish recording"]);
  if (state.draft.priorCount?.counted_on === state.draft.countedOn) return savedCountMessage;
  if (state.attempt.kind === "stale" || !projectionMatchesCountDraft(state)) return submitReason(["a fresh recount"]);
  // Each row says what is wrong with its own entry, so the reason only counts the buckets left.
  const lines = state.draft.lines;
  const left = lines.filter(line => countQuantityError(line)).length;
  return submitReason(left > 0 ? [`a count for ${left} of ${lines.length} buckets`] : []);
}

export function updateCountQuantity(state: TaproomCountState, key: string, quantity: string): TaproomCountState {
  if (countLocked(state)) return state;
  return { ...state, attempt: { kind: "idle" }, draft: { ...state.draft, lines: state.draft.lines.map((line) => line.key === key ? { ...line, quantity, disposition: isShortage({ quantity, qtyBefore: line.qtyBefore }) ? line.disposition : "sold" } : line) } };
}

// A disposition belongs only to a real shortage and freezes with the same request.
export function updateCountDisposition(state: TaproomCountState, key: string, disposition: "sold" | "destroyed"): TaproomCountState {
  if (countLocked(state)) return state;
  return { ...state, draft: { ...state.draft, lines: state.draft.lines.map(line =>
    line.key === key && isShortage(line) ? { ...line, disposition } : line) } };
}

type ProjectionPrior = { id: string; counted_on: string } | null;

function declaredProjectionPrior(projection: unknown): { declared: boolean; prior: ProjectionPrior } {
  if (typeof projection !== "object" || projection === null || !("prior_count" in projection)) return { declared: false, prior: null };
  return { declared: true, prior: (projection as { prior_count: ProjectionPrior }).prior_count };
}

export function projectionMatchesCountDraft(state: TaproomCountState): boolean {
  const projected = declaredProjectionPrior(state.projection);
  if (!projected.declared) return true;
  const captured = state.draft.priorCount;
  return captured === null ? projected.prior === null
    : projected.prior?.id === captured.id && projected.prior.counted_on === captured.counted_on;
}

export function replaceCountProjection(state: TaproomCountState, projection: unknown): TaproomCountState {
  const next = { ...state, projection };
  if (state.attempt.kind === "unknown" || state.attempt.kind === "submitting" || projectionMatchesCountDraft(next)) return next;
  return { ...next, attempt: { kind: "stale", message: baselineChangedMessage } };
}

type ProjectionForComparison = {
  coverage_complete?: boolean;
  unmapped_lines?: number;
  rows?: { brand_id: string; brand_name: string; expected_bbl: number }[];
};

export type CountBrandComparison = {
  brandId: string;
  brandName: string;
  expectedBbl: number | null;
  actualBbl: number | null;
  differenceBbl: number | null;
  complete: boolean;
};

export function countBrandComparison(state: TaproomCountState): CountBrandComparison[] {
  if (!projectionMatchesCountDraft(state)) return [];
  const projection = (state.projection ?? {}) as ProjectionForComparison;
  const projected = new Map((projection.rows ?? []).map((row) => [row.brand_id, row]));
  const grouped = new Map<string, { brandName: string; actualBbl: number; complete: boolean }>();
  for (const line of state.draft.lines) {
    const group = grouped.get(line.brandId) ?? { brandName: line.brandName, actualBbl: 0, complete: true };
    const valid = !countQuantityError(line);
    group.complete &&= valid;
    if (valid && line.disposition !== "destroyed") group.actualBbl += (line.qtyBefore - Number(line.quantity)) * line.bblPerUnit;
    grouped.set(line.brandId, group);
  }
  const ids = new Set([...grouped.keys(), ...projected.keys()]);
  return [...ids].map((brandId) => {
    const physical = grouped.get(brandId);
    const expectedRow = projected.get(brandId);
    const expectedBbl = expectedRow ? Number(expectedRow.expected_bbl)
      : projection.coverage_complete && Number(projection.unmapped_lines ?? 0) === 0 ? 0 : null;
    const complete = physical?.complete ?? true;
    const actualBbl = physical ? (complete ? physical.actualBbl : null) : 0;
    return {
      brandId,
      brandName: physical?.brandName ?? expectedRow!.brand_name,
      expectedBbl,
      actualBbl,
      differenceBbl: expectedBbl === null || actualBbl === null ? null : expectedBbl - actualBbl,
      complete,
    };
  }).sort((a, b) => a.brandName.localeCompare(b.brandName) || a.brandId.localeCompare(b.brandId));
}

/** Moves the count to current stock, keeping the counts that still hold (restoreCount). */
export function replaceCountSnapshot(state: TaproomCountState, snapshot: TaproomCountSnapshot, projection = state.projection): TaproomCountState {
  const next = restoreCount(countDraftFromSnapshot(snapshot, projection), keepCount(state.draft));
  // A notice not yet answered by a new count outlives a second refresh.
  const cleared = next.attempt.kind === "idle" && state.attempt.kind === "idle" && state.attempt.cleared;
  return cleared ? { ...next, attempt: { kind: "idle", cleared } } : next;
}

function payload(state: TaproomCountState): TaproomCountInput {
  const lines = state.draft.lines.map((line) => {
    const error = countQuantityError(line);
    if (error) throw new Error(error);
    const qtyCounted = Number(line.quantity);
    return { binId: line.binId, skuId: line.skuId, lotId: line.lotId, qtyCounted, ...(line.disposition === "destroyed" ? { disposition: "destroyed" as const } : {}) };
  });
  return { locationId: state.draft.locationId, countedOn: state.draft.countedOn, revision: state.draft.revision, lines };
}

export function beginCountAttempt(state: TaproomCountState, requestId: string): TaproomCountState {
  if (state.attempt.kind === "submitting" || state.attempt.kind === "stale") return state;
  if (state.attempt.kind === "unknown") return { ...state, attempt: { ...state.attempt, kind: "submitting", message: undefined } };
  if (state.draft.priorCount?.counted_on === state.draft.countedOn) throw new Error(savedCountMessage);
  if (!projectionMatchesCountDraft(state)) throw new Error(baselineChangedMessage);
  return { ...state, attempt: { kind: "submitting", requestId, payload: payload(state) } };
}

export function failCountAttempt(state: TaproomCountState, kind: "unknown" | "stale" | "error", message: string): TaproomCountState {
  if (kind === "unknown" && state.attempt.kind === "submitting") return { ...state, attempt: { ...state.attempt, kind, message } };
  if (state.attempt.kind === "stale") return { ...state, attempt: { kind: "stale", message } };
  if (!projectionMatchesCountDraft(state)) return { ...state, attempt: { kind: "stale", message: baselineChangedMessage } };
  return { ...state, attempt: { kind: kind === "unknown" ? "error" : kind, message } };
}

export function countFailureKind(status: number | null, message: string, retrying = false, code?: string): CountFailureKind {
  if (retrying) return "unknown";
  if (code === "context_changed") return "unknown";
  if (status === 409 && /stock or prior count changed; refresh and review every bucket|count today in the brewery timezone/i.test(message)) return "stale";
  return status !== null && canRetireCommandFailure(status, false, code) ? "error" : "unknown";
}

/** The expected volume ("1.5 bbl") that follows "Expected total"; null when unknown. */
export function projectionExpectedText(projection: { expected_bbl: number | null }): string | null {
  return projection.expected_bbl === null ? null : bblExact(projection.expected_bbl, 4);
}
