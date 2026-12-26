# Price groups: one band that owns price and barcode (decided 2026-09-07, #189)

Status: shipped. The tables, the price lookup and the naming standard are in
`2026-09-07-mgr-pricing-grid-naming.md`. The barcode table and its 2026-10-14
decisions are in `docs/plans/price-group-barcodes.md`. Code and migrations cite
the decision numbers below.

v1's `pricing_tiers` row was `{ name, default_upc, cogs_max }`: it banded products
by cost, dictated a shared barcode and anchored the price matrix. That bundling is
right. One `default_upc` per row is not. Price varies by format in the same
table, so a ½ bbl keg and a 24-pack in one tier would share one barcode, which no
distributor accepts.

## Decisions

**D1 — The name is price group.** The row owns a barcode and a cost band, so
neither "price list" nor "price tier" describes it.

**D2 — The group owns the barcode.** Every SKU in a group scans as that group's
code for its format. This is the shelf-UPC pattern: a rotating series rings up
identically and the retailer never re-keys. A barcode on the format was rejected:
it is honest only if the barcode never varies by band.

*Amended 2026-10-14 (owner):* a SKU's own `skus.upc`, when set, wins over the
group's code and is labelled "SKU override". `skus.upc` stays unique within the
brewery, so an override is one SKU's own.

**D3 — The barcode is per group × format, and nullable.** A 12 oz can and a 16 oz
can are two formats, so they get two codes with no new mechanism. No code is a
permanent legitimate state: kegs move on lot numbers and SCC labels, not retail
scans.

**D4 — An empty UPC is quiet; an empty price is loud.** A missing price blocks the
sale. A missing barcode gets no warning, because it would nag forever about a keg
that is correct. The empty UPC reads "none", not a blank or an em dash. A blank
reads as not yet filled in.

**D5 — The group binds on the brand, not the SKU.** The group is a cost band, and
cost is a property of the beer, not the package. Per-SKU binding would allow a
brand whose keg is in one group and case in another.

**D6 — Nothing is priced on the recipe version.** A version is a process spec. The
same formula packaged under two brands can carry two prices, and a group on the
version would cut a new immutable version every time a band changed. The optional
default on the recipe parent was dropped (#903, closed not planned 2026-10-16),
because the brand owns the group. `recipes.default_price_group_id` still exists
and nothing reads it.

**D7 — Bands suggest, a person confirms.** The cost ceiling is dollars per barrel
of recipe cost. The brand page suggests the first group, in position order, whose
ceiling is at or above the brand's recipe cost, and skips groups with no ceiling
(`lib/mgr/price-group-suggestion.ts`). Ceilings need not rise with position, so a
band is not "above the previous group's ceiling". A person accepts the suggestion.
A group is never assigned automatically.

**D8 — "Tier" is retired vocabulary.** A distributor uses "tier" for the product
type (an IPA), v1 used it for a COGS band, and v2's screens used it for a customer
price list. With three live meanings the word cannot carry ours.

**D9 — The group is its own axis; style and category do not price.** Confirmed
2026-09-07: price follows cost, not product type. Style is the product type,
which a distributor calls a "tier". Category is release cadence. Only the price
group prices. IPAs cluster in one band because they cost alike, which is
coincidence, not mechanism. "Barrel-aged" can be both a category and a group: it
is a cadence that also costs more. If every category came to mirror a group, the
band would not be independent and D7 should be revisited.

## Resolution chain

    skus.upc, else SKU → brand → price group → (group × format) UPC

It is derived on read and never stored. A missing group or code gives no barcode.

MGR only stores and shows the code. It is not sent to Square as a variation GTIN,
to QuickBooks, or to labels.
