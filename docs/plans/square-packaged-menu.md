# Square menu: 4-packs from taproom cases

Status: built (#1099, 2026-10-22; sale volume fixed in #2415, 2026-12-24). Square
sandbox and hosted acceptance is part of #311 (`TODO.md`).

A Square location's menu publishes what its taproom bin can sell: draft pours and
4-packs. A case is six 4-packs. Stock stays on the Case SKU.

## Decisions (owner, 2026-10-21)

- **One stock, the Case SKU.** A 4-pack is 1/6 case. There are no Four Pack SKUs
  and no repack on arrival. 2.5 cases show as 15 4-packs.
- **The ratio is the package-contents link**, Case = 6 × Four Pack, set once per
  brewery under **Package contents**. A Case with its own typed volume may compose
  only when that volume equals its contents' total, within 0.000001 bbl.
- **MGR publishes products to Square.** The catalog pull from Square remains only
  to attribute sales of items MGR did not publish.
- **Price** is the sale channel's price for the beer's price group and the Four
  Pack format. An unpriced package is not published.
- **A sale maps to the Case SKU** and adds no expected keg draw. Its volume is the
  Four Pack that was published, not the Case.
- **Archive, never delete (owner, 2026-10-22).** MGR keeps one poured item and
  one packaged item in Square while they exist. When a publish leaves an MGR-owned item at
  no location, MGR archives it. It restores the same item when the beer returns.
  Square keeps an archived item's ID and order references; a delete does not.
  Catalog sync must treat an archived item as available, not missing.
  Each confirmed item deletion rejects once and releases only that item's ownership link.
  A corrected attempt creates a new item if offered, or omits it if sold out.
  Multiple deleted items may need successive corrected attempts.
  Sales retain their mappings and published serving sizes in MGR's history.
  A deleted variation is recreated only if offered, without replacing its parent item.

## Known gap

- Four Pack sales reconciled before #2415 keep the Case volume, because a saved
  expectation is frozen. Variance for those count periods stays overstated until a
  separate one-off data fix. A later return of such a sale takes back one Four Pack.

## Not built

- Counting the taproom in 4-packs. Counts stay in whole cases, and an opened case counts as
  one until it is empty (owner, 2026-12-26). Stock can read up to five 4-packs too high for
  each opened case.
- 4-packs on the website feed. `get_published_pos_menu` returns pours only.
- Selling whole cases on Square.
