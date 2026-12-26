# Price group barcodes: a UPC per price group × format

Status: shipped in `20261014120000_price_group_barcodes.sql` (#879). It builds
D2–D4 of `.agents/superpowers/specs/2026-09-07-mgr-price-groups.md`.

## Why

The brewery's price sheet gives each price tier one UPC. The can label carries
it, and the buyer may use it for any format. `skus.upc` cannot hold it, because
its unique index stops two SKUs from sharing a code, which is what a tier UPC
does.

## Decisions (user, 2026-10-14)

- **Stored per price group × format**, though the sheet has one UPC per tier, so
  a keg code can be added later without a schema change.
- **One code may cover several formats.** `upc` has no unique index here. The
  sheet's code goes on Four Pack and Case. Kegs stay empty.
- **The sheet is the source of truth.** The import writes it as-is.
- **SKU override (option b, amends spec D2).** A SKU's barcode is its own
  `skus.upc` when set, otherwise its group's code for its format. `skus.upc`
  keeps its unique index, so an override belongs to one SKU.
- **An empty UPC is quiet**; only an empty price is loud (D4).
- **Packaged formats only.** A pour never scans.
- **A barcode keeps nothing alive.** It is deleted with its price group.

## Rules that hold

- The effective code is derived on read, `SKU → brand → price group →
  (group × format)`, by `barcodeOf` in `lib/mgr/price-groups-view.ts`. There is
  no second copy in SQL.
- The primary key is `(price_group_id, format_id)`, without `brewery_id`. A key
  holding both foreign keys' columns made PostgREST read the table as a
  formats↔price_groups link, and every plain `formats → price_groups(name)`
  embed failed with PGRST201.
- The group code is staff-only. It must never join a portal projection, just as
  `skus.upc` is hidden from the portal.
- One read, `list_price_group_barcodes` (admin, sales). Pages for other roles
  skip it.
- Each format's UPC saves on its own sheet, so one bad code never blocks the
  price group save.

## Open

- **Group codes reach no label, Square or QuickBooks output.** MGR only stores
  and shows them. v1 had a tier UPC (`pricing_tiers.default_upc`) that nothing
  read either.
- **The check digit is not checked.** Any 8 or 12–14 digits pass, so a mistyped
  code imports as-is.
- **Every other staff role sees only a SKU's own UPC.** Widening the group code
  read (for example with a `sku_barcodes` view) is a product decision.
