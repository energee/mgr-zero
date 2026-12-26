// lib/mgr/repack-view.ts — the Repack sheet's model. Derive both legs from the parent composition.
// `lots` are the finished-goods lots the cases come out of (#613); the
// four-packs keep the picked one.
import { hasAtMostTwoDecimals, numberNotationError } from "@/lib/mgr/quantity-input";
import { submitReason } from "@/lib/mgr/submit-reason";

export type RepackOption = { id: string; name: string };
export type RepackViewModel = {
  parent: string;
  location: string;
  qty: string;
  unit: string;
  tape: [string, string][];
  preview: string;
  unavailable?: string;
  parents?: RepackOption[]; locations?: RepackOption[]; bins?: RepackOption[]; lots?: RepackOption[];
  parentSkuId?: string; locationId?: string; binId?: string; lotId?: string;
  /** Where a format's contents are set (Catalog), for a user who may do it
   *  (create_composed_format). null when this user may not, so the empty Break
   *  note names who can; the inventory leaves it out and the link stays inert. */
  formatsHref?: string | null;
};

/** Repack allows fractions; its paired movements store numeric(12,2) units. */
export function repackQuantityError(qty: string): string | undefined {
  const notation = numberNotationError(qty);
  if (notation) return notation;
  const value = Number(qty);
  if (!qty.trim() || !Number.isFinite(value) || value <= 0) return "Enter a quantity above zero.";
  if (value > 9999999999.99) return "Enter a quantity no greater than 9,999,999,999.99.";
  if (!hasAtMostTwoDecimals(value)) return "Enter a quantity with at most two decimal places.";
}

/** Multiply the ledger's two decimals by the composition's six without binary
 *  float noise (0.1 × 6 must reach SQL as 0.6, not 0.6000000000000001). */
export function repackChildQuantity(parentQty: number, componentQty: number): number | null {
  const parentTicks = BigInt(parentQty.toFixed(2).replace(".", ""));
  const componentTicks = BigInt(componentQty.toFixed(6).replace(".", ""));
  const product = parentTicks * componentTicks;
  const componentScale = BigInt(1_000_000);
  // The result must be whole hundredths before converting back to a number.
  if (product % componentScale !== BigInt(0)) return null;
  return Number(product / componentScale) / 100;
}

/** What Confirm repack waits for. A parent with no single composition row is
 *  withheld separately, by `unavailable` (REPACK_UNAVAILABLE). */
export function repackReason(i: { parentSkuId: string; locationId: string; binId: string; qty: string }): string | null {
  const missing: string[] = [];
  if (!i.parentSkuId) missing.push("a SKU to break");
  if (!i.locationId) missing.push("a location");
  if (!i.binId) missing.push("a bin");
  if (repackQuantityError(i.qty)) missing.push("a quantity above zero");
  return submitReason(missing);
}

/**
 * The lot to preselect: the only lot of the parent in the bin, when the bin
 * holds no untracked units of it (the RPC would refuse "Untracked stock" there
 * anyway). Two lots, or a lot beside untracked units, is a real choice: "".
 */
export function soleRepackLot(stock: { kind: string; stock_id: string; bin_id: string; lot_id: string | null }[], parentSkuId: string, binId: string): string {
  const rows = stock.filter((s) => s.kind === "sku" && s.stock_id === parentSkuId && s.bin_id === binId);
  return rows.length === 1 && rows[0].lot_id ? rows[0].lot_id : "";
}

/** Why the commit is withheld when the parent is not a composed format with exactly one component row. */
export const REPACK_UNAVAILABLE = "isn’t available yet: breaking a case has nowhere correct to land";

/** One parent format's single component row: what it breaks into, how many per parent unit, and the parent's bbl per unit. */
export type RepackComposition = { childLabel: string; quantity: number; parentBbl: number };

export function toRepackView(input: { parent: string; unit: string; location?: string; qty: string; composition: RepackComposition | null }): RepackViewModel {
  const { composition, location = "", ...rest } = input;
  const base = { ...rest, location };
  const n = Number(base.qty) || 0;
  const out = `−${n} ${base.unit} · repack`;
  // No parent yet: nothing to derive and nothing to refuse; the pickers say what to do.
  if (!base.parent) return { ...base, tape: [], preview: "Pick a composed SKU, the bin it sits in, and how many to break" };
  if (!composition) {
    return { ...base, tape: [[out, "no composition"]], preview: "Preview: nothing to derive · the parent format has no single component row", unavailable: REPACK_UNAVAILABLE };
  }
  if (repackQuantityError(base.qty)) {
    return { ...base, tape: [], preview: "Enter a valid package quantity to preview this repack." };
  }
  // The child leg's bbl is the parent's total, never recomputed per child unit
  // (screens.tsx spec: independent rounding leaves −0.00000001 on a 24×16oz case).
  const bbl = String(Number((n * composition.parentBbl).toFixed(6)));
  const childQty = repackChildQuantity(n, composition.quantity);
  const childError = childQty === null
    ? "Choose a quantity whose components fit at most two decimal places."
    : repackQuantityError(String(childQty));
  return {
    ...base,
    tape: [[out, `${bbl} bbl`], [`+${childQty ?? "—"} ${composition.childLabel} · repack`, `derived from the ${base.unit} total`]],
    preview: `Preview: conserves ${bbl} bbl · same location and bin · not a TTB removal`,
    ...(childError ? { unavailable: `The component quantity cannot be recorded. ${childError}` } : {}),
  };
}
