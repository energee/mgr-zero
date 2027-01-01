import { canRetireCommandFailure } from "@/lib/commands/failure";
import { submitReason } from "@/lib/mgr/submit-reason";
import { tapNumberSchema, TAP_NUMBER_NEED } from "@/lib/tap-number";

export type TapInterval = {
  id: string;
  location_id: string;
  sku_id: string | null;
  label: string | null;
  nominal_bbl: number;
  tap_number: string | null;
  opening_fill: number;
  not_in_inventory: boolean;
  opened_at: string;
  opened_by: string;
  opened_by_label: string | null;
  brand_id: string | null;
  brand_name: string | null;
  sku_name: string | null;
};

export type TapHistory = TapInterval & {
  closed_at: string;
  closed_by: string;
  closed_by_label: string | null;
  closing_fill: number;
  close_reason: string;
};

export type TapSku = { id: string; name: string; nominalBbl: number; active: boolean; here: number };
export type TapSkuSource = { id: string; name: string; active: boolean; format_volume: { bbl_per_unit: number | null } | null };
/** Live refreshes include picker data; the initial server render can supply it separately. */
export type TapBoardSnapshot = { open: TapInterval[]; history: TapHistory[]; skus?: TapSku[] };

/** One adapter for the server page and live refreshes, including an outgoing beer
 *  absent from the catalog read (for example, one tapped while those reads raced). */
export function tapBoardSkus(catalog: TapSkuSource[], stock: { skuId: string; qty: number }[], open: TapInterval[]): TapSku[] {
  const here = new Map(stock.map(row => [row.skuId, Number(row.qty)]));
  const skus = catalog.filter(sku => Number(sku.format_volume?.bbl_per_unit) > 0)
    .map(sku => ({ id: sku.id, name: sku.name, nominalBbl: Number(sku.format_volume!.bbl_per_unit), active: sku.active, here: here.get(sku.id) ?? 0 }));
  for (const tap of open) {
    if (tap.sku_id && !skus.some(sku => sku.id === tap.sku_id)) {
      skus.push({ id: tap.sku_id, name: tapLabel(tap), nominalBbl: Number(tap.nominal_bbl), active: false, here: here.get(tap.sku_id) ?? 0 });
    }
  }
  return skus;
}
type IncomingKeg = { skuId: string } | { label: string; nominalBbl: number };
export type TapCommandPayload =
  | { locationId: string; keg: IncomingKeg; tapNumber?: string; openingFill: .25 | .5 | .6 | 1 }
  | { openIntervalId: string; closeFill: 0 | .25 | .5 | .75 | 1; reason: string }
  | { openIntervalId: string; incomingKeg?: IncomingKeg; tapNumber?: string; incomingOpeningFill: .25 | .5 | .6 | 1; closeFill: 0 | .25 | .5 | .75 | 1; reason: string };

type Attempt =
  | { kind: "idle" }
  | { kind: "submitting" | "unknown"; requestId: string; payload: TapCommandPayload; message?: string }
  | { kind: "error"; message: string };

export type TapSheetFields = {
  locationId: string;
  identity: "own" | "guest";
  skuId: string;
  guestLabel: string;
  guestNominalBbl: string;
  tapNumber: string;
  openingFill: .25 | .5 | .6 | 1;
  /** Null until chosen, for a keg that came off for any reason but running out. */
  closeFill: 0 | .25 | .5 | .75 | 1 | null;
  reason: string;
};

export type TapBoardSheet = {
  kind: "tap" | "kick" | "swap";
  interval: TapInterval | null;
  fields: TapSheetFields;
  attempt: Attempt;
};

export type TapBoardState = { snapshot: TapBoardSnapshot; sheet: TapBoardSheet | null; refreshing?: boolean };
export const TAP_BOARD_POLL_MS = 30_000;

const KICKED_EMPTY = "Kicked empty";
const TAPPED_BY_MISTAKE = "Tapped by mistake";
export const CLOSING_REASONS = [KICKED_EMPTY, "Flavor change", "Quality hold", TAPPED_BY_MISTAKE];

/** The fields a closing reason sets. A keg kicked empty has nothing left; any
 *  other keg may be part full, and Empty would record it as sold, so the
 *  person says how much is left. */
export const closingFields = (reason: string): Pick<TapSheetFields, "reason" | "closeFill"> => ({ reason, closeFill: reason === KICKED_EMPTY ? 0 : null });

/** A new tap starts with no keg SKU chosen, so one click cannot tap the first
 *  keg in the picker; Tap keg waits for a pick (tapSheetNeeds). A swap or kick
 *  starts on its open keg's SKU instead. */
export function openTapBoardSheet(snapshot: TapBoardSnapshot, kind: TapBoardSheet["kind"], interval: TapInterval | null, locationId = ""): TapBoardState {
  return { snapshot, sheet: { kind, interval, attempt: { kind: "idle" }, fields: {
    locationId: interval?.location_id ?? locationId,
    identity: kind === "swap" && !interval?.sku_id ? "guest" : "own",
    skuId: interval?.sku_id ?? "",
    guestLabel: "",
    guestNominalBbl: "",
    tapNumber: interval?.tap_number ?? "",
    openingFill: 1,
    ...closingFields(KICKED_EMPTY),
  } } };
}

export function editTapBoardSheet(state: TapBoardState, fields: Partial<TapSheetFields>): TapBoardState {
  if (!state.sheet) return state;
  if (state.sheet.attempt.kind === "unknown" || state.sheet.attempt.kind === "submitting") throw new Error("This request is frozen until its result is known.");
  return { ...state, sheet: { ...state.sheet, fields: { ...state.sheet.fields, ...fields }, attempt: { kind: "idle" } } };
}

export function replaceTapBoardSnapshot(state: TapBoardState, snapshot: TapBoardSnapshot): TapBoardState {
  return { ...state, snapshot, refreshing: false };
}

export function beginTapBoardRefresh(state: TapBoardState): TapBoardState {
  return { snapshot: state.snapshot, sheet: null, refreshing: true };
}

export function completeTapBoardAttempt(state: TapBoardState, snapshot: TapBoardSnapshot | null, refreshError: unknown | null): TapBoardState {
  return { ...state, snapshot: snapshot ?? state.snapshot, refreshing: snapshot !== null || refreshError !== null ? false : state.refreshing };
}

export function createTapBoardRefreshGuard() {
  let latestStarted = 0;
  return {
    async run(load: () => Promise<TapBoardSnapshot>): Promise<TapBoardSnapshot | null> {
      const request = ++latestStarted;
      try {
        const snapshot = await load();
        return request === latestStarted ? snapshot : null;
      } catch (error) {
        if (request !== latestStarted) return null;
        throw error;
      }
    },
  };
}

export type TapBoardSaveResult = { kind: "saved"; snapshot: TapBoardSnapshot | null; refreshError: unknown | null };

export async function submitAndRefreshTapBoard(
  write: () => Promise<unknown>,
  refresh: () => Promise<TapBoardSnapshot | null>,
  onSaved: () => void,
): Promise<{ kind: "write_failed"; error: unknown } | TapBoardSaveResult> {
  try { await write(); }
  catch (error) { return { kind: "write_failed", error }; }
  onSaved();
  try { return { kind: "saved", snapshot: await refresh(), refreshError: null }; }
  catch (refreshError) { return { kind: "saved", snapshot: null, refreshError }; }
}

export function pollErrorAfterTapBoardSave(current: string | null, result: TapBoardSaveResult): string | null {
  if (result.snapshot) return null;
  return result.refreshError === null ? current : "Tap action saved. Board refresh failed; reload when the connection returns.";
}

type TapSheetNeeds = Partial<Record<"reason" | "closeFill" | "skuId" | "guestLabel" | "guestNominalBbl" | "tapNumber", string>>;

/** The missing fields shared by the submit explanation, field errors and payload guard. */
export function tapSheetNeeds(sheet: TapBoardSheet): TapSheetNeeds {
  const fields = sheet.fields, needs: TapSheetNeeds = {};
  if (sheet.kind !== "tap" && !fields.reason.trim()) needs.reason = "a closing reason";
  if (sheet.kind !== "tap" && fields.closeFill === null) needs.closeFill = "how much is left";
  if (sheet.kind === "kick") return needs;
  if (fields.identity === "own" && !fields.skuId) needs.skuId = "a beer";
  if (fields.identity === "guest") {
    const nominalBbl = Number(fields.guestNominalBbl);
    if (!fields.guestLabel.trim()) needs.guestLabel = "a guest beer";
    if (!(Number.isFinite(nominalBbl) && nominalBbl > 0)) needs.guestNominalBbl = "a keg size above zero";
  }
  if (fields.tapNumber.trim() !== "" && !tapNumberSchema.safeParse(fields.tapNumber).success) needs.tapNumber = TAP_NUMBER_NEED;
  return needs;
}

/** Why Tap keg, Kick keg or Swap is withheld, or null when the sheet is ready. */
export const tapSheetReason = (sheet: TapBoardSheet) => submitReason(Object.values(tapSheetNeeds(sheet)));

/** The keg going on, once tapSheetNeeds is empty. */
function incomingKeg(fields: TapSheetFields): IncomingKeg {
  if (fields.identity === "own") return { skuId: fields.skuId };
  return { label: fields.guestLabel.trim(), nominalBbl: Number(fields.guestNominalBbl) };
}

function payload(sheet: TapBoardSheet): TapCommandPayload {
  const reason = tapSheetReason(sheet);
  if (reason) throw new Error(reason);
  const tapNumber = sheet.fields.tapNumber.trim() || undefined;
  if (sheet.kind === "tap") return { locationId: sheet.fields.locationId, keg: incomingKeg(sheet.fields), tapNumber, openingFill: sheet.fields.openingFill };
  if (!sheet.interval) throw new Error("Choose an open keg.");
  const close = { openIntervalId: sheet.interval.id, closeFill: sheet.fields.closeFill!, reason: sheet.fields.reason.trim() };
  if (sheet.kind === "kick") return close;
  // Omitting the same beer lets the server reuse the captured SKU even when inactive.
  if (sheet.fields.identity === "own" && sheet.fields.skuId === sheet.interval.sku_id) {
    return { ...close, tapNumber, incomingOpeningFill: sheet.fields.openingFill };
  }
  return { ...close, incomingKeg: incomingKeg(sheet.fields), tapNumber, incomingOpeningFill: sheet.fields.openingFill };
}

export function beginTapBoardAttempt(state: TapBoardState, requestId: string): TapBoardState {
  if (!state.sheet) throw new Error("Open a tap action first.");
  if (state.sheet.attempt.kind === "submitting") return state;
  const attempt = state.sheet.attempt.kind === "unknown"
    ? { ...state.sheet.attempt, kind: "submitting" as const, message: undefined }
    : { kind: "submitting" as const, requestId, payload: payload(state.sheet) };
  return { ...state, sheet: { ...state.sheet, attempt } };
}

export function failTapBoardAttempt(state: TapBoardState, status: number | null, message: string, retrying: boolean, code?: string): TapBoardState {
  if (!state.sheet) return state;
  const attempt = state.sheet.attempt;
  if (attempt.kind !== "submitting") return state;
  return { ...state, sheet: { ...state.sheet, attempt: status !== null && canRetireCommandFailure(status, retrying, code)
    ? { kind: "error", message }
    : { ...attempt, kind: "unknown", message } } };
}

export function setTapBoardError(state: TapBoardState, message: string): TapBoardState {
  return state.sheet ? { ...state, sheet: { ...state.sheet, attempt: { kind: "error", message } } } : state;
}

export const tapBoardCommand = (sheet: TapBoardSheet) => sheet.kind === "tap" ? "tap_keg" : sheet.kind === "kick" ? "kick_keg" : "swap_keg";

export const tapLabel = (tap: TapInterval) => tap.sku_name ?? tap.label ?? "Keg";

/** What closing this sheet's keg does to stock, or null when none is closing or Remaining is not chosen yet. */
export function tapStockNote({ kind, interval, fields }: TapBoardSheet): string | null {
  if (kind === "tap") return null;
  if (!interval?.sku_id) return "A guest keg is not in stock, so nothing leaves stock.";
  if (fields.closeFill === null) return null;
  if (fields.closeFill !== 0) {
    if (fields.reason === TAPPED_BY_MISTAKE && !interval.not_in_inventory) {
      return "Nothing leaves stock. If tapping moved this keg to the taproom bin, Warehouse can move it back with Move stock.";
    }
    return "Nothing leaves stock. The keg can be tapped again.";
  }
  if (interval.not_in_inventory) return `One ${tapLabel(interval)} leaves stock only if one here is free: not picked, and not on another tap.`;
  return `One ${tapLabel(interval)} leaves stock as a taproom sale.`;
}

/** The part of a kick_keg or swap_keg result that says which stock movement
 *  removed the keg. A kick has it at the top, a swap only under `outgoing`.
 *  Null means no keg left stock. */
export type SavedTap = { movement_id?: string | null; outgoing?: { movement_id: string | null } };

/** What to check after our own keg came off empty and MGR had none to remove: no
 *  stock, or only kegs picked for an order or a transfer, or on another tap. */
export function missingKegNotice({ kind, interval, fields }: TapBoardSheet, saved: SavedTap): string | undefined {
  if (kind === "tap" || !interval?.sku_id || fields.closeFill !== 0) return;
  if ((saved.outgoing ?? saved).movement_id) return;
  return `${tapLabel(interval)} came off tap, but MGR had no free keg of it here to take out of stock: any left are picked or on another tap. Check the stock at this location.`;
}

/** Our own kegs on tap for the weekly count, one entry per beer and size: "2 Porter".
 *  `counted` has a line in the worksheet. `missing` has none, so staff cannot enter it. */
export function kegsOnTap(openTaps: TapInterval[], worksheet: { sku_id: string }[]) {
  const inWorksheet = new Set(worksheet.map(line => line.sku_id));
  const beers = [...Map.groupBy(openTaps.filter(tap => tap.sku_id), tap => tap.sku_id!)]
    .map(([skuId, kegs]) => ({ skuId, name: `${kegs.length} ${tapLabel(kegs[0])}` }));
  return {
    counted: beers.filter(beer => inWorksheet.has(beer.skuId)).map(beer => beer.name),
    missing: beers.filter(beer => !inWorksheet.has(beer.skuId)).map(beer => beer.name),
  };
}

/** The fill chips' labels, on one percent scale (#1192). The tiles and the
 *  history print these same words, so "Full" is the one word for a full keg.
 *  Labels only: the stored fills are fixed by the tap_intervals CHECK constraints. */
export const OPENING_FILLS = [[.25, "25%"], [.5, "50%"], [.6, "60%"], [1, "Full"]] as const;
export const CLOSING_FILLS = [[0, "Empty"], [.25, "About 25% left"], [.5, "About 50% left"], [.75, "About 75% left"], [1, "Full"]] as const;

/** The chip label for a stored fill. The CHECK constraints keep every stored
 *  fill in its list, so the lookup always finds one. */
export const fillLabel = (options: readonly (readonly [number, string])[], fill: number) =>
  options.find(([value]) => value === Number(fill))![1];
