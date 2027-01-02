// lib/mgr/release-view.ts — view-model for the release form (portal releases,
// docs/plans/portal-release-windows.md and release-pool-and-ceilings.md). A
// form releases SKUs for portal ordering from one source: a planned batch (one
// pool in barrels that every ticked package draws from, shipping from the
// batch's ready date) or packaged stock (a unit quantity, shipping from today).
// It also says how one list_releases row reads, and builds the release_sku /
// update_release payloads.
import { formatDate, isPastDay } from "@/lib/date-format";
import { batchLabel, batNo } from "./doc-no";
import { plural } from "./plural";
import { submitReason } from "./submit-reason";
import { releaseState, type ReleaseState } from "./commerce-workflow";

/** One list_release_batches row: one SKU a planned batch can be released as, with the batch's planned barrels and its pool once it has one. */
export type ReleaseBatchRow = {
  batch_id: string; batch_no: number | null; sku_id: string; planned_bbl: number; wholesale_bbl: number | null; needed_by: string;
  skus: { name: string; brands: { name: string } | null } | null;
};

/** One list_releases row. qty is null when the package has no limit of its own; pool_bbl is set on a batch release with a pool. */
export type ReleaseRow = {
  id: string; batch_id: string | null; batch_no: number | null; sku_id: string; sku_name: string;
  qty: number | null; ships_from: string; orders_close_on: string | null; withdrawn_at: string | null;
  ready_on: string | null; open: boolean; cancelled: boolean; confirmed: number; preordered: number; remaining: number;
  pool_bbl?: number | null; pool_left_bbl?: number | null; planned_bbl?: number | null;
};

/** The brewery's release defaults (get_brewery): the percent of a batch opened to wholesale and the days before ship that ordering closes. */
export type ReleaseDefaults = { openPct: number; orderByDays: number };
const DEFAULTS: ReleaseDefaults = { openPct: 75, orderByDays: 7 };
export const releaseDefaultsOf = (brewery: { release_open_pct: number; release_order_by_days: number }): ReleaseDefaults =>
  ({ openPct: brewery.release_open_pct, orderByDays: brewery.release_order_by_days });

/** An ISO date moved by whole days. */
export const shiftDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** The least a calculated ceiling can be, in percent of a pool: the floor private.release_shares applies. */
export const SHARE_FLOOR_PCT = 5;
/** Barrels as text: at most two decimals, none when whole. */
export const bbl = (value: number) => String(Math.round(value * 100) / 100);
/** Barrels at three decimals, with PostgreSQL's half-away-from-zero ties.
 *  Normalize subtraction noise below the ten decimal places of quantity × format volume first. */
export const roundBbl = (value: number) => Math.sign(value) * Math.round(Number((Math.abs(value) * 1000).toFixed(7))) / 1000;
/** Test only the next whole package against checkout's barrel difference.
 *  Mirrors private.release_packages_in; no packages come from an empty pool. */
const packagesIn = (barrels: number, bblPerUnit: number) => {
  if (barrels <= 0) return 0;
  const units = Math.ceil(barrels / bblPerUnit);
  return roundBbl(units * bblPerUnit - barrels) <= 0 ? units : units - 1;
};

/** One release's usual quantity for a buyer; `limitLeftBbl` is what their limit still allows of the batch, null when no limit applies. */
type UsualLine = { releaseId: string; batchId?: string | null; shipsFrom: string; qty: number; bblPerUnit?: number | null; limitLeftBbl?: number | null };

/** The usual quantities by release, held to the buyer's limit: the one rule for Pre-order's suggestions and the weekly
 *  email. The lines given share each batch's limit, by ship date and then release, so a later one gets what the earlier
 *  ones leave. A line with no limit is not cut, but uses up the batch's barrels, as its order will when it is placed.
 *  `inCart` is the barrels of a batch the buyer's cart already holds.
 *
 *  The two callers differ in which lines they give. Pre-order gives one ship date at a time, because each date is offered
 *  on its own and the cart counts a date once it is accepted. The email is read without a cart, so it gives every date it
 *  lists, which then share the limit. */
export function heldToLimits(lines: UsualLine[], inCart: (batchId: UsualLine["batchId"]) => number = () => 0): Map<string, number> {
  const used = new Map<UsualLine["batchId"], number>();
  const turns = lines.toSorted((a, b) => a.shipsFrom.localeCompare(b.shipsFrom) || a.releaseId.localeCompare(b.releaseId));
  return new Map(turns.map(({ releaseId, batchId, qty, bblPerUnit, limitLeftBbl }) => {
    if (!bblPerUnit) return [releaseId, qty];
    const before = used.get(batchId) ?? inCart(batchId);
    const held = limitLeftBbl == null ? qty : Math.max(0, Math.min(qty, packagesIn(limitLeftBbl - before, bblPerUnit)));
    used.set(batchId, before + held * bblPerUnit);
    return [releaseId, held];
  }));
}

/** The batch's pool and suggested cutoff; a suggested date already past stays blank (no cutoff). */
const poolFields = (row: ReleaseBatchRow, defaults: ReleaseDefaults, today: string | undefined) => {
  const orderBy = shiftDays(row.needed_by, -defaults.orderByDays);
  return {
    // Rounded down to the cent of a barrel, so the default at 100% never reads above what is planned.
    wholesaleBbl: bbl(row.wholesale_bbl ?? Math.floor(row.planned_bbl * defaults.openPct + 1e-9) / 100), plannedBbl: row.planned_bbl,
    ordersCloseOn: isPastDay(orderBy, today) ? "" : orderBy,
  };
};

/** A batch package stays taken until withdrawal, even after its cutoff passes. */
const releasedKey = (batchId: string | null, skuId: string) => `${batchId}:${skuId}`;

/** Staff keep expired batch releases reachable; only withdrawal frees their package. */
export const unwithdrawnReleases = (releases: ReleaseRow[]) => releases.filter((row) => row.withdrawn_at === null);

/** A release's row under its SKU (Brand page Sells as). */
export const releaseRowView = (row: ReleaseRow) => ({
  key: row.id, title: `Release · ${row.batch_no ? `Batch ${row.batch_no}` : "Packaged stock"}`, detail: releaseDetail(row),
});

/** A line of the form: one SKU, released when `include` is ticked. `qty` (typed text) is the units of a stock release; a batch line leaves it blank and draws on the pool. */
export type ReleaseLine = { skuId: string; name: string; qty: string; include: boolean };

/** The form's state. No batchId releases packaged stock. `source` names where it comes from.
 *  A batch form carries its pool: wholesaleBbl (typed text), out of the batch's plannedBbl. */
export type ReleaseForm = {
  key: string; batchId?: string; source: string; shipsFrom: string; ordersCloseOn: string; lines: ReleaseLine[];
  wholesaleBbl?: string; plannedBbl?: number;
  /** The brewery's current day. Live callers supply it; only test snapshots leave it undefined. */
  today: string | undefined;
};

const batchSource = (row: ReleaseBatchRow) => `${batNo(row.batch_no)} · ready ${formatDate(row.needed_by)}`;
const skuName = (row: ReleaseBatchRow) => row.skus?.name ?? row.sku_id;

/** One batch's release form and Planning row. `released` means every package is taken;
 *  `orderingClosed` means none of those releases is open to buyers. */
export type BatchReleaseForm = ReleaseForm & { title: string; detail: string; released: boolean; orderingClosed: boolean };

/** One form per planned batch, offering only packages without an unwithdrawn release. */
export function batchReleaseForms(rows: ReleaseBatchRow[], today: string | undefined, releases: ReleaseRow[] = [], defaults: ReleaseDefaults = DEFAULTS): BatchReleaseForm[] {
  const released = new Map(unwithdrawnReleases(releases).map((row) => [releasedKey(row.batch_id, row.sku_id), row.open]));
  return [...Map.groupBy(rows, (row) => row.batch_id).values()].map((batch) => {
    const unreleased = batch.filter((row) => !released.has(releasedKey(row.batch_id, row.sku_id)));
    return {
      key: batch[0].batch_id, today,
      batchId: batch[0].batch_id,
      title: batchLabel(batch[0].batch_no, batch[0].skus?.brands?.name ?? null),
      detail: [`ready ${formatDate(batch[0].needed_by)}`, `${bbl(batch[0].planned_bbl)} bbl`, plural(batch.length, "package"),
        unreleased.length && unreleased.length < batch.length ? `${batch.length - unreleased.length} released` : undefined].filter(Boolean).join(" · "),
      source: batchSource(batch[0]),
      shipsFrom: batch[0].needed_by,
      ...poolFields(batch[0], defaults, today),
      released: unreleased.length === 0,
      orderingClosed: unreleased.length === 0 && !batch.some((row) => released.get(releasedKey(row.batch_id, row.sku_id))),
      lines: unreleased.map((row) => ({ skuId: row.sku_id, name: skuName(row), qty: "", include: true })),
    };
  });
}

/** The forms one SKU can release from: packaged stock (ships today, quantity
 *  typed) and each planned batch with no unwithdrawn release of that package. */
export function skuReleaseForms(sku: { id: string; name: string }, rows: ReleaseBatchRow[], today: string, releases: ReleaseRow[] = [], defaults: ReleaseDefaults = DEFAULTS): ReleaseForm[] {
  const released = new Set(unwithdrawnReleases(releases).map((r) => releasedKey(r.batch_id, r.sku_id)));
  return [
    { key: "stock", today, source: "Packaged stock", shipsFrom: today, ordersCloseOn: "", lines: [{ skuId: sku.id, name: sku.name, qty: "", include: true }] },
    ...rows.filter((row) => row.sku_id === sku.id && !released.has(releasedKey(row.batch_id, sku.id))).map((row) => ({
      key: row.batch_id, today, batchId: row.batch_id, source: batchSource(row), shipsFrom: row.needed_by, ...poolFields(row, defaults, today),
      lines: [{ skuId: sku.id, name: sku.name, qty: "", include: true }],
    })),
  ];
}

const wholeUnits = (qty: string) => /^\d+$/.test(qty.trim()) && Number(qty) > 0;
const WHOLE = "a whole quantity above zero";

/** What is wrong with typed pool barrels, or nothing: above zero, at most two decimals, within the planned batch. */
function poolProblems(wholesaleBbl: string, plannedBbl: number | null | undefined): string[] {
  const value = Number(wholesaleBbl);
  if (!/^\d+(\.\d{1,2})?$/.test(wholesaleBbl.trim()) || !(value > 0)) return ["barrels open to wholesale above zero"];
  return plannedBbl != null && value > plannedBbl ? [`no more than the ${bbl(plannedBbl)} bbl planned`] : [];
}

/** release_sku for the ticked lines. A batch form sends its pool and no
 *  quantities; a stock form sends each line's quantity. `reason` withholds
 *  Release until at least one line is ticked and the pool, or every quantity, is valid. */
export function releaseCommand(form: ReleaseForm) {
  const ticked = form.lines.filter((line) => line.include);
  const batch = form.batchId !== undefined;
  return {
    name: "release_sku" as const,
    input: {
      ...(batch ? { batchId: form.batchId, wholesaleBbl: Number(form.wholesaleBbl) } : {}),
      shipsFrom: form.shipsFrom,
      ...(form.ordersCloseOn ? { ordersCloseOn: form.ordersCloseOn } : {}),
      lines: ticked.map((line) => (batch ? { skuId: line.skuId } : { skuId: line.skuId, qty: Number(line.qty) })),
    },
    reason: submitReason([
      ...(ticked.length === 0 ? ["at least one SKU"] : []),
      ...(batch ? poolProblems(form.wholesaleBbl ?? "", form.plannedBbl) : []),
      ...(!batch && ticked.some((line) => !wholeUnits(line.qty)) ? [WHOLE] : []),
      ...(form.shipsFrom ? [] : ["a ships-from date"]),
      ...(isPastDay(form.ordersCloseOn, form.today) ? ["an order-by date of today or later"] : []),
    ]),
  };
}

/** update_release for a new quantity and order-by date (blank clears it). On a
 *  release with a pool the quantity is the package's own limit and may be blank
 *  (none), and `wholesaleBbl` changes the batch's pool when it differs.
 *  A changed cutoff must not be past; an unchanged expired date permits pool corrections. */
export function updateReleaseCommand(row: ReleaseRow, qty: string, ordersCloseOn: string, today: string, wholesaleBbl?: string) {
  const pooled = row.pool_bbl != null;
  const noLimit = pooled && qty.trim() === "";
  const validQty = wholeUnits(qty);
  const poolChanged = pooled && wholesaleBbl !== undefined && Number(wholesaleBbl) !== row.pool_bbl;
  return {
    name: "update_release" as const,
    input: { releaseId: row.id, qty: noLimit ? null : Number(qty), ordersCloseOn: ordersCloseOn || null, ...(poolChanged ? { wholesaleBbl: Number(wholesaleBbl) } : {}) },
    reason: submitReason([
      ...(noLimit || validQty ? [] : [WHOLE]),
      ...(!noLimit && validQty && Number(qty) < row.confirmed ? [`a quantity of at least ${row.confirmed} already confirmed`] : []),
      ...(poolChanged ? poolProblems(wholesaleBbl, row.planned_bbl) : []),
      ...(ordersCloseOn !== (row.orders_close_on ?? "") && isPastDay(ordersCloseOn, today) ? ["an order-by date of today or later"] : []),
    ]),
  };
}

const RELEASE_STATUS: Partial<Record<ReleaseState, string>> = { withdrawn: "Withdrawn", batch_cancelled: "Batch cancelled", closed: "Ordering closed" };

/** A release's row: "12 of 40 left · 20 confirmed · 8 pre-ordered ·
 *  ships Dec 4, 2026 · order by Nov 27, 2026". With a pool it leads with the
 *  batch: "4 of 6 bbl left in the batch · 8 more of this package". A withdrawn,
 *  cancelled or closed release leads with that status (RELEASE_STATUS). */
export function releaseDetail(row: ReleaseRow): string {
  const status = RELEASE_STATUS[releaseState(row)];
  return [
    status,
    ...(row.pool_bbl != null
      ? [`${bbl(Math.max(row.pool_left_bbl ?? 0, 0))} of ${bbl(row.pool_bbl)} bbl left in the batch`, `${row.remaining} more of this package${row.qty != null ? ` (limit ${row.qty})` : ""}`]
      : [`${row.remaining} of ${row.qty} left`]),
    row.confirmed ? `${row.confirmed} confirmed` : undefined,
    row.preordered ? `${row.preordered} pre-ordered` : undefined,
    `ships ${formatDate(row.ships_from)}`,
    row.orders_close_on ? `order by ${formatDate(row.orders_close_on)}` : undefined,
  ].filter(Boolean).join(" · ");
}
