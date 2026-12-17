// lib/mgr/receive-po-view.ts — view-model for Receive PO, and
// what Receive purchase order or Correct receipt still needs (#1485).
import { fromTicks, isNumber, numberNotationError, toTicks } from "./quantity-input";
import { submitReason } from "./submit-reason";
import { poLineErrors } from "./new-po-view";
import type { DraftEmail } from "./po-email";
import { per1000, PRICE_DECIMALS } from "./money";
import { labelLineName, type LabelBrand } from "./labels";

/** Outstanding labels for an explicitly deferred closed run, oldest first. */
export type LabelUseBeforeReceipt = { runId: string; runNumber: string; qty: number };

export type ReceivePoLineView = {
  key: string;
  title: string;
  detail: string;
  qty: number | string;
  ordered?: number;
  received?: number;
  due?: number;
  unit?: string;
  expectedLot?: string | null;
  cost?: string;
  /** The line's material is a beer's label: its cost box shows the price per 1,000 under it (per1000Hint). */
  label?: boolean;
  usedBeforeReceipt?: LabelUseBeforeReceipt[];
  warning?: boolean;
  lot?: string;
  bestBy?: string;
  /** The lot's crop year as typed, "2026"; blank records none. */
  cropYear?: string;
};

export type ReceivePoViewModel = {
  backHref?: string;
  title: string;
  status?: string;
  lines?: ReceivePoLineView[];
  tape?: [string, string][];
  info?: string;
  state?: string;
  correctionReason?: string;
  closure?: "cancel" | "short";
  closureReason?: string;
  note?: string;
  locationId?: string;
  binId?: string;
  receivedOn?: string;
  locations?: { id: string; name: string }[];
  bins?: { id: string; name: string }[];
  sentVia?: string;
  /** The saved draft's edit route. */
  editHref?: string;
  /** A draft's Email link to the vendor, or the note to add their address (draftEmail). */
  email?: DraftEmail;
  /** A draft's note that its label lines are priced against the quantity break (labelBreakNote). */
  breakNote?: string;
  history?: { key: string; label: string; detail: string; href?: string }[];
};

type PoLineAmounts = {
  qty_ordered: number; qty_received: number; qty_open: number; expected_lot_code: string | null; unit_cost_cents?: number | null;
  material: { purchase_uom: string; label_for?: LabelBrand | null } | null;
};

/** A PO line quantity with its purchase unit, when the material is known. */
export const poLineQty = (qty: number, material: PoLineAmounts["material"]) => (material ? `${qty} ${material.purchase_uom}` : String(qty));

/** A PO line's ordered, received and still-due amounts, each with its unit (#1501), then the PO's lot. A label line
 *  with a price ends with that price per 1,000, as the label vendor quotes it. */
export function poLineDetail(line: PoLineAmounts): string {
  const parts = [`ordered ${poLineQty(line.qty_ordered, line.material)}`, `received ${poLineQty(line.qty_received, line.material)}`, `still due ${poLineQty(line.qty_open, line.material)}`];
  if (line.expected_lot_code) parts.push(`PO lot ${line.expected_lot_code}`);
  const price = line.material?.label_for ? per1000(line.unit_cost_cents) : undefined;
  if (price) parts.push(price);
  return parts.join(" · ");
}

/** A PO line's title: a label line names its beer from the brand ("Bird #3 label"), any other its material. */
export const poLineTitle = (line: { id: string; material: { name: string; label_for?: LabelBrand | null } | null }) =>
  line.material?.label_for ? labelLineName(line.material.label_for) : line.material?.name ?? `Line ${line.id}`;

/** Remaining purchase units after this count; an excess stays explicit, never a negative balance. */
export function receiptLineBalance(due: number, count: string): { remaining: number; excess: number } | null {
  if (!isCount(count)) return null;
  const balance = toTicks(due) - toTicks(Number(count));
  return { remaining: fromTicks(Math.max(0, balance)), excess: fromTicks(Math.max(0, -balance)) };
}

/** Only the counted receipt can settle deferred use, oldest first. Skipped or
 * invalid counts allocate nothing; the server applies the same stock limit. */
export function receiptLabelUse(count: string, runs: readonly LabelUseBeforeReceipt[]): (LabelUseBeforeReceipt & { used: number })[] {
  if (!count.trim() || !isCount(count)) return [];
  let remaining = toTicks(Number(count));
  const uses: (LabelUseBeforeReceipt & { used: number })[] = [];
  for (const run of runs) {
    if (remaining <= 0) break;
    const used = Math.min(remaining, toTicks(run.qty));
    uses.push({ ...run, used: fromTicks(used) });
    remaining -= used;
  }
  return uses;
}

/** What a receipt correction does. */
export const CORRECTION_INFO = "The original receipt remains in history. Its stock is compensated and the corrected count posts in the selected receiving bin. Used stock can be corrected if balances stay nonnegative; used lot identities and shared lot facts stay fixed.";

/** The one mode a Receive PO state puts the form in: mark a draft sent,
 *  count a new receipt, correct a posted one, or only show the order. */
export function receiveMode(state: string | undefined): "draft" | "receive" | "correct" | "view" {
  if (state === "correction") return "correct";
  if (state === "draft") return "draft";
  return state === undefined || state === "sent" || state === "partially_received" ? "receive" : "view";
}

/** The crop year a hop lot code carries, as the Crop year field's starting text: two or three capital letters,
 *  then the year's last two digits, then a dash ("NL26-M123-RWA" is 2026). Any other code gives "", so a malt
 *  lot such as "CM-26-4288" is never read as a year. */
export function cropYearFromLotCode(code: string): string {
  const yy = /^[A-Z]{2,3}(\d{2})-/.exec(code)?.[1];
  return yy ? `20${yy}` : "";
}

/** A crop year receive_purchase_order takes: four digits from 1900 to 2100. */
export const isCropYear = (year: string) => /^\d{4}$/.test(year.trim()) && Number(year) >= 1900 && Number(year) <= 2100;

/** Receipts accept whole ten-thousandths. Never preview a rounded count the command would reject. */
export function countRequirement(qty: string): string | null {
  const value = Number(qty);
  if (!isNumber(qty) || value < 0) return "a count of zero or more";
  return fromTicks(toTicks(value)) === value ? null : "a count with at most four decimal places";
}

export const isCount = (qty: string) => countRequirement(qty) === null;

/** Why Receive purchase order or Correct receipt is withheld, or null when
 *  ready (and in a mode that receives nothing). A new receipt needs its
 *  location, bin and day; a correction needs its reason and every line counted.
 *  A blank line is left out of a new receipt, but a negative or non-number
 *  count is named, never dropped, and a new receipt needs one line above
 *  zero. A lot-tracked line (`lot` set) counted above
 *  zero needs its lot code. */
export function receiveReason(model: ReceivePoViewModel): string | null {
  const mode = receiveMode(model.state);
  if (mode !== "receive" && mode !== "correct") return null;
  const missing: string[] = [];
  if (mode === "correct" && !model.correctionReason?.trim()) missing.push("a correction reason");
  if (mode === "receive" || model.locations !== undefined) {
    if (!model.locationId) missing.push("a location");
    if (!model.binId) missing.push("a bin");
  }
  if (mode === "receive" && !model.receivedOn) missing.push("a received day");
  const lines = model.lines ?? [];
  for (const line of lines) {
    const qty = String(line.qty);
    const requirement = countRequirement(qty);
    if (qty.trim() === "") {
      if (mode === "receive") continue;
      missing.push(`a count for ${line.title}`);
    } else if (requirement) missing.push(`${requirement} for ${line.title}`);
    else if (line.lot !== undefined && Number(qty) > 0 && !line.lot.trim()) missing.push(`a lot code for ${line.title}`);
    if (line.cropYear?.trim() && !isCropYear(line.cropYear)) missing.push(`a crop year from 1900 to 2100 for ${line.title}`);
    if ((mode === "correct" || !requirement) && line.cost && (numberNotationError(line.cost) || poLineErrors({ qty: 1, cost: line.cost }, PRICE_DECIMALS).cost)) {
      missing.push(`a unit cost from $0 to $21,474,836.47, with at most six decimal places, for ${line.title}`);
    }
  }
  // A 0 records a short line beside a received one; a receipt of only zeros records nothing (#1485).
  if (mode === "receive" && !lines.some(line => isCount(String(line.qty)) && Number(line.qty) > 0)) missing.push("a count above zero on at least one line");
  return submitReason(missing);
}

/** The purchase-order statuses still owed by the vendor: the PO list shows
 *  these by default, and only these offer cancel or close short. */
export const OPEN_PO_STATUSES = ["draft", "sent", "partially_received"] as const;

/** The form the closure reason and button submit, a sibling of the receive form
 *  (forms cannot nest), so Enter in the reason submits closure, not a receipt. */
export const CLOSURE_FORM_ID = "purchase-order-closure";
