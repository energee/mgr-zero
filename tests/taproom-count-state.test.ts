import { describe, expect, it } from "vitest";
import { packageName } from "@/lib/mgr/brand-lines";
import {
  beginCorrectionAttempt,
  beginCountAttempt,
  countBrandComparison,
  countDraftFromSnapshot,
  countFailureKind,
  countQuantityError,
  countSubmitReason,
  completeCorrectionAttempt,
  correctionStateFromReceipt,
  failCorrectionAttempt,
  failCountAttempt,
  projectionMatchesCountDraft,
  projectionExpectedText,
  replaceCountProjection,
  readKeptCount,
  replaceCountSnapshot,
  restoreCount,
  saveKeptCount,
  updateCorrectionQuantity,
  updateCorrectionReason,
  updateCountQuantity,
  updateCountDisposition,
  worksheetOrder,
  worksheetGroups,
  countOutcome,
  savedLineDetail,
} from "@/lib/mgr/taproom-count-state";

const ids = {
  location: "00000000-0000-4000-8000-000000000001",
  bin: "00000000-0000-4000-8000-000000000002",
  sku: "00000000-0000-4000-8000-000000000003",
  lot: "00000000-0000-4000-8000-000000000004",
};
const snapshot = {
  location_id: ids.location,
  counted_on: "2026-09-08",
  prior_count: { id: "00000000-0000-4000-8000-000000000005", counted_on: "2026-09-01" },
  revision: "revision-one",
  lines: [
    { bin_id: ids.bin, bin_name: "Cold", sku_id: ids.sku, sku_name: "Hazy half", brand_id: "brand-hazy", brand_name: "Hazy", bbl_per_unit: .5, lot_id: ids.lot, qty_before: 4 },
    { bin_id: ids.bin, bin_name: "Cold", sku_id: ids.sku, sku_name: "Hazy half", brand_id: "brand-hazy", brand_name: "Hazy", bbl_per_unit: .5, lot_id: null, qty_before: 2 },
  ],
};

describe("taproom count controlled state", () => {
  it("blocks a fresh aligned same-day worksheet in favor of its saved count", () => {
    const prior = { id: "saved-today", counted_on: snapshot.counted_on };
    let state = countDraftFromSnapshot({ ...snapshot, prior_count: prior }, { prior_count: prior });
    for (const line of state.draft.lines) state = updateCountQuantity(state, line.key, String(line.qtyBefore));
    expect(projectionMatchesCountDraft(state)).toBe(true);
    expect(countSubmitReason(state)).toMatch(/already saved.*saved count/i);
    expect(() => beginCountAttempt(state, "new-request")).toThrow(/already saved.*saved count/i);

    const nextDay = countDraftFromSnapshot({ ...snapshot, prior_count: prior, counted_on: "2026-09-09", lines: [] }, { prior_count: prior });
    expect(countSubmitReason(nextDay)).toBeNull();
    expect(beginCountAttempt(nextDay, "next-day").attempt.kind).toBe("submitting");
  });

  it("keeps an uncertain original request recoverable when today's saved count becomes visible", () => {
    let state = countDraftFromSnapshot(snapshot, { prior_count: snapshot.prior_count });
    for (const line of state.draft.lines) state = updateCountQuantity(state, line.key, String(line.qtyBefore));
    const started = beginCountAttempt(state, "original-request");
    state = failCountAttempt(started, "unknown", "No response");
    state = replaceCountProjection(state, { prior_count: { id: "saved-today", counted_on: snapshot.counted_on } });
    expect(countSubmitReason(state)).toBeNull();
    expect(beginCountAttempt(state, "replacement-request").attempt).toEqual(started.attempt);
  });

  it("#814 sends only destroyed disposition and freezes it with the request", () => {
    let state = countDraftFromSnapshot(snapshot, null);
    const [tracked, untracked] = state.draft.lines;
    state = updateCountQuantity(state, tracked.key, "2");
    state = updateCountQuantity(state, untracked.key, "2");
    state = updateCountDisposition(state, tracked.key, "destroyed");
    const frozen = beginCountAttempt(state, crypto.randomUUID());
    expect(frozen.attempt).toMatchObject({ payload: { lines: [
      { qtyCounted: 2, disposition: "destroyed" }, { qtyCounted: 2 },
    ] } });
    expect(updateCountDisposition(frozen, tracked.key, "sold")).toBe(frozen);
    const unknown = failCountAttempt(frozen, "unknown", "No response");
    expect(updateCountDisposition(unknown, tracked.key, "sold")).toBe(unknown);
    expect(updateCountQuantity(state, tracked.key, "4").draft.lines[0].disposition).toBe("sold");
    expect(updateCountQuantity(state, tracked.key, "invalid").draft.lines[0].disposition).toBe("sold");
  });
  it("#814 omits destroyed lines from correction requests", () => {
    let state = correctionStateFromReceipt("count", [
      { id: "destroyed", sku_name: "Keg", bin_name: "Cold", lot_id: null, lot_code: null, qty_before: 7, qty_counted: 5, movement_type: "destruction" },
      { id: "sold", sku_name: "Keg", bin_name: "Cold", lot_id: null, lot_code: null, qty_before: 7, qty_counted: 5, movement_type: "depletion" },
    ]);
    expect(updateCorrectionQuantity(state, "destroyed", "6").lines[0].quantity).toBe("5");
    state = updateCorrectionQuantity(state, "sold", "6");
    state = updateCorrectionReason(state, "Miscount");
    expect(beginCorrectionAttempt(state, "request").attempt).toMatchObject({ payload: { corrections: [{ lineId: "sold", qtyCounted: 6 }] } });
  });

  it("freezes a correction request and sends only increased lines on an exact retry", () => {
    const lineIds = [
      "00000000-0000-4000-8000-000000000011",
      "00000000-0000-4000-8000-000000000012",
    ];
    let state = correctionStateFromReceipt("00000000-0000-4000-8000-000000000010", [
      { id: lineIds[0], sku_name: "Hazy half", bin_name: "Cold", lot_id: ids.lot, lot_code: "L-260901-HZ", qty_before: 7, qty_counted: 2 },
      { id: lineIds[1], sku_name: "Pils case", bin_name: "Shelf", lot_id: null, lot_code: null, qty_before: 6, qty_counted: 5 },
    ]);
    state = updateCorrectionQuantity(state, lineIds[0], "4");
    state = updateCorrectionReason(state, " Misread the tally ");
    state = beginCorrectionAttempt(state, "00000000-0000-4000-8000-000000000013");
    const frozen = state.attempt;

    expect(frozen).toMatchObject({
      kind: "submitting",
      requestId: "00000000-0000-4000-8000-000000000013",
      payload: {
        countId: "00000000-0000-4000-8000-000000000010",
        corrections: [{ lineId: lineIds[0], qtyCounted: 4 }],
        reason: "Misread the tally",
      },
    });
    state = failCorrectionAttempt(state, "unknown", "No response received");
    state = updateCorrectionQuantity(state, lineIds[0], "6");
    state = updateCorrectionReason(state, "Different reason");
    state = beginCorrectionAttempt(state, "00000000-0000-4000-8000-000000000014");
    expect(state.attempt).toEqual(frozen);
    const saved = completeCorrectionAttempt(state);
    expect(saved.attempt).toEqual({ kind: "saved" });
    expect(updateCorrectionQuantity(saved, lineIds[0], "6")).toBe(saved);
    expect(updateCorrectionReason(saved, "Different reason")).toBe(saved);
    expect(beginCorrectionAttempt(saved, "00000000-0000-4000-8000-000000000014")).toBe(saved);
  });

  it("requires a reason and at least one whole changed quantity within recorded stock", () => {
    const line = { id: "00000000-0000-4000-8000-000000000011", sku_name: "Hazy half", bin_name: "Cold", lot_id: null, lot_code: null, qty_before: 7, qty_counted: 2 };
    let state = correctionStateFromReceipt("00000000-0000-4000-8000-000000000010", [line]);
    expect(() => beginCorrectionAttempt(state, crypto.randomUUID())).toThrow(/reason/);
    state = updateCorrectionReason(state, "Tally error");
    expect(() => beginCorrectionAttempt(state, crypto.randomUUID())).toThrow(/change/);
    for (const [quantity, message] of [["-1", /whole/], ["7.5", /whole/], ["8", /recorded stock/]] as const) {
      const changed = updateCorrectionQuantity(state, line.id, quantity);
      expect(() => beginCorrectionAttempt(changed, crypto.randomUUID())).toThrow(message);
    }
  });

  it("#1639 freezes decreased and formerly matching lines alongside increases", () => {
    let state = correctionStateFromReceipt("count", [
      { id: "high", sku_name: "Keg", bin_name: "Cold", lot_id: null, lot_code: null, qty_before: 7, qty_counted: 5, movement_type: "depletion" },
      { id: "matching", sku_name: "Case", bin_name: "Shelf", lot_id: null, lot_code: null, qty_before: 5, qty_counted: 5, movement_type: null },
      { id: "low", sku_name: "Keg", bin_name: "Cold", lot_id: null, lot_code: null, qty_before: 7, qty_counted: 2, movement_type: "depletion" },
    ]);
    state = updateCorrectionQuantity(state, "high", "3");
    state = updateCorrectionQuantity(state, "matching", "0");
    state = updateCorrectionQuantity(state, "low", "4");
    state = updateCorrectionReason(state, "Rechecked the tally");
    const started = beginCorrectionAttempt(state, "request");
    expect(started.attempt).toMatchObject({ payload: { corrections: [
      { lineId: "high", qtyCounted: 3 }, { lineId: "matching", qtyCounted: 0 }, { lineId: "low", qtyCounted: 4 },
    ] } });
    const unknown = failCorrectionAttempt(started, "unknown", "No response");
    expect(updateCorrectionQuantity(unknown, "high", "1")).toBe(unknown);
    expect(beginCorrectionAttempt(unknown, "different").attempt).toEqual(started.attempt);
  });

  it("keeps exact bucket identity and the original revision through edits and a separate projection refresh", () => {
    let state = countDraftFromSnapshot(snapshot, { expected_bbl: null, reason: "no_pos_coverage" });
    const keys = state.draft.lines.map((line) => line.key);
    state = updateCountQuantity(state, keys[0], "3");
    state = updateCountQuantity(state, keys[1], "0");
    state = replaceCountProjection(state, { expected_bbl: 1.5, reason: null });

    expect(state.draft).toMatchObject({ locationId: ids.location, countedOn: "2026-09-08", revision: "revision-one" });
    expect(state.draft.lines.map((line) => ({ key: line.key, binId: line.binId, skuId: line.skuId, lotId: line.lotId, quantity: line.quantity })))
      .toEqual([
        { key: keys[0], binId: ids.bin, skuId: ids.sku, lotId: ids.lot, quantity: "3" },
        { key: keys[1], binId: ids.bin, skuId: ids.sku, lotId: null, quantity: "0" },
      ]);
  });

  it("freezes an unknown attempt and retries its exact request ID and payload", () => {
    let state = countDraftFromSnapshot(snapshot, null);
    for (const line of state.draft.lines) state = updateCountQuantity(state, line.key, String(line.qtyBefore));
    state = beginCountAttempt(state, "00000000-0000-4000-8000-000000000006");
    const frozen = state.attempt;
    state = failCountAttempt(state, "unknown", "No response received");
    const unknown = state.attempt;
    state = replaceCountProjection(state, {
      expected_bbl: 1,
      prior_count: {
        id: "00000000-0000-4000-8000-000000000099",
        counted_on: "2026-09-08",
        created_at: "2026-09-08T23:00:00Z",
      },
    });

    expect(projectionMatchesCountDraft(state)).toBe(false);
    expect(state.attempt).toEqual(unknown);
    state = updateCountQuantity(state, state.draft.lines[0].key, "1");
    state = beginCountAttempt(state, "00000000-0000-4000-8000-000000000007");

    expect(state.attempt).toEqual(frozen);
  });

  it("keeps a post-commit 500 and other uncertain failures frozen while definitive validation unlocks a fresh request", () => {
    for (const status of [408, 429, 500, 502]) expect(countFailureKind(status, "request not confirmed")).toBe("unknown");
    expect(countFailureKind(409, "count today in the brewery timezone; historical counts cannot use current stock")).toBe("stale");
    expect(countFailureKind(409, "count today in the brewery timezone; historical counts cannot use current stock", false, "context_changed")).toBe("unknown");
    let state = countDraftFromSnapshot(snapshot, null);
    for (const line of state.draft.lines) state = updateCountQuantity(state, line.key, String(line.qtyBefore));
    state = beginCountAttempt(state, "00000000-0000-4000-8000-000000000006");
    const frozen = state.attempt.kind === "submitting" ? state.attempt : null;
    state = failCountAttempt(state, countFailureKind(500, "database error"), "database error");
    expect(state.attempt).toMatchObject({ kind: "unknown", requestId: frozen?.requestId, payload: frozen?.payload });

    state = beginCountAttempt(state, "00000000-0000-4000-8000-000000000099");
    expect(state.attempt).toMatchObject({ kind: "submitting", requestId: frozen?.requestId, payload: frozen?.payload });
    state = failCountAttempt(state, countFailureKind(400, "invalid count", true), "invalid count");
    expect(state.attempt).toMatchObject({ kind: "unknown", requestId: frozen?.requestId, payload: frozen?.payload });

    let validation = countDraftFromSnapshot(snapshot, null);
    for (const line of validation.draft.lines) validation = updateCountQuantity(validation, line.key, String(line.qtyBefore));
    validation = beginCountAttempt(validation, "00000000-0000-4000-8000-000000000007");
    validation = failCountAttempt(validation, countFailureKind(400, "invalid count"), "invalid count");
    expect(validation.attempt).toMatchObject({ kind: "error" });
    validation = updateCountQuantity(validation, validation.draft.lines[0].key, "0");
    expect(validation.attempt).toEqual({ kind: "idle" });
    expect(validation.draft.lines[0].quantity).toBe("0");
  });

  it("keeps a concurrent projection mismatch locked when submission ends in a definitive error", () => {
    const aligned = { prior_count: snapshot.prior_count, expected_bbl: 1, rows: [] };
    let state = countDraftFromSnapshot(snapshot, aligned);
    for (const line of state.draft.lines) state = updateCountQuantity(state, line.key, String(line.qtyBefore));
    state = beginCountAttempt(state, "00000000-0000-4000-8000-000000000006");
    const mismatched = {
      ...aligned,
      prior_count: { id: "00000000-0000-4000-8000-000000000099", counted_on: "2026-09-08" },
    };
    state = replaceCountProjection(state, mismatched);

    expect(state.attempt).toMatchObject({ kind: "submitting" });
    expect(projectionMatchesCountDraft(state)).toBe(false);
    const submitting = state.attempt;
    const unknown = failCountAttempt(state, "unknown", "No response received");
    expect(unknown.projection).toBe(mismatched);
    expect(unknown.attempt).toMatchObject({ ...submitting, kind: "unknown" });

    state = failCountAttempt(state, "error", "A count already exists for this date");

    expect(state.projection).toBe(mismatched);
    expect(state.attempt).toMatchObject({ kind: "stale" });
    expect(updateCountQuantity(state, state.draft.lines[0].key, "0")).toBe(state);
  });

  it("makes stale state explicit and blanks a recount whose recorded stock all changed", () => {
    let state = countDraftFromSnapshot(snapshot, null);
    for (const line of state.draft.lines) state = updateCountQuantity(state, line.key, "0");
    state = beginCountAttempt(state, "00000000-0000-4000-8000-000000000006");
    state = failCountAttempt(state, "stale", "Stock changed while you counted");
    expect(state.attempt).toMatchObject({ kind: "stale" });
    const stale = state;
    state = updateCountQuantity(state, state.draft.lines[0].key, "1");
    expect(state).toBe(stale);
    expect(state.attempt).toMatchObject({ kind: "stale" });
    state = failCountAttempt(state, "error", "Could not load fresh stock");
    expect(state.attempt).toMatchObject({ kind: "stale", message: "Could not load fresh stock" });

    const fresh = { ...snapshot, revision: "revision-two", lines: snapshot.lines.map((line) => ({ ...line, qty_before: 3 })) };
    state = replaceCountSnapshot(state, fresh);
    expect(state).toMatchObject({ attempt: { kind: "idle" }, cleared: true });
    expect(state.draft.revision).toBe("revision-two");
    expect(state.draft.lines.map((line) => line.quantity)).toEqual(["", ""]);
  });

  it("says counts were cleared when a corrected last count clears them by way of the stale state", () => {
    const corrected = { ...snapshot, prior_count: { ...snapshot.prior_count, id: "corrected" } };
    const blank = countDraftFromSnapshot(snapshot, { prior_count: snapshot.prior_count });
    const typed = updateCountQuantity(blank, blank.draft.lines[0].key, "3");
    const stale = replaceCountSnapshot(typed, corrected);
    expect(stale.attempt.kind).toBe("stale");
    const refreshed = replaceCountSnapshot(stale, corrected, { prior_count: corrected.prior_count });
    expect(refreshed).toMatchObject({ attempt: { kind: "idle" }, cleared: true });
    expect(updateCountQuantity(refreshed, refreshed.draft.lines[0].key, "3").cleared).toBe(false);
  });

  it("stops saying counts were cleared once the blanked bucket leaves the worksheet", () => {
    let state = countDraftFromSnapshot(snapshot, { prior_count: snapshot.prior_count });
    for (const { key } of state.draft.lines) state = updateCountQuantity(state, key, "1");
    const [changed, ...others] = snapshot.lines;
    state = replaceCountSnapshot(state, { ...snapshot, revision: "two", lines: [{ ...changed, qty_before: changed.qty_before - 1 }, ...others] });
    expect(state.cleared).toBe(true);
    state = replaceCountSnapshot(state, { ...snapshot, revision: "three", lines: others });
    expect(state.draft.lines.map(line => line.quantity)).toEqual(others.map(() => "1"));
    expect(state.cleared).toBe(false);
  });

  it("says nothing when the only counted bucket lost has left the worksheet", () => {
    const blank = countDraftFromSnapshot(snapshot, { prior_count: snapshot.prior_count });
    const typed = updateCountQuantity(blank, blank.draft.lines[0].key, "3");
    expect(replaceCountSnapshot(typed, { ...snapshot, revision: "two", lines: snapshot.lines.slice(1) }).cleared).toBe(false);
  });

  it("keeps every entry whose bucket and recorded stock are unchanged when stock changes, and blanks the others", () => {
    let state = countDraftFromSnapshot(snapshot, null);
    const [tracked, untracked] = state.draft.lines.map(line => line.key);
    state = updateCountDisposition(updateCountQuantity(state, tracked, "3"), tracked, "destroyed");
    state = updateCountQuantity(state, untracked, "2");
    const moved = { ...snapshot, revision: "revision-two", lines: [
      { ...snapshot.lines[0], bin_id: "new-bin", qty_before: 1 }, snapshot.lines[0], { ...snapshot.lines[1], qty_before: 3 },
    ] };
    state = replaceCountSnapshot(failCountAttempt(state, "stale", "Stock changed"), moved);
    expect(state).toMatchObject({ attempt: { kind: "idle" }, cleared: true });
    expect(state.draft.revision).toBe("revision-two");
    expect(state.draft.lines.map(({ quantity, disposition }) => [quantity, disposition])).toEqual([["", "sold"], ["3", "destroyed"], ["", "sold"]]);
    expect(countSubmitReason(state)).toBe("Still needed: a count for 2 of 3 buckets.");
  });

  it.each([
    ["a newer saved count", { prior_count: { id: "newer", counted_on: "2026-09-07" } }],
    ["a new brewery day", { counted_on: "2026-09-09" }],
  ])("keeps no entry across %s, because the count starts from something else", (_name, change) => {
    const state = updateCountQuantity(countDraftFromSnapshot(snapshot, null), countDraftFromSnapshot(snapshot, null).draft.lines[0].key, "3");
    expect(replaceCountSnapshot(state, { ...snapshot, ...change }).draft.lines.map(line => line.quantity)).toEqual(["", ""]);
  });

  it("gives back a count kept in the tab, under the same rule", () => {
    const tab = new Map<string, string>();
    const storage = { getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => { tab.set(key, value); } };
    const blank = countDraftFromSnapshot(snapshot, null);
    expect(readKeptCount(storage, "count")).toBeNull();
    saveKeptCount(storage, "count", updateCountQuantity(blank, blank.draft.lines[0].key, "3").draft);
    const kept = readKeptCount(storage, "count")!;
    expect(restoreCount(blank, kept).draft.lines.map(line => line.quantity)).toEqual(["3", ""]);
    const drained = countDraftFromSnapshot({ ...snapshot, lines: [{ ...snapshot.lines[0], qty_before: 3 }] }, null);
    expect(restoreCount(drained, kept).draft.lines.map(line => line.quantity)).toEqual([""]);
  });

  it("submits the physical excess without offsetting another bucket's sales", () => {
    let state = countDraftFromSnapshot(snapshot, null);
    state = updateCountQuantity(state, state.draft.lines[0].key, "6");
    state = updateCountQuantity(state, state.draft.lines[1].key, "1");
    expect(countSubmitReason(state)).toBeNull();
    expect(countBrandComparison(state)).toMatchObject([{ complete: true, actualBbl: .5 }]);
    expect(beginCountAttempt(state, "request").attempt).toMatchObject({ payload: { lines: [{ qtyCounted: 6 }, { qtyCounted: 1 }] } });
  });

  it("preserves the captured prior count through aligned projection refresh and rejects a newer baseline", () => {
    const aligned = { prior_count: { ...snapshot.prior_count!, created_at: "2026-09-01T23:00:00Z" }, expected_bbl: 1, rows: [] };
    let state = countDraftFromSnapshot(snapshot, aligned);
    state = updateCountQuantity(state, state.draft.lines[0].key, "3");
    state = replaceCountProjection(state, { ...aligned, expected_bbl: 2, as_of: "2026-09-08T22:00:00Z" });
    expect(state.draft.priorCount).toEqual(snapshot.prior_count);
    expect(state.draft.revision).toBe("revision-one");
    expect(state.draft.lines[0].quantity).toBe("3");
    expect(projectionMatchesCountDraft(state)).toBe(true);

    state = replaceCountProjection(state, { ...aligned, prior_count: { id: "00000000-0000-4000-8000-000000000099", counted_on: "2026-09-08", created_at: "2026-09-08T23:00:00Z" } });
    expect(projectionMatchesCountDraft(state)).toBe(false);
    expect(state.attempt).toMatchObject({ kind: "stale" });
    expect(state.draft.priorCount).toEqual(snapshot.prior_count);
    expect(state.draft.lines[0].quantity).toBe("3");
  });

  it.each(["", "-1", "1.5", "1e1", "9007199254740992"])("#1117 projects the existing payload boundary for %j into field and submit errors", (quantity) => {
    let state = countDraftFromSnapshot(snapshot, null);
    for (const line of state.draft.lines) state = updateCountQuantity(state, line.key, String(line.qtyBefore));
    state = updateCountQuantity(state, state.draft.lines[0].key, quantity);
    const error = countQuantityError(state.draft.lines[0]);
    expect(error).toBeTypeOf("string");
    expect(countSubmitReason(state)).not.toBeNull();
    expect(() => beginCountAttempt(state, "request")).toThrow(error!);
  });

  it("#1117 permits explicit zero, the recorded bound, and the empty zero observation", () => {
    let state = countDraftFromSnapshot(snapshot, null);
    state = updateCountQuantity(state, state.draft.lines[0].key, "0");
    state = updateCountQuantity(state, state.draft.lines[1].key, "2");
    expect(state.draft.lines.map(line => countQuantityError(line))).toEqual([undefined, undefined]);
    expect(countSubmitReason(state)).toBeNull();
    expect(beginCountAttempt(state, "request").attempt).toMatchObject({ kind: "submitting", payload: { lines: [{ qtyCounted: 0 }, { qtyCounted: 2 }] } });
    const empty = countDraftFromSnapshot({ ...snapshot, lines: [] }, null);
    expect(countSubmitReason(empty)).toBeNull();
    expect(beginCountAttempt(empty, "empty").attempt).toMatchObject({ payload: { lines: [] } });
  });

  it("#1117 gates stale and submitting drafts but never revalidates a frozen uncertain retry", () => {
    let state = countDraftFromSnapshot(snapshot, null);
    for (const line of state.draft.lines) state = updateCountQuantity(state, line.key, "0");
    const submitting = beginCountAttempt(state, "original");
    expect(beginCountAttempt(submitting, "duplicate")).toBe(submitting);
    expect(countSubmitReason(submitting)).not.toBeNull();
    const stale = failCountAttempt(submitting, "stale", "Stock changed");
    expect(countSubmitReason(stale)).not.toBeNull();
    expect(beginCountAttempt(stale, "stale")).toBe(stale);
    const unknown = failCountAttempt(submitting, "unknown", "No response");
    const mutated = { ...unknown, draft: { ...unknown.draft, lines: unknown.draft.lines.map(line => ({ ...line, quantity: "-1" })) } };
    expect(countSubmitReason(mutated)).toBeNull();
    expect(beginCountAttempt(mutated, "replacement").attempt).toEqual(submitting.attempt);
  });

  it("requires every bucket explicitly and refuses fractions before a request exists", () => {
    let state = countDraftFromSnapshot(snapshot, null);
    state = updateCountQuantity(state, state.draft.lines[0].key, "4");
    expect(() => beginCountAttempt(state, crypto.randomUUID())).toThrow(/every displayed bucket/);
    state = updateCountQuantity(state, state.draft.lines[1].key, "1.5");
    expect(() => beginCountAttempt(state, crypto.randomUUID())).toThrow(/whole packaged units/);
  });

  it("keeps unavailable expected consumption blank while preserving a proven zero", () => {
    expect(projectionExpectedText({ expected_bbl: null })).toBeNull();
    // "Expected total 0 bbl": the label already says expected (#1037).
    expect(projectionExpectedText({ expected_bbl: 0 })).toBe("0 bbl");
  });

  it("groups explicitly entered package depletion by brand and keeps an incomplete draft blank", () => {
    const multiSku = { ...snapshot, lines: [...snapshot.lines,
      { ...snapshot.lines[0], sku_id: "00000000-0000-4000-8000-000000000007", sku_name: "Hazy case", lot_id: null, qty_before: 5, bbl_per_unit: .0645 },
    ] };
    const projection = { expected_bbl: 1.0645, coverage_complete: true, unmapped_lines: 0,
      rows: [{ brand_id: "brand-hazy", brand_name: "Hazy", expected_bbl: 1.0645 }] };
    let state = countDraftFromSnapshot(multiSku, projection);
    expect(countBrandComparison(state)).toEqual([{ brandId: "brand-hazy", brandName: "Hazy", expectedBbl: 1.0645,
      actualBbl: null, differenceBbl: null, complete: false }]);
    const quantities = ["3", "2", "4"];
    state.draft.lines.forEach((line, index) => { state = updateCountQuantity(state, line.key, quantities[index]); });
    expect(countBrandComparison(state)).toEqual([{ brandId: "brand-hazy", brandName: "Hazy", expectedBbl: 1.0645,
      actualBbl: .5645, differenceBbl: .5, complete: true }]);
    const refreshed = replaceCountProjection(state, { ...projection, expected_bbl: 1.5, rows: [{ ...projection.rows[0], expected_bbl: 1.5 }] });
    expect(refreshed.draft).toEqual(state.draft);
    expect(countBrandComparison(refreshed)[0]).toMatchObject({ actualBbl: .5645, differenceBbl: .9355 });
  });

  it("treats a projected-only brand as zero actual when the complete snapshot has no bucket for it", () => {
    const projection = { expected_bbl: .25, coverage_complete: true, unmapped_lines: 0,
      rows: [{ brand_id: "brand-projected", brand_name: "Projected", expected_bbl: .25 }] };
    const state = countDraftFromSnapshot({ ...snapshot, lines: [] }, projection);

    expect(countBrandComparison(state)).toEqual([{ brandId: "brand-projected", brandName: "Projected", expectedBbl: .25,
      actualBbl: 0, differenceBbl: .25, complete: true }]);
  });
});

it("#1516 lists count buckets by SKU then bin name, each keeping its printed worksheet row", () => {
  const line = (skuName: string, binName: string) => ({ skuName, binName });
  expect(worksheetOrder([line("Pils", "Cold"), line("Hazy", "Walk-in"), line("Hazy", "Cold")]))
    .toEqual([{ line: line("Hazy", "Cold"), row: 3 }, { line: line("Hazy", "Walk-in"), row: 2 }, { line: line("Pils", "Cold"), row: 1 }]);
});

it("groups worksheet rows under one heading per brand, brands by name, each row keeping its printed number", () => {
  const line = (brandName: string, skuName: string) => ({ brandId: brandName, brandName, skuName, binName: "Cold" });
  const groups = worksheetGroups([line("Pils", "Pils · Sixtel"), line("Hazy", "Hazy · Sixtel"), line("Pils", "Pils · Case"), line("Hazy", "Hazy · Case")]);
  expect(groups.map(group => [group.brandName, group.rows.map(({ line, row }) => [line.skuName, row])])).toEqual([
    ["Hazy", [["Hazy · Case", 4], ["Hazy · Sixtel", 2]]],
    ["Pils", [["Pils · Case", 3], ["Pils · Sixtel", 1]]],
  ]);
});

it("names a bucket by its package under a brand heading, and in full when the SKU is not named for the brand", () => {
  expect(packageName("Hazy", "Hazy · Sixtel (one-way)")).toBe("Sixtel (one-way)");
  expect(packageName("Hazy IPA", "Hazy · ½ bbl keg")).toBe("Hazy · ½ bbl keg");
});

it("says what a saved count found in plain words", () => {
  expect(countOutcome({ observations: 12, depleted_units: 0, destroyed_units: 0 })).toBe("12 counted · all matched");
  expect(countOutcome({ observations: 1, depleted_units: 0, destroyed_units: 0, excess_units: 2 })).toBe("1 counted · 2 more than recorded");
  expect(countOutcome({ observations: 12, depleted_units: 3, destroyed_units: 1 })).toBe("12 counted · 3 sold · 1 destroyed");
  expect(countOutcome({ observations: 0, depleted_units: 0, destroyed_units: 0 })).toBe("0 counted");
});

it("names a saved line by what tells it apart: its bin when bins differ, its lot code, or its row for a taproom-only reader", () => {
  const line = { bin_name: "Cold", lot_id: "lot", lot_code: "L-7" };
  expect(savedLineDetail(line, 2, { showBin: true, showLotCode: true })).toBe("Cold · Lot L-7");
  expect(savedLineDetail(line, 2, { showBin: false, showLotCode: false })).toBe("Worksheet row 2");
  expect(savedLineDetail({ ...line, lot_id: null, lot_code: null }, 2, { showBin: false, showLotCode: true })).toBe("");
});

it("the submit reason counts the buckets still to enter, and clears when all are in", () => {
  const line = (sku: string) => ({ bin_id: "cold", bin_name: "Cold", sku_id: sku, sku_name: sku, brand_id: "b", brand_name: "B", bbl_per_unit: 0.5, lot_id: null, qty_before: 3 });
  let state = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "r", lines: [line("a"), line("b"), line("c")] }, null);
  expect(countSubmitReason(state)).toBe("Still needed: a count for 3 of 3 buckets.");
  state = updateCountQuantity(state, state.draft.lines[0].key, "3");
  state = updateCountQuantity(state, state.draft.lines[1].key, "9");
  expect(countSubmitReason(state)).toBe("Still needed: a count for 1 of 3 buckets.");
  state = updateCountQuantity(state, state.draft.lines[2].key, "1");
  expect(countSubmitReason(state)).toBeNull();
});
