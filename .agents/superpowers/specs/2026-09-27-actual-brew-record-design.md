# Actual brew record and material corrections (#622)

Status: shipped as `record_brew_day`, `correct_brew_record` and `record_batch_addition`.
Screens and saved pulls are in `docs/plans/brew-day-revamp.md`. It implements D3 and D19 of
`2026-09-27-v1-completeness-audit.md`.

## Rules

- Planning never uses material. On-hand still includes ingredients already used in a brew
  until the brewer records it.
- `brew_records` is append-only. There is one original per batch and turn, and one successor
  per revision. Later turns top up the batch's open tank and keep the first brew date.
- Each record freezes the batch's own recipe version, never the latest one. It keeps planned
  and actual values apart. A missing measurement stays empty, and a prediction is never
  shown as a reading.
- A substitute names the material actually used.
- Brew day covers mash, boil, whirlpool and water. Dry hop, fermentation and packaging rows
  stay planned. `record_batch_addition` records additions after knockout.
- An `other` ingredient is not assumed to be brew day. The brewer adds it when it was used.
- MGR never converts between mass and volume.
- Ingredients are confirmed, confirmed as none, or marked pending (since 2026-12-23). A
  pending turn uses no stock until `correct_brew_record` confirms it. See **Pending brew
  ingredients** in `brewing-domain.md`.
- A batch recorded before this feature shows that ingredient use was not captured. MGR does
  not fill it in.
- v1's split and blend table and its editable event list were left out on purpose.

## Correcting a brew record

- The correction reverses that revision's ingredient movements and posts the replacements.
  Stock is checked after both.
- A changed knockout volume posts a `measurement` adjustment. A correction never rewrites
  `initial_bbl`.
- The vessel and brew date cannot change. A correction cannot become a different brew.
- Only the current revision can be corrected. Ingredients and process values can be
  corrected at any time (#1662).
- A volume change also needs an open batch and occupancy, no filed report ending on or after
  the brew date, a positive resulting volume, and room in the vessel.
- Lock order: cellar workflow, vessel, batch and occupancy, then the material ledger.

## Material compensation, shared with #623 and #647

- `material_movements.compensates_id` points to one original movement. The new row has type
  `adjustment`, the exact opposite quantity, and the same bucket and cost. The sign rules
  forbid a positive `consumption` or a negative `receipt`.
- An original is compensated at most once, and a compensation cannot be compensated.
- Replacement movements belong to the corrected business record, so history explains both.
- Cost readers must leave out superseded receipts themselves. There is no valuation model.
