// lib/mgr/release-digest.ts — words the weekly release digest
// (docs/plans/release-pool-and-ceilings.md, stage 3). release_digest_rows gives
// one row per portal user, release and package; this groups them into one plain
// text email per user with three sections: new this week, limits lifting soon,
// and open to everyone. A user with nothing in any section gets no email.
import { formatDate, formatMonthDay } from "@/lib/date-format";
import { plural } from "./plural";
import { bbl, heldToLimits, roundBbl, shiftDays } from "./release-view";

/** One release_digest_rows row (numbers already parsed). */
export type DigestRow = {
  /** digest_week is the Monday of the week, the key that keeps it to one digest a week; today is the brewery's date. */
  brewery_id: string; brewery_name: string; customer_id: string; customer_name: string; user_id: string; digest_week: string; today: string; lift_days: number;
  brand: string; package: string; release_id: string; batch_id: string; sku_id: string; ships_from: string; orders_close_on: string | null;
  new_this_week: boolean; badge: string; bbl_per_unit: number | null; limit_left_bbl: number | null; limit_lifts_on: string | null; suggested_qty: number | null;
};

/** One email to queue (queue_release_digest). */
export type Digest = { breweryId: string; customerId: string; userId: string; week: string; subject: string; text: string };

/** One batch on one ship date: the packages of it a customer can order. */
function beers(rows: DigestRow[]) {
  return [...Map.groupBy(rows, (row) => `${row.ships_from}|${row.batch_id}`).values()].map((batch) => {
    const [first] = batch;
    return {
      rows: batch, brand: first.brand, shipsFrom: first.ships_from,
      dates: `ships ${formatDate(first.ships_from)}${first.orders_close_on ? ` · order by ${formatDate(first.orders_close_on)}` : ""}`,
      packages: batch.filter((row) => row.badge !== "out").map((row) => row.package),
      isNew: batch.some((row) => row.new_this_week),
      limitLeft: first.limit_left_bbl, liftsOn: first.limit_lifts_on,
      // Past the day ceilings lift, what is left is open to everyone.
      lifted: shiftDays(first.ships_from, -first.lift_days) <= first.today,
    };
  }).filter((beer) => beer.packages.length);
}

/** The digests to queue: one per portal user who has something to read. `portalUrl` is the site's origin. */
export function buildReleaseDigests(rows: DigestRow[], portalUrl: string): Digest[] {
  return [...Map.groupBy(rows, (row) => `${row.customer_id}|${row.user_id}`).values()].flatMap((mine): Digest[] => {
    const [first] = mine;
    const all = beers(mine);
    const fresh = all.filter((beer) => beer.isNew);
    // Only beer the email gives a usual quantity for shares the limit: an older date it leaves out would cut one unseen.
    const held = heldToLimits(fresh.flatMap((beer) => beer.rows).map((row) => ({
      releaseId: row.release_id, batchId: row.batch_id, shipsFrom: row.ships_from, qty: row.suggested_qty ?? 0, bblPerUnit: row.bbl_per_unit, limitLeftBbl: row.limit_left_bbl,
    })));
    const usual = (beer: (typeof all)[number]) => {
      const packages = beer.rows.filter((row) => held.get(row.release_id)! > 0).map((row) => `${held.get(row.release_id)} × ${row.package}`);
      return packages.length ? `Your usual: ${packages.join(", ")}` : undefined;
    };
    const lifting = all.filter((beer) => beer.liftsOn && beer.liftsOn <= shiftDays(first.today, 7));
    const open = all.filter((beer) => beer.lifted && !beer.isNew);
    if (!fresh.length && !lifting.length && !open.length) return [];
    const limit = (beer: (typeof all)[number]) => {
      if (beer.limitLeft == null || !beer.liftsOn) return undefined;
      const until = formatMonthDay(beer.liftsOn);
      if (roundBbl(beer.limitLeft) > 0) return `You can order ${bbl(beer.limitLeft)} bbl more of this batch until ${until}.`;
      return `You have reached your limit on this batch until ${until}.`;
    };
    const section = (title: string, lines: string[]) => (lines.length ? [title, ...lines, ""] : []);
    const hasUsual = held.values().some((qty) => qty > 0);
    const text = [
      `Pre-orders from ${first.brewery_name} for ${first.customer_name}`, "",
      ...section("NEW THIS WEEK", fresh.flatMap((beer) => [`${beer.brand} · ${beer.dates}`, `  ${beer.packages.join(", ")}`, ...[usual(beer), limit(beer)].filter((line) => line !== undefined).map((line) => `  ${line}`)])),
      ...section("LIMITS LIFTING SOON", lifting.map((beer) => `${beer.brand} · ${beer.dates}: the limit lifts ${formatMonthDay(beer.liftsOn!)}. ${limit(beer)}`)),
      ...section("OPEN TO EVERYONE", open.map((beer) => `${beer.brand} · ${beer.dates}`)),
      ...(hasUsual ? ["Pre-order may round quantities up to full pallet layers and adjust them based on current availability and what’s in your cart."] : []),
      `${hasUsual ? "Review suggested order" : "View pre-orders"}: ${portalUrl}/portal/pre-order?suggested=1`,
    ].join("\n");
    const news = fresh.length ? `${plural(fresh.length, "new beer")} to pre-order` : "pre-orders open this week";
    // An email subject cannot hold a line break, which an imported name may.
    const subject = `${first.brewery_name}: ${news} for ${first.customer_name}`.replace(/\s+/g, " ");
    return [{ breweryId: first.brewery_id, customerId: first.customer_id, userId: first.user_id, week: first.digest_week, subject, text }];
  });
}
