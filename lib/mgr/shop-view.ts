// lib/mgr/shop-view.ts — view-model for portal Shop. portal_catalog +
// get_portal_account paint the domain; qty on each catalog row is cart state.
// It also owns the order summary (the desk panel and the phone bar and sheet
// draw this one model, so their numbers cannot differ) and its pallet fit, how
// a cart splits into one order per ship date (shipGroups), and what the
// Pre-order page says about the buyer's limit and their suggested order.
import type { EmptyState } from "./empty-state";
import { formatDate, formatMonthDay } from "@/lib/date-format";
import { money } from "./money";
import { BEER_LB_PER_BBL, DEFAULT_PALLET_RULES, palletCount, palletFit, palletHint, palletLoad, type PalletFitGroup, type PalletLine, type PalletRules } from "./pallet-fit";
import { lineLabel, packageName, type LineLabel } from "./brand-lines";
import { brandTagline, type PortalBrand } from "./brand-reference-view";
import { plural } from "./plural";
import { KEG_SIZES, PACKAGE_TYPES } from "./enums";
import { bbl, heldToLimits, roundBbl, SHARE_FLOOR_PCT } from "./release-view";

/** One open release of a SKU, as portal_catalog returns it. */
export type ShopRelease = {
  releaseId: string; shipsFrom: string; ordersCloseOn: string | null; badge: string;
  /** True for a release from a planned batch, which Shop lists under Pre-order; false or absent for one from packaged stock. */
  fromBatch?: boolean;
  /** The planned batch it is released from, null for packaged stock. The releases of one batch share the buyer's ceiling. */
  batchId?: string | null;
  /** Barrels in one unit of the package; null or absent when unknown. */
  bblPerUnit?: number | null;
  /** The buyer's ceiling on this release's batch: barrels still open to them and the day it lifts. Null or absent: no ceiling applies. */
  limitLeftBbl?: number | null;
  limitLiftsOn?: string | null;
  /** Pounds a barrel of this release's batch weighs, from its latest gravity reading; null or absent before one. */
  lbPerBbl?: number | null;
};

/** portal_release_share: the buyer's ceiling in percent of each batch pool, what it would be with every purchase counted once, and the days before ship it lifts. */
export type ShopShare = { pct: number; basePct: number | null; manual: boolean; liftDays: number };
/** One portal_suggested_order row; lastOn is the date of the latest order it drew on. */
export type ShopSuggestion = {
  releaseId: string; skuId: string; qty: number; lastOn?: string;
  /** False when the release, or its batch's pool with a layer of every package suggested for this date, has no whole layer to spare after cart selections; absent reads as true. */
  canRoundUp?: boolean;
};

export type ShopCatalogItem = {
  skuId: string;
  name: string;
  product: string;
  unitPriceCents: number;
  /** The brand's alias (portal_catalog brandAlias), shown muted under the brand; absent or null when it has none. */
  brandAlias?: string | null;
  /** The format's name (portal_catalog formatName); it names the row. Absent falls back to the SKU name. */
  formatName?: string;
  /** The packaged-stock offer's in/low/out badge; null when the SKU is not
   *  orderable from stock (portal_catalog). */
  badge?: string | null;
  /** Open release offers (portal_catalog); absent reads as none. */
  releases?: ShopRelease[];
  /** Cart quantity for this SKU; not a portal_catalog field. */
  qty: number;
  /** Cart state: the chosen release id, or "" for stock. Absent picks the
   *  default offer (stock when offered, else the first release). */
  offer?: string;
  /** The SKU's package (portal_catalog); absent or null fit means no pallet fit line. */
  packageType?: string | null;
  kegSize?: string | null;
  unitsPerCase?: number | null;
  palletFit?: number | null;
  palletFitMixed?: number | null;
  /** The package's barrels and the pounds it adds to the beer (portal_catalog); together a unit's weight. */
  bblPerUnit?: number | null;
  packagingLb?: number | null;
  /** How tall one keg stands or one case sits in a layer, in inches (portal_catalog); absent or null adds no height. */
  heightIn?: number | null;
};

export type ShopShipTo = {
  id: string;
  label: string;
  country: string;
  address1?: string;
  city?: string;
  state?: string;
  zip?: string;
};

export type ShopSnapshot = {
  shipTos: ShopShipTo[];
  shipToId: string;
  requestedDate: string;
  source: { name: string };
  catalog: ShopCatalogItem[];
  /** portal_schedule returns one notice per brand and week with a batch not yet open to this buyer. */
  planned?: { brand_name: string; planned_week: string; listed: boolean }[];
  /** portal_brands: the buyer's brands with sell-sheet fields and label, matched to a heading by brand name (unique per brewery). */
  brands?: PortalBrand[];
  /** portal_release_share; null or absent when the buyer has no ceiling. */
  share?: ShopShare | null;
  /** Cart state, "Ship with": for stock ("") or a pre-order ship date, the later ship date its lines wait for. Absent ships them on their own. */
  shipWith?: Record<string, string>;
  /** get_portal_account palletRules: how the brewery stacks a pallet; absent uses the defaults. */
  palletRules?: PalletRules;
  /** portal_suggested_order: the buyer's usual quantities of the open batch releases. */
  suggested?: ShopSuggestion[];
  poNumber?: string;
  note?: string;
};

export type ShopItemView = {
  /** Unique per row. A SKU can have a catalog row and a Pre-order row for each planned-batch release. */
  key: string;
  /** The SKU the row's quantity and offer set in the cart. */
  skuId: string;
  name: string;
  price: string;
  /** The SKU's cart quantity while this row is the active one, else 0. */
  qty: number;
  /** True when the cart's chosen offer for the SKU is one of this row's. A cart holds one offer per SKU, so typing a quantity in an inactive row moves the SKU to this row's offer. */
  active: boolean;
  /** Where this line orders from: "" is packaged stock, else a release id. */
  offers: { value: string; label: string }[];
  offer: string;
  /** The line under the row: where it orders from when the heading above does not say, or that little is left. */
  note?: string;
};

/** One cart line in the order summary ("Brand · Format", the brand's alias apart); `anchor` is its brand heading on Shop.
 *  The summary lists a brand once with its packages under it, so the line also carries the two apart. */
export type ShopSummaryLine = LineLabel & {
  key: string; brand: string; pack: string; amount: string; anchor: string;
  /** Units ordered, and "× $60.00" (with its stock release, if any): the panel draws them apart, around its stepper. */
  qty: number; each: string;
  /** The two as one text: "30 × $60.00". */
  detail: string;
};

/** Whether beer ships on its own (`from`: "" for stock, else its ship date; value "") or waits for a later pre-order (value: that date). */
export type ShipWithChoice = { from: string; label: string; value: string; options: { value: string; label: string }[] };

/** One week's beer on an order: stock ("Stock beer") or one pre-order ship date, with its lines, its subtotal and,
 *  when a later order in the cart could take it, the "Ship with" choice. */
export type ShipmentPart = { from: string; title: string; subtotal: string; lines: ShopSummaryLine[]; shipWith?: ShipWithChoice };

/** The cart lines that ship together and become one order: stock ("Ships now") or one ship date. */
export type ShopShipment = {
  key: string; title: string; lines: ShopSummaryLine[]; subtotal: string; palletFit: PalletFitGroup[];
  /** The order's lines by the week they come from (stock first), each with its own subtotal: more than one when beer waits for this order. */
  parts: ShipmentPart[];
  /** The pallets this order needs and the room left on them (palletLoad); absent when no line has a pallet fit. */
  pallet?: string;
};

export type ShopSummary = {
  /** Only lines with a quantity. */
  lines: ShopSummaryLine[];
  /** The same lines as the orders they become, stock first and then by ship date. */
  shipments: ShopShipment[];
  /** Which order ("now" or a ship date) each ship date's lines ended up on, so the catalog can point at it. */
  orderOf: Record<string, string>;
  /** "10 items": the cart's units, read beside the subtotal on the phone bar. */
  items: string;
  /** "Ships Dec 4, 2026" when a release line sets the date; "3 orders" when the cart splits. */
  shipsOn?: string;
  palletFit: PalletFitGroup[];
  /** The one order's pallets and the room left on them; a cart that splits says it per shipment. */
  pallet?: string;
  /** The phone bar's nudge when a pallet unit is nearly full. */
  palletHint?: string;
};

export type ShopGroupView = {
  product: string;
  /** The id of its heading, unique on the page: a line in the order summary links to it. */
  anchor: string;
  /** The brand's alias, muted under the brand heading. */
  alias?: string;
  /** The brand's portal_brands row: the live Shop draws its label and opens its reference sheet. */
  brand?: PortalBrand;
  /** "Hazy IPA · 6.5% ABV": the brand's style and ABV, whichever the brewery set. */
  facts?: string;
  /** The brand's amount in the cart; absent when none of its packages has a quantity. A card with one is marked as in the order. */
  total?: string;
  /** Pre-order only: "Ships Dec 9, 2026 · order by Dec 2, 2026", the heading its ship date is listed under, and that date. A beer has one group for each batch and date. */
  ships?: string;
  shipsFrom?: string;
  /** Pre-order only: this order's remaining batch allowance after earlier orders and its own still-capped lines, when a ceiling applies. */
  limit?: string;
  /** True when this order's capped batch subtotal plus earlier orders exceeds the ceiling: the limit line is an alert. */
  overLimit?: boolean;
  items: ShopItemView[];
};

export type ShopViewModel = {
  groups: ShopGroupView[];
  empty?: EmptyState;
  source: string;
  shipToLine: string;
  /** The one charges line: deposits and fees are priced on Review. */
  chargesLine: string;
  /** Tax and final amounts: the brewery confirms them. */
  depositInfo: string;
  shipToId: string;
  shipTos: { id: string; label: string }[];
  requestedDate: string;
  /** Why the live cart refuses the requested date (before the brewery's today); absent when it is fine. */
  requestedDateError?: string;
  po: string;
  note: string;
  /** Merchandise only — keg deposits are added on Review. */
  subtotal: string;
  /** "This order ships from Dec 4, 2026." when a release line sets the date; how many orders the cart becomes when it splits. */
  shipsFromNote?: string;
  summary: ShopSummary;
  /** The Pre-order page: packages released from a planned batch, grouped by brand and listed by ship date, then planned beers not released yet. Absent when there is neither.
   *  `note` says the buyer's limit when they have one; `suggested` is the ship dates that have usual quantities to fill in, and `suggestedNote` says what those quantities are based on. */
  preOrder?: {
    groups: ShopGroupView[]; planned: { key: string; title: string; detail: string }[]; note?: string; suggested: string[]; suggestedNote?: string;
    /** Ship dates whose order has room left on its pallets, so "Fill the pallet" would add something. */
    fillable: string[];
  };
};

/** The id a Shop brand heading carries, so a link can scroll to it. Slugs the name because the catalog groups by brand name.
 *  Pre-order lists a beer once for each batch and ship date, so its headings add both. */
const brandAnchor = (product: string, release?: ShopRelease) => `brand-${product.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}${release?.fromBatch ? `-${release.shipsFrom}-${release.batchId}` : ""}`;

/** A cart line named brand first ("Hazy IPA · ½ bbl keg") from the SKU name, for a line with no format name. */
function cartLineName(product: string, name: string): string {
  return name.startsWith(product) ? name : `${product} · ${packageName(product, name)}`;
}

/** How the summary and Review name a catalog item: "Brand · Format" with the brand's alias apart (lineLabel),
 *  since the SKU name may carry the alias in place of the brand; cartLineName when the format is not named. */
export function cartLineLabel(item: Pick<ShopCatalogItem, "name" | "product" | "brandAlias" | "formatName">): LineLabel {
  return item.formatName
    ? lineLabel({ name: item.name, brands: { name: item.product, alias: item.brandAlias }, formats: { name: item.formatName } })
    : { name: cartLineName(item.product, item.name) };
}

/** What the chosen quantities cost, before the deposits, fees and tax Review adds. */
const itemsSubtotal = (items: ShopCatalogItem[]) => money(items.reduce((n, i) => n + i.qty * i.unitPriceCents, 0));

// The Shop shows no stock badge (tests/mgr-screens.test.ts); a release says
// when it ships and whether little or nothing is left.
const RELEASE_LEFT: Record<string, string> = { low: "Few left", out: "Sold out" };

/** A line's offers: "From stock" (value "") when the SKU is orderable from
 *  stock, then each open release. */
function offersOf(item: ShopCatalogItem) {
  const stock = item.badge == null ? [] : [{ value: "", label: "From stock" }];
  return [...stock, ...(item.releases ?? []).map((r) => ({
    value: r.releaseId,
    label: `From ${formatDate(r.shipsFrom)}${r.ordersCloseOn ? ` · order by ${formatDate(r.ordersCloseOn)}` : ""}${RELEASE_LEFT[r.badge] ? ` · ${RELEASE_LEFT[r.badge].toLowerCase()}` : ""}`,
  }))];
}

/** The offer a line orders from: the cart's choice while it is still offered,
 *  else stock when offered, else the first release. */
export function chosenOffer(item: ShopCatalogItem): string {
  const values = offersOf(item).map((o) => o.value);
  return item.offer !== undefined && values.includes(item.offer) ? item.offer : values[0] ?? "";
}

/** The release a cart line orders from, or undefined for stock. */
const chosenRelease = (item: ShopCatalogItem) => item.releases?.find((r) => r.releaseId === chosenOffer(item));

/** When a cart line ships on its own: its planned-batch ship date, or "" (now) for stock and stock releases. */
const ownShipDate = (item: ShopCatalogItem) => { const release = chosenRelease(item); return release?.fromBatch ? release.shipsFrom : ""; };

/** The cart as the orders it becomes: lines with a quantity, grouped by ship
 *  date. Stock and stock releases ship now (shipsFrom ""); each planned-batch
 *  ship date is its own order, so nobody's beer waits for a later one unless
 *  the buyer chose that (`shipWith`). Stock first, then by date. */
export function shipGroups<T extends ShopCatalogItem>(catalog: T[], shipWith: Record<string, string> = {}): { shipsFrom: string; items: T[] }[] {
  const groups = Map.groupBy(catalog.filter((i) => i.qty > 0), ownShipDate);
  // "Ship with": an order's lines join a later date's order, when the cart has both. Earliest first, so beer that joined an order moves on with it.
  for (const from of [...groups.keys()].sort()) {
    const to = shipWith[from] ?? "";
    // A stock release with its own date cannot ship before it.
    const joined = to > from && to >= shipsFromFloor(groups.get(from)!) ? groups.get(to) : undefined;
    if (joined) { joined.push(...groups.get(from)!); groups.delete(from); }
  }
  return [...groups].map(([shipsFrom, items]) => ({ shipsFrom, items })).sort((a, b) => a.shipsFrom.localeCompare(b.shipsFrom));
}

/** The catalog item and release a suggestion is for; either is undefined once the catalog no longer has it. */
function suggestionTarget(s: ShopSuggestion, catalog: ShopCatalogItem[]) {
  const item = catalog.find((i) => i.skuId === s.skuId);
  return { item, release: item?.releases?.find((r) => r.releaseId === s.releaseId) };
}

/** A ship date's suggested order rounded up to full layers of each package,
 *  when that adds no more than a fifth: 98 cases become 100, but 4 stay 4. The
 *  extra goes on the beer with the most. Packages with no pallet fit are left alone. */
function fillLayers(suggested: ShopSuggestion[], catalog: ShopCatalogItem[]): ShopSuggestion[] {
  const filled = suggested.map((s) => ({ ...s }));
  const loads = Map.groupBy(filled, (s) => {
    const { item, release } = suggestionTarget(s, catalog);
    return item?.palletFit && release ? `${release.shipsFrom}|${item.packageType}|${item.kegSize ?? item.unitsPerCase}|${item.palletFit}` : "";
  });
  for (const [load, lines] of loads) {
    if (!load) continue;
    const fit = Number(load.split("|").pop());
    const total = lines.reduce((n, s) => n + s.qty, 0);
    const short = (fit - (total % fit)) % fit;
    // Only a beer with a layer to spare takes the extra, so rounding up never asks for more than is left.
    const roomy = lines.filter((s) => s.canRoundUp !== false);
    if (short && short <= total * 0.2 && roomy.length) roomy.reduce((most, s) => (s.qty > most.qty ? s : most)).qty += short;
  }
  return filled;
}

/** The buyer's usual quantities as an order worth shipping: each ship date
 *  filled to full layers when that is close (fillLayers), then held to their
 *  limit (heldToLimits) after what the cart already holds of each batch. Each
 *  date is held on its own, so one not accepted takes nothing from another. A
 *  package the cart holds gets no suggestion. Unlike the per-order warning,
 *  automatic additions conservatively reserve room for every selected batch
 *  line, including lifted and later lines, to avoid using a later order's allowance. */
export function fitSuggestions(suggested: ShopSuggestion[], catalog: ShopCatalogItem[]): ShopSuggestion[] {
  const open = fillLayers(suggested, catalog).flatMap((s) => {
    const { item, release } = suggestionTarget(s, catalog);
    return item && release && item.qty <= 0 ? [{ s, release }] : [];
  });
  return [...Map.groupBy(open, ({ release }) => release.shipsFrom).values()].flatMap((date) => {
    const held = heldToLimits(date.map(({ s, release }) => ({ ...release, qty: s.qty })), (batchId) => batchBbl(catalog, batchId));
    return date.map(({ s }) => ({ ...s, qty: held.get(s.releaseId)! })).filter((s) => s.qty > 0);
  });
}

/** The barrels the cart holds of one batch, whatever dates they ship: a batch's packages share the buyer's one limit in
 *  barrels, and each date's order counts against the next one's. `qty` reads each line's quantity. */
export function batchBbl(catalog: ShopCatalogItem[], batchId: ShopRelease["batchId"], qty = (i: ShopCatalogItem) => i.qty): number {
  return catalog.filter((i) => chosenRelease(i)?.batchId === batchId).reduce((n, i) => n + qty(i) * (chosenRelease(i)?.bblPerUnit ?? 0), 0);
}

/** The latest ships-from date among the cart's release lines, or "" for none. */
function shipsFromFloor(catalog: ShopCatalogItem[]): string {
  return catalog.filter((i) => i.qty > 0).map((i) => chosenRelease(i)?.shipsFrom ?? "")
    .reduce((a, b) => (b > a ? b : a), "");
}

/** The requested date the order carries: the buyer's date, but never before
 *  the latest ships-from among its release lines (ISO dates compare as text). */
export function effectiveRequestedDate(requested: string, catalog: ShopCatalogItem[]): string {
  const floor = shipsFromFloor(catalog);
  return floor > requested ? floor : requested;
}

/** The date one order of the cart (a shipGroups group) asks for. A cart that is a single order keeps the buyer's
 *  date, as does what ships now. In a split cart each pre-order ships on its own date, so none waits for another. */
export const orderRequestedDate = (group: { shipsFrom: string; items: ShopCatalogItem[] }, single: boolean, requested: string): string =>
  single || !group.shipsFrom ? effectiveRequestedDate(requested, group.items) : group.shipsFrom;

/** A unit weighs its beer (by the chosen release's batch gravity, or 1.010) plus its packaging. */
const palletLine = (i: ShopCatalogItem, qty = i.qty): PalletLine =>
  ({ qty, packageType: i.packageType ?? null, kegSize: i.kegSize ?? null, unitsPerCase: i.unitsPerCase ?? null, palletFit: i.palletFit ?? null, palletFitMixed: i.palletFitMixed ?? null,
    unitLb: i.bblPerUnit == null ? null : i.bblPerUnit * (chosenRelease(i)?.lbPerBbl ?? BEER_LB_PER_BBL) + (i.packagingLb ?? 0), heightIn: i.heightIn ?? null });

/** The cart's pallet fit, shown in the summary and on Review. */
function cartPalletFit(catalog: ShopCatalogItem[]): PalletFitGroup[] {
  return palletFit(catalog.map((i) => palletLine(i)));
}

/** The most units "Fill the pallet" adds: more than any pallet holds. */
const FILL_STOP = 1000;

/** "Fill the pallet" for one ship date ("" is what ships now): the new
 *  quantity of each line that grows. Beers already in that order are topped up
 *  one unit at a time, the one that has grown least for its size first, until
 *  one more of anything would need another pallet or pass the buyer's limit
 *  on its batch. Unlike the per-order warning, automatic additions conservatively
 *  reserve room for every selected batch line, including lifted and later lines,
 *  to avoid using a later order's allowance. */
export function fillPallet(catalog: ShopCatalogItem[], shipsFrom: string, rules: PalletRules = DEFAULT_PALLET_RULES, shipWith: Record<string, string> = {}): Record<string, number> {
  // Every line of the order counts toward weight; only lines with a pallet fit grow.
  const order = shipGroups(catalog, shipWith).find((g) => g.shipsFrom === shipsFrom)?.items ?? [];
  // Stock beer shipped with a pre-order counts toward its pallets but is not topped up: the portal does not know how much stock is left.
  const items = order.filter((i) => i.palletFit && (!shipsFrom || chosenRelease(i)?.fromBatch));
  const qty = new Map(order.map((i) => [i.skuId, i.qty]));
  const count = (plus?: ShopCatalogItem) => palletCount(order.map((i) => palletLine(i, qty.get(i.skuId)! + (i === plus ? 1 : 0))), rules);
  const pallets = count();
  // An order too large to count (PALLET_UNIT_STOP) has no pallet to fill.
  if (pallets === Infinity) return {};
  const overLimit = (item: ShopCatalogItem) => {
    const release = chosenRelease(item);
    if (release?.limitLeftBbl == null || !release.bblPerUnit) return false;
    return roundBbl(batchBbl(catalog, release.batchId, (i) => qty.get(i.skuId) ?? i.qty) + release.bblPerUnit - release.limitLeftBbl) > 0;
  };
  const growth = (item: ShopCatalogItem) => (qty.get(item.skuId)! - item.qty) / item.qty;
  // A package that adds neither weight nor height never fills a pallet; past FILL_STOP units there is nothing sound to offer.
  for (let added = 0; ; added++) {
    if (added === FILL_STOP) return {};
    // ponytail: the buyer is not told how much of a release is left, so one marked few left is never topped up; send the barrels left with the catalog to fill it exactly.
    const next = items.filter((i) => chosenRelease(i)?.badge !== "low" && !overLimit(i) && count(i) === pallets).sort((a, b) => growth(a) - growth(b))[0];
    if (!next) break;
    qty.set(next.skuId, qty.get(next.skuId)! + 1);
  }
  return Object.fromEntries(items.filter((i) => qty.get(i.skuId) !== i.qty).map((i) => [i.skuId, qty.get(i.skuId)!]));
}

/** The cart lines, unit count, ship date and pallet fit the summary shows. */
function shopSummary(catalog: ShopCatalogItem[], floor: string, rules: PalletRules, shipWith: Record<string, string>): ShopSummary {
  // Listed as the catalog lists them: by brand, then package.
  const inCart = catalog.filter((i) => i.qty > 0).sort((a, b) => a.product.localeCompare(b.product) || packageRank(a) - packageRank(b) || a.name.localeCompare(b.name));
  const groups = cartPalletFit(inCart);
  // Room is reported for every package the buyer can order, not only the ones in the cart.
  const kinds = catalog.map((i) => palletLine(i));
  const pallet = (items: ShopCatalogItem[]) => palletLoad(items.map((i) => palletLine(i)), kinds, rules)?.text;
  const line = (i: ShopCatalogItem): ShopSummaryLine => {
    const release = chosenRelease(i);
    // A pre-order's date heads its order, so only a stock release's date is said on the line.
    const each = `× ${money(i.unitPriceCents)}${release && !release.fromBatch ? ` · from the ${formatDate(release.shipsFrom)} release` : ""}`;
    return {
      key: i.skuId,
      ...cartLineLabel(i),
      brand: i.product,
      pack: i.formatName ?? packageName(i.product, i.name),
      qty: i.qty, each, detail: `${i.qty} ${each}`,
      amount: money(i.qty * i.unitPriceCents),
      anchor: brandAnchor(i.product, release),
    };
  };
  // Beer can wait for any later pre-order date the cart holds; the choice sits in the order the beer is on.
  const apart = shipGroups(inCart);
  const dates = apart.map((g) => g.shipsFrom);
  const floorOf = new Map(apart.map((g) => [g.shipsFrom, shipsFromFloor(g.items)]));
  const choice = (from: string): ShipWithChoice => {
    // Only dates this beer can ship on: later than its own, and not before a stock release in it ships.
    const later = dates.filter((date) => date > from && date >= floorOf.get(from)!);
    return {
      from, label: from ? `Ship ${formatDate(from)} beer` : "Ship stock beer", value: later.includes(shipWith[from] ?? "") ? shipWith[from] : "",
      options: [{ value: "", label: from ? `On ${formatDate(from)}` : "Now" }, ...later.map((date) => ({ value: date, label: `With the ${formatDate(date)} pre-order` }))],
    };
  };
  const orders = shipGroups(inCart, shipWith);
  const shipments = orders.map(({ shipsFrom, items }) => ({
    key: shipsFrom || "now", title: shipsFrom ? `Ships ${formatDate(shipsFrom)}` : "Ships now", lines: items.map(line),
    subtotal: itemsSubtotal(items), palletFit: cartPalletFit(items), pallet: pallet(items),
    parts: [...Map.groupBy(items, ownShipDate)].sort(([a], [b]) => a.localeCompare(b)).map(([from, own]) => {
      const shipWith = choice(from);
      return { from, title: from ? `${formatDate(from)} pre-order` : "Stock beer", subtotal: itemsSubtotal(own), lines: own.map(line), ...(shipWith.options.length > 1 ? { shipWith } : {}) };
    }),
  }));
  return {
    lines: inCart.map(line),
    shipments,
    items: plural(inCart.reduce((n, i) => n + i.qty, 0), "item"),
    shipsOn: shipments.length > 1 ? plural(shipments.length, "order") : floor ? `Ships ${formatDate(floor)}` : undefined,
    palletFit: groups,
    orderOf: Object.fromEntries(orders.flatMap(({ shipsFrom, items }) => items.map((i) => [ownShipDate(i) || "now", shipsFrom || "now"]))),
    pallet: shipments.length === 1 ? shipments[0].pallet : undefined,
    palletHint: palletHint(groups),
  };
}

/** A pre-order brand's limit line: what the buyer can still add to the batch, or that the cart is at or over the limit. */
function limitLine(left: number, until: string): Pick<ShopGroupView, "limit" | "overLimit"> {
  if (roundBbl(left) > 0) return { limit: `You can order ${bbl(left)} bbl more of this batch${until}` };
  if (roundBbl(left) < 0) return { limit: `Your order is ${bbl(-left)} bbl over your limit on this batch${until}`, overLimit: true };
  return { limit: `You have reached your limit on this batch${until}` };
}

/** How the summary and Review say a requested date: "Sep 9, 2026", or "as soon as possible" when none was asked for. */
export const requestedDateText = (date: string | null | undefined) => (date ? formatDate(date) : "as soon as possible");

/** The Pre-order page's line about the buyer's ceiling: its size, what buying from stock added, and when it lifts. */
function shareNote(share: ShopShare): string {
  // A share at the minimum was raised to it, not earned by buying stock.
  const earned = share.basePct == null || share.pct <= SHARE_FLOOR_PCT ? 0 : Math.round((share.pct - share.basePct) * 10) / 10;
  return `You can order up to ${Math.round(share.pct * 10) / 10}% of each new release${earned > 0 ? `, including +${earned}% for buying from stock` : ""}. The limit lifts ${plural(share.liftDays, "day")} before a beer ships.`;
}

/** The ship date a suggestion is for. */
export const suggestionShipsFrom = (s: ShopSuggestion, catalog: ShopCatalogItem[]) => suggestionTarget(s, catalog).release?.shipsFrom;

/** The ship dates with something to suggest, soonest first. */
const suggestedDates = (suggested: ShopSuggestion[], catalog: ShopCatalogItem[]) =>
  [...new Set(suggested.flatMap((s) => suggestionShipsFrom(s, catalog) ?? []))].sort();

/** What the suggested quantities are based on, so the buyer can judge them. */
function suggestedNote(suggested: ShopSuggestion[]): string {
  const latest = suggested.map((s) => s.lastOn ?? "").reduce((a, b) => (b > a ? b : a), "");
  return `Based on your recent orders${latest ? `, the latest on ${formatMonthDay(latest)}` : ""}, with your newest orders counting most, and rounded up to full layers when that is close.`;
}

/** Where a package sits under its brand, so every brand lists them alike: kegs largest first, then cans, then bottles. */
function packageRank(item: ShopCatalogItem): number {
  const at = (list: readonly string[], value?: string | null) => { const index = list.indexOf(value ?? ""); return index < 0 ? list.length : index; };
  return at(PACKAGE_TYPES, item.packageType) * 10 + at(KEG_SIZES, item.kegSize);
}

/** The date half of the summary's delivery line. A cart that splits asks the buyer's date only of what ships now;
 *  each pre-order ships on its own date. */
function deliveryDate(shipments: ShopShipment[], requestedDate: string): string {
  if (shipments.length < 2) return requestedDateText(requestedDate);
  return shipments.some((s) => s.key === "now") ? `${requestedDateText(requestedDate)}; pre-orders on their ship dates` : "each order on its ship date";
}

/** Map portal_catalog + get_portal_account plus cart qty onto ShopView. */
export function toShopViewProps({
  shipTos,
  shipToId,
  requestedDate,
  source,
  catalog,
  poNumber,
  note,
  brands = [],
  planned = [],
  share,
  suggested = [],
  palletRules = DEFAULT_PALLET_RULES,
  shipWith = {},
}: ShopSnapshot): ShopViewModel {
  const rank = new Map(catalog.map((i) => [i.skuId, packageRank(i)]));
  /** `release` is the planned-batch release a Pre-order row orders from. */
  type Entry = { item: ShopCatalogItem; row: ShopItemView; release?: ShopRelease };
  /** One section's rows as brand groups: packages in one order under every brand, each brand with its amount in the cart.
   *  On Pre-order a brand has a group for each batch and ship date: a batch has its own limit, and a date is its own order. */
  const toGroups = (entries: Entry[]): ShopGroupView[] => {
    const groups: ShopGroupView[] = [];
    const cents = new Map<ShopGroupView, number>();
    for (const { item, row, release } of entries) {
      const anchor = brandAnchor(item.product, release);
      let group = groups.find((g) => g.product === item.product && g.anchor === anchor);
      if (group) group.items.push(row);
      else {
        const brand = brands.find((b) => b.name === item.product);
        const facts = brand ? brandTagline(brand) : "";
        group = { product: item.product, anchor, ...(item.brandAlias ? { alias: item.brandAlias } : {}), ...(brand ? { brand } : {}), ...(facts ? { facts } : {}), ...(release ? { shipsFrom: release.shipsFrom } : {}), items: [row] };
        groups.push(group);
      }
      if (row.qty > 0) cents.set(group, (cents.get(group) ?? 0) + row.qty * item.unitPriceCents);
    }
    for (const group of groups) {
      // Same rank (a sixtel and its one-way twin) reads by name.
      group.items.sort((a, b) => rank.get(a.skuId)! - rank.get(b.skuId)! || a.name.localeCompare(b.name));
      const total = cents.get(group);
      if (total) group.total = money(total);
    }
    return groups;
  };
  // The catalog row carries the stock offer and stock releases; each planned-batch release is its own Pre-order row.
  const catalogRows: Entry[] = [];
  const preOrderRows: (Entry & { release: ShopRelease })[] = [];
  for (const item of catalog) {
    const chosen = chosenOffer(item);
    const offers = offersOf(item);
    const fromBatch = new Map((item.releases ?? []).filter((r) => r.fromBatch).map((r) => [r.releaseId, r]));
    const stock = offers.filter((o) => !fromBatch.has(o.value));
    const base = { skuId: item.skuId, name: item.formatName ?? packageName(item.product, item.name), price: money(item.unitPriceCents) };
    // A SKU with no offer at all still shows in the catalog, as it always has.
    if (stock.length || !offers.length) {
      const active = !fromBatch.has(chosen);
      catalogRows.push({ item, row: { ...base, key: item.skuId, offers: stock, offer: active ? chosen : stock[0].value, active, qty: active ? item.qty : 0, ...(stock.length === 1 && stock[0].value ? { note: stock[0].label } : {}) } });
    }
    for (const offer of offers) {
      const release = fromBatch.get(offer.value);
      if (!release) continue;
      const active = chosen === offer.value;
      preOrderRows.push({ item, release, row: { ...base, key: `${item.skuId}:${offer.value}`, offers: [offer], offer: offer.value, active, qty: active ? item.qty : 0 } });
    }
  }
  const groups = toGroups(catalogRows);
  const releaseOf = new Map(preOrderRows.map(({ row, release }) => [row.offer, release]));
  const orders = shipGroups(catalog, shipWith);
  // Listed by ship date, soonest first, then by name.
  const preOrderGroups = toGroups(preOrderRows).sort((a, b) => a.shipsFrom!.localeCompare(b.shipsFrom!) || a.product.localeCompare(b.product)).map((group): ShopGroupView => {
    // Its first package's release heads the group and carries the buyer's limit on that batch.
    const release = releaseOf.get(group.items[0].offer)!;
    const until = release.limitLiftsOn ? ` until ${formatMonthDay(release.limitLiftsOn)}` : "";
    // Earlier orders use all their batch barrels. Within this order only still-capped
    // lines count, just as at quote and submit; a joined lifted portion is unrestricted.
    const ownOrder = orders.find((o) => o.items.some((i) => ownShipDate(i) === release.shipsFrom));
    // Emptying a source date keeps its saved choice. The target's actual group
    // already includes any onward joins, so re-added beer gets that same allowance.
    const to = shipWith[release.shipsFrom] ?? "";
    const joinedOrder = !ownOrder && to > release.shipsFrom ? orders.find((o) => o.items.some((i) => ownShipDate(i) === to)) : undefined;
    const orderDate = (ownOrder ?? joinedOrder)?.shipsFrom ?? release.shipsFrom;
    const left = release.limitLeftBbl == null ? null : release.limitLeftBbl - orders.reduce((used, order) => {
      if (order.shipsFrom > orderDate) return used;
      return used + batchBbl(order.items, release.batchId, (i) =>
        order.shipsFrom < orderDate || chosenRelease(i)?.limitLeftBbl != null ? i.qty : 0);
    }, 0);
    return {
      ...group,
      // The heading says when the beer ships, so its rows say only that little is left; one with another order-by date names its own dates.
      items: group.items.map((row) => { const own = releaseOf.get(row.offer)!; return { ...row, note: own.ordersCloseOn === release.ordersCloseOn ? RELEASE_LEFT[own.badge] : row.offers[0].label }; }),
      ships: `Ships ${formatDate(release.shipsFrom)}${release.ordersCloseOn ? ` · order by ${formatDate(release.ordersCloseOn)}` : ""}`,
      ...(left == null ? {} : limitLine(left, until)),
    };
  });
  const notOpen = planned.map((p) => ({
    key: `${p.brand_name}-${p.planned_week}`, title: p.brand_name,
    detail: `Planned for the week of ${formatMonthDay(p.planned_week)} · ${p.listed ? "not open for pre-order yet" : "not yet listed"}`,
  }));
  const fitted = fitSuggestions(suggested, catalog);
  const shipTo = shipTos.find((s) => s.id === shipToId);
  const floor = shipsFromFloor(catalog);
  const summary = shopSummary(catalog, floor, palletRules, shipWith);
  return {
    groups,
    empty: catalog.length === 0 ? { title: "Nothing listed for wholesale yet" } : undefined,
    source: source.name,
    shipToLine: `${shipTo?.label ?? "Ship-to"} · ${deliveryDate(summary.shipments, requestedDate)}`,
    chargesLine: "Keg deposits & fees added at review",
    depositInfo: "Before tax. The brewery confirms the final amount and delivery date.",
    shipToId,
    shipTos: shipTos.map(({ id, label }) => ({ id, label })),
    requestedDate,
    po: poNumber ?? "",
    note: note ?? "",
    subtotal: itemsSubtotal(catalog),
    shipsFromNote: summary.shipments.length > 1 ? `This cart becomes ${plural(summary.shipments.length, "order")}, one for each ship date.` : floor ? `This order ships from ${formatDate(floor)}.` : undefined,
    summary,
    ...(preOrderGroups.length || notOpen.length ? { preOrder: { groups: preOrderGroups, planned: notOpen, ...(share ? { note: shareNote(share) } : {}), suggested: suggestedDates(fitted, catalog), fillable: summary.shipments.map((s) => s.key).filter((date) => date !== "now" && Object.keys(fillPallet(catalog, date, palletRules, shipWith)).length), ...(fitted.length ? { suggestedNote: suggestedNote(fitted) } : {}) } } : {}),
  };
}
