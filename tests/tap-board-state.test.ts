import { describe, expect, it, vi } from "vitest";
import {
  beginTapBoardAttempt,
  beginTapBoardRefresh,
  closingFields,
  completeTapBoardAttempt,
  createTapBoardRefreshGuard,
  editTapBoardSheet,
  failTapBoardAttempt,
  kegsOnTap,
  missingKegNotice,
  openTapBoardSheet,
  pollErrorAfterTapBoardSave,
  replaceTapBoardSnapshot,
  submitAndRefreshTapBoard,
  TAP_BOARD_POLL_MS,
  tapBoardSkus,
  tapSheetNeeds,
  tapSheetReason,
  tapStockNote,
  type TapBoardSnapshot,
} from "@/lib/mgr/tap-board-state";

const id = "11111111-1111-4111-8111-111111111111";
const nextId = "22222222-2222-4222-8222-222222222222";
const snapshot: TapBoardSnapshot = { open: [], history: [] };

describe("what a tap sheet still needs (#1114)", () => {
  const tap = openTapBoardSheet(snapshot, "tap", null, id).sheet!;
  const fields = (patch: Partial<typeof tap.fields>) => ({ ...tap, fields: { ...tap.fields, ...patch } });

  it("names the packaged keg SKU an own keg is missing", () => {
    expect(tapSheetNeeds(tap)).toEqual({ skuId: "a beer" });
    expect(tapSheetReason(tap)).toBe("Still needed: a beer.");
    expect(tapSheetReason(fields({ skuId: id }))).toBeNull();
  });

  it("names each guest field on its own, and refuses a size that is not above zero", () => {
    expect(tapSheetReason(fields({ identity: "guest" }))).toBe("Still needed: a guest beer and a keg size above zero.");
    expect(tapSheetNeeds(fields({ identity: "guest", guestLabel: "  ", guestNominalBbl: "-1" }))).toEqual({ guestLabel: "a guest beer", guestNominalBbl: "a keg size above zero" });
    expect(tapSheetReason(fields({ identity: "guest", guestLabel: "Dry cider", guestNominalBbl: "0.25" }))).toBeNull();
  });

  it("asks a kick for its closing reason and nothing about the incoming keg", () => {
    const open = { id, location_id: id, sku_id: id, label: null, nominal_bbl: .5, tap_number: "3", opening_fill: 1, not_in_inventory: false, opened_at: "2026-09-08T12:00:00Z", opened_by: id, opened_by_label: "dana", brand_id: null, brand_name: null, sku_name: "Porter" };
    const kick = openTapBoardSheet({ open: [open], history: [] }, "kick", open).sheet!;
    expect(tapSheetReason(kick)).toBeNull();
    expect(tapSheetReason({ ...kick, fields: { ...kick.fields, reason: "", skuId: "" } })).toBe("Still needed: a closing reason.");
  });

  it("refuses to build the payload the withheld button names", () => {
    expect(() => beginTapBoardAttempt({ snapshot, sheet: tap }, nextId)).toThrow("Still needed: a beer.");
  });

  it("starts a new tap with no keg SKU chosen, so Tap keg waits for a pick", () => {
    const fresh = openTapBoardSheet(snapshot, "tap", null, id).sheet!;
    expect(fresh.fields.skuId).toBe("");
    expect(tapSheetReason(fresh)).toBe("Still needed: a beer.");
    const guest = { id, location_id: id, sku_id: null, label: "Cider", nominal_bbl: .5, tap_number: null, opening_fill: 1, not_in_inventory: true, opened_at: "2026-09-08T12:00:00Z", opened_by: id, opened_by_label: "dana", brand_id: null, brand_name: null, sku_name: null };
    expect(openTapBoardSheet({ open: [guest], history: [] }, "swap", guest, id).sheet!.fields.skuId).toBe("");
  });

  it("omits the incoming keg when the selected beer is the outgoing beer, including after another choice", () => {
    const own = { id, location_id: id, sku_id: id, label: null, nominal_bbl: .5, tap_number: null, opening_fill: 1, not_in_inventory: false, opened_at: "2026-09-08T12:00:00Z", opened_by: id, opened_by_label: "dana", brand_id: null, brand_name: null, sku_name: "Porter" };
    const state = openTapBoardSheet({ open: [own], history: [] }, "swap", own);
    expect(state.sheet?.fields).toMatchObject({ identity: "own", skuId: id });
    const changed = editTapBoardSheet(state, { skuId: nextId });
    expect(beginTapBoardAttempt(changed, nextId).sheet?.attempt).toMatchObject({ payload: { incomingKeg: { skuId: nextId } } });
    const restored = editTapBoardSheet(changed, { skuId: id });
    const attempt = beginTapBoardAttempt(restored, nextId).sheet!.attempt;
    expect(attempt).toMatchObject({ payload: { openIntervalId: id } });
    expect(attempt).not.toHaveProperty("payload.incomingKeg");
  });
});

describe("what closing a tap does to stock", () => {
  const own = { id, location_id: id, sku_id: id, label: null, nominal_bbl: .5, tap_number: "3", opening_fill: 1, not_in_inventory: false, opened_at: "2026-09-08T12:00:00Z", opened_by: id, opened_by_label: "dana", brand_id: null, brand_name: null, sku_name: "Porter" };
  const guest = { ...own, sku_id: null, sku_name: null, label: "Cider" };
  const sheet = (kind: "tap" | "kick" | "swap", interval: typeof own | typeof guest | null, fields = {}) =>
    editTapBoardSheet(openTapBoardSheet(snapshot, kind, interval, id), fields).sheet!;

  it("starts Remaining at Empty only for a kicked keg, and asks for it otherwise", () => {
    expect(sheet("kick", own).fields).toMatchObject({ reason: "Kicked empty", closeFill: 0 });
    const pulled = sheet("kick", own, closingFields("Flavor change"));
    expect(pulled.fields.closeFill).toBeNull();
    expect(tapSheetReason(pulled)).toBe("Still needed: how much is left.");
    expect(tapSheetReason(sheet("kick", own, { ...closingFields("Flavor change"), closeFill: .5 }))).toBeNull();
    expect(closingFields("Kicked empty").closeFill).toBe(0);
  });

  it.each(["kick", "swap"] as const)("requires Remaining for every nonempty reason on %s and accepts Full", kind => {
    for (const reason of ["Flavor change", "Quality hold", "Tapped by mistake"]) {
      const pulled = sheet(kind, own, closingFields(reason));
      expect(tapSheetReason(pulled)).toBe("Still needed: how much is left.");
      for (const closeFill of [.75, 1] as const) {
        const ready = { ...pulled, fields: { ...pulled.fields, closeFill } };
        expect(beginTapBoardAttempt({ snapshot, sheet: ready }, nextId).sheet?.attempt).toMatchObject({ payload: { closeFill, reason } });
      }
    }
  });

  it.each(["kick", "swap"] as const)("explains when Warehouse can move a mistakenly tapped keg back on %s", kind => {
    const full = { reason: "Tapped by mistake", closeFill: 1 };
    expect(tapStockNote(sheet(kind, own, full))).toContain("Warehouse can move it back");
    expect(tapStockNote(sheet(kind, guest, full))).not.toContain("Warehouse");
    expect(tapStockNote(sheet(kind, { ...own, not_in_inventory: true }, full))).not.toContain("Warehouse");
    expect(tapStockNote(sheet(kind, own, { ...full, closeFill: 0 }))).toContain("leaves stock");
  });

  it("says what each choice does to stock before it is saved", () => {
    expect(tapStockNote(sheet("tap", null))).toBeNull();
    expect(tapStockNote(sheet("kick", own))).toBe("One Porter leaves stock as a taproom sale.");
    expect(tapStockNote(sheet("swap", own))).toBe("One Porter leaves stock as a taproom sale.");
    expect(tapStockNote(sheet("kick", own, { closeFill: .25 }))).toBe("Nothing leaves stock. The keg can be tapped again.");
    expect(tapStockNote(sheet("kick", own, closingFields("Quality hold")))).toBeNull();
    expect(tapStockNote(sheet("kick", guest))).toBe("A guest keg is not in stock, so nothing leaves stock.");
    expect(tapStockNote(sheet("kick", { ...own, not_in_inventory: true }))).toBe("One Porter leaves stock only if one here is free: not picked, and not on another tap.");
  });

  it("speaks up after an empty kick or swap only when there was no keg to remove", () => {
    const none = "Porter came off tap, but MGR had no free keg of it here to take out of stock: any left are picked or on another tap. Check the stock at this location.";
    expect(missingKegNotice(sheet("kick", own), { movement_id: null })).toBe(none);
    expect(missingKegNotice(sheet("swap", own), { outgoing: { movement_id: null } })).toBe(none);
    expect(missingKegNotice(sheet("kick", own), { movement_id: id })).toBeUndefined();
    expect(missingKegNotice(sheet("kick", own, { closeFill: .5 }), { movement_id: null })).toBeUndefined();
    expect(missingKegNotice(sheet("kick", guest), { movement_id: null })).toBeUndefined();
    expect(missingKegNotice(sheet("tap", null), {})).toBeUndefined();
  });

  it("keeps a polled outgoing beer visible when the catalog read did not include it", () => {
    expect(tapBoardSkus([], [{ skuId: id, qty: 4 }], [own, own])).toEqual([
      { id, name: "Porter", nominalBbl: .5, active: false, here: 4 },
    ]);
    expect(tapBoardSkus([], [], [guest])).toEqual([]);
  });

  it("lists our own kegs on tap by beer for the count, leaving guests out", () => {
    const taps = [own, guest, { ...own, id: nextId }, { ...own, sku_id: nextId, sku_name: "Pils" }];
    expect(kegsOnTap(taps, [{ sku_id: id }, { sku_id: nextId }])).toEqual({ counted: ["2 Porter", "1 Pils"], missing: [] });
    expect(kegsOnTap(taps, [{ sku_id: id }])).toEqual({ counted: ["2 Porter"], missing: ["1 Pils"] });
    expect(kegsOnTap(taps, [])).toEqual({ counted: [], missing: ["2 Porter", "1 Pils"] });
    expect(kegsOnTap([guest], [])).toEqual({ counted: [], missing: [] });
  });
});

describe("tap board controlled state", () => {
  it("polls the board every thirty seconds", () => expect(TAP_BOARD_POLL_MS).toBe(30_000));
  it("keeps dirty sheet fields when a late board poll lands", () => {
    let state = openTapBoardSheet(snapshot, "tap", null);
    state = editTapBoardSheet(state, { tapNumber: "7", identity: "guest", guestLabel: "Dry cider", guestNominalBbl: "0.25" });
    const sheet = state.sheet;
    const polled = replaceTapBoardSnapshot(state, { open: [{ id, location_id: id, sku_id: null, label: "Other", nominal_bbl: .5, tap_number: null, opening_fill: 1, not_in_inventory: true, opened_at: "2026-09-08T12:00:00Z", opened_by: id, opened_by_label: "dana", brand_id: null, brand_name: null, sku_name: null }], history: [] });
    expect(polled.sheet).toBe(sheet);
    expect(polled.sheet?.fields).toMatchObject({ tapNumber: "7", guestLabel: "Dry cider", guestNominalBbl: "0.25" });
  });

  it("ignores an older refresh that resolves after a newer board result", async () => {
    const guard = createTapBoardRefreshGuard();
    let resolveOld!: (value: TapBoardSnapshot) => void;
    const old = guard.run(() => new Promise<TapBoardSnapshot>((resolve) => { resolveOld = resolve; }));
    const latest = { open: [], history: [{
      id, location_id: id, sku_id: null, label: "Closed", nominal_bbl: .5, tap_number: null,
      opening_fill: 1, not_in_inventory: true, opened_at: "2026-09-08T12:00:00Z", opened_by: id,
      opened_by_label: "dana", brand_id: null, brand_name: null, sku_name: null,
      closed_at: "2026-09-08T13:00:00Z", closed_by: id, closed_by_label: "dana",
      closing_fill: 0, close_reason: "Kicked empty",
    }] };
    const newer = guard.run(async () => latest);

    expect(await newer).toBe(latest);
    resolveOld(snapshot);
    expect(await old).toBeNull();
  });

  it("never defaults a guest swap to the outgoing identity", () => {
    const guest = { id, location_id: id, sku_id: null, label: "Cider", nominal_bbl: .5, tap_number: "7", opening_fill: 1, not_in_inventory: true, opened_at: "2026-09-08T12:00:00Z", opened_by: id, opened_by_label: "dana", brand_id: null, brand_name: null, sku_name: null };
    const state = openTapBoardSheet({ open: [guest], history: [] }, "swap", guest);
    expect(state.sheet?.fields.identity).toBe("guest");
    expect(() => beginTapBoardAttempt(state, nextId)).toThrow("Still needed: a guest beer and a keg size above zero.");
  });

  it("freezes an uncertain payload and request through polls and every retry failure", () => {
    let state = openTapBoardSheet(snapshot, "tap", null);
    state = editTapBoardSheet(state, { tapNumber: "", identity: "guest", guestLabel: "Dry cider", guestNominalBbl: "0.25", openingFill: .6 });
    state = beginTapBoardAttempt(state, id);
    const frozen = state.sheet?.attempt.kind === "submitting" ? state.sheet.attempt : null;
    state = failTapBoardAttempt(state, null, "network failed", false);
    state = replaceTapBoardSnapshot(state, { open: [], history: [] });
    expect(state.sheet?.attempt).toMatchObject({ kind: "unknown", requestId: id, payload: frozen?.payload });
    expect(() => editTapBoardSheet(state, { guestLabel: "Changed" })).toThrow(/frozen/i);
    state = beginTapBoardAttempt(state, nextId);
    expect(state.sheet?.attempt).toMatchObject({ kind: "submitting", requestId: id, payload: frozen?.payload });
    state = failTapBoardAttempt(state, 409, "already closed", true);
    expect(state.sheet?.attempt).toMatchObject({ kind: "unknown", requestId: id, payload: frozen?.payload });
  });

  it("retires only a definitive first client refusal", () => {
    let state = openTapBoardSheet(snapshot, "tap", null);
    state = editTapBoardSheet(state, { identity: "guest", guestLabel: "Dry cider", guestNominalBbl: "0" });
    expect(() => beginTapBoardAttempt(state, id)).toThrow("Still needed: a keg size above zero.");
    state = editTapBoardSheet(state, { guestNominalBbl: "0.25" });
    state = beginTapBoardAttempt(state, id);
    state = failTapBoardAttempt(state, 400, "invalid", false);
    expect(state.sheet?.attempt).toEqual({ kind: "error", message: "invalid" });
    expect(editTapBoardSheet(state, { guestLabel: "Pear cider" }).sheet?.fields).toMatchObject({ guestLabel: "Pear cider" });
  });

  it("keeps a first context change retryable while other first 409 conflicts retire", () => {
    let changed = openTapBoardSheet(snapshot, "tap", null);
    changed = editTapBoardSheet(changed, { identity: "guest", guestLabel: "Dry cider", guestNominalBbl: "0.25" });
    changed = beginTapBoardAttempt(changed, id);
    changed = failTapBoardAttempt(changed, 409, "context changed", false, "context_changed");
    expect(changed.sheet?.attempt).toMatchObject({ kind: "unknown", requestId: id });

    let conflict = openTapBoardSheet(snapshot, "tap", null);
    conflict = editTapBoardSheet(conflict, { identity: "guest", guestLabel: "Dry cider", guestNominalBbl: "0.25" });
    conflict = beginTapBoardAttempt(conflict, id);
    conflict = failTapBoardAttempt(conflict, 409, "already closed", false, "conflict");
    expect(conflict.sheet?.attempt).toEqual({ kind: "error", message: "already closed" });
  });

  it("closes the saved sheet and marks the board busy before the refresh returns", async () => {
    let state = beginTapBoardAttempt(editTapBoardSheet(openTapBoardSheet(snapshot, "tap", null, id), { skuId: id }), nextId);
    const refresh = Promise.withResolvers<TapBoardSnapshot>();
    const refreshed: TapBoardSnapshot = { open: [{
      id, location_id: id, sku_id: null, label: "Dry cider", nominal_bbl: .25,
      tap_number: "7", opening_fill: 1, not_in_inventory: true,
      opened_at: "2026-09-08T12:00:00Z", opened_by: id, opened_by_label: "dana",
      brand_id: null, brand_name: null, sku_name: null,
    }], history: [] };
    const saving = submitAndRefreshTapBoard(
      async () => ({ id }),
      () => refresh.promise,
      () => { state = beginTapBoardRefresh(state); },
    );
    await vi.waitFor(() => expect(state).toMatchObject({ sheet: null, refreshing: true }));
    expect(state.snapshot).toBe(snapshot);
    refresh.resolve(refreshed);
    const result = await saving;
    if (result.kind !== "saved") throw result.error;
    state = completeTapBoardAttempt(state, result.snapshot, result.refreshError);
    expect(state).toMatchObject({ snapshot: refreshed, sheet: null, refreshing: false });
  });

  it("does not announce a saved action or refresh after the write fails", async () => {
    const onSaved = vi.fn();
    const refresh = vi.fn();
    const error = new Error("write refused");
    expect(await submitAndRefreshTapBoard(async () => { throw error; }, refresh, onSaved))
      .toEqual({ kind: "write_failed", error });
    expect(onSaved).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("retires a successful write even when the following refresh is definitively rejected", async () => {
    let state = openTapBoardSheet(snapshot, "tap", null);
    state = editTapBoardSheet(state, { identity: "guest", guestLabel: "Dry cider", guestNominalBbl: "0.25" });
    state = beginTapBoardAttempt(state, id);
    const write = vi.fn().mockResolvedValue({ id });
    const refreshRejection = Object.assign(new Error("forbidden"), { status: 403 });
    const result = await submitAndRefreshTapBoard(write, vi.fn().mockRejectedValue(refreshRejection), () => { state = beginTapBoardRefresh(state); });

    expect(result).toEqual({ kind: "saved", snapshot: null, refreshError: refreshRejection });
    if (result.kind === "saved") {
      expect(pollErrorAfterTapBoardSave("Automatic refresh failed.", result))
        .toBe("Tap action saved. Board refresh failed; reload when the connection returns.");
    }
    expect(write).toHaveBeenCalledOnce();
    state = completeTapBoardAttempt(state, result.kind === "saved" ? result.snapshot : null, result.kind === "saved" ? result.refreshError : null);
    expect(state).toEqual({ snapshot, sheet: null, refreshing: false });
  });

  it("keeps the post-save update visible until a newer poll supplies the snapshot", async () => {
    let state = beginTapBoardAttempt(editTapBoardSheet(openTapBoardSheet(snapshot, "tap", null, id), { skuId: id }), nextId);
    const guard = createTapBoardRefreshGuard();
    const postWrite = Promise.withResolvers<TapBoardSnapshot>();
    const laterPoll = Promise.withResolvers<TapBoardSnapshot>();
    const refreshed: TapBoardSnapshot = { open: [{
      id, location_id: id, sku_id: id, label: null, nominal_bbl: .5,
      tap_number: "7", opening_fill: 1, not_in_inventory: false,
      opened_at: "2026-09-08T12:00:00Z", opened_by: id, opened_by_label: "dana",
      brand_id: null, brand_name: null, sku_name: "Porter",
    }], history: [] };
    const saving = submitAndRefreshTapBoard(
      async () => ({ id }),
      () => guard.run(() => postWrite.promise),
      () => { state = beginTapBoardRefresh(state); },
    );
    await vi.waitFor(() => expect(state).toMatchObject({ refreshing: true }));
    const poll = guard.run(() => laterPoll.promise);
    postWrite.resolve(snapshot);
    const result = await saving;
    if (result.kind !== "saved") throw result.error;
    state = completeTapBoardAttempt(state, result.snapshot, result.refreshError);
    expect(state).toMatchObject({ snapshot, sheet: null, refreshing: true });
    laterPoll.resolve(refreshed);
    state = replaceTapBoardSnapshot(state, await poll as TapBoardSnapshot);
    expect(state).toMatchObject({ snapshot: refreshed, sheet: null, refreshing: false });
  });

  it.each(["draft", "submitting", "unknown"] as const)("preserves a newer %s sheet when a superseded post-write refresh finishes", async kind => {
    let state = beginTapBoardRefresh({ snapshot, sheet: null });
    const guard = createTapBoardRefreshGuard();
    const oldRead = Promise.withResolvers<TapBoardSnapshot>();
    const latestRead = Promise.withResolvers<TapBoardSnapshot>();
    const oldRefresh = guard.run(() => oldRead.promise);
    const poll = guard.run(() => latestRead.promise);
    const latest: TapBoardSnapshot = { open: [], history: [] };
    latestRead.resolve(latest);
    const accepted = await poll;
    if (!accepted) throw new Error("The latest poll must be accepted.");
    state = replaceTapBoardSnapshot(state, accepted);
    expect(state.refreshing).toBe(false);
    state = editTapBoardSheet(openTapBoardSheet(state.snapshot, "tap", null, id), {
      identity: "guest", guestLabel: "Next draft", guestNominalBbl: "0.25",
    });
    if (kind !== "draft") state = beginTapBoardAttempt(state, nextId);
    if (kind === "unknown") state = failTapBoardAttempt(state, null, "response lost", false);
    const nextSheet = state.sheet;
    oldRead.resolve(snapshot);
    const superseded = await oldRefresh;
    expect(superseded).toBeNull();
    state = completeTapBoardAttempt(state, superseded, null);
    expect(state.sheet).toBe(nextSheet);
    expect(state.sheet?.fields.guestLabel).toBe("Next draft");
    expect(state.sheet?.attempt.kind).toBe(kind === "draft" ? "idle" : kind);
    expect(state.snapshot).toBe(latest);
  });

  it("clears a saved action's busy state when its latest refresh fails", () => {
    const state = beginTapBoardRefresh({ snapshot, sheet: null });
    expect(completeTapBoardAttempt(state, null, new Error("refresh failed"))).toEqual({ snapshot, sheet: null, refreshing: false });
  });

  it("preserves a newer poll failure when an older post-write refresh is superseded", async () => {
    const guard = createTapBoardRefreshGuard();
    let resolvePostWrite!: (value: TapBoardSnapshot) => void;
    let postWriteStarted = false;
    const postWrite = submitAndRefreshTapBoard(
      vi.fn().mockResolvedValue({ id }),
      () => guard.run(() => new Promise<TapBoardSnapshot>((resolve) => {
        postWriteStarted = true;
        resolvePostWrite = resolve;
      })),
      vi.fn(),
    );
    await vi.waitFor(() => expect(postWriteStarted).toBe(true));
    const automaticWarning = "Automatic refresh failed. Reload when the connection returns.";
    await expect(guard.run(async () => { throw new Error("poll failed"); })).rejects.toThrow("poll failed");
    resolvePostWrite(snapshot);
    const result = await postWrite;

    expect(result.kind).toBe("saved");
    if (result.kind === "saved") {
      expect(result).toMatchObject({ snapshot: null, refreshError: null });
      expect(pollErrorAfterTapBoardSave(automaticWarning, result)).toBe(automaticWarning);
      expect(pollErrorAfterTapBoardSave(automaticWarning, { ...result, snapshot })).toBeNull();
    }
  });
});
