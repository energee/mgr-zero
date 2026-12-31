# Recipe builder: a version you can brew from

Status: decided 2026-09-07 and shipped, except the brewery source water in D8.
Code and migrations cite the D numbers below. The recipe page's layout has since
moved on: see `docs/plans/recipe-run-sheet.md`.
"v1" here is `~/Repos/mgr`.

## Decisions

**D1. A version is the executable process spec.** Everything a brewer follows on
the day lives on the version, and Brew day reads it.
- Rejected: a minimal version that gains a field only when another screen needs
  it. The brewer could not brew from it.
- Rejected: full v1 parity. It bundles decisions invisibly.

**D2. Repetition earns a surface; field count does not.** Mash steps,
fermentation stages and water additions are ordered lists with add, remove and
reorder, so each gets its own sheet. The whirlpool happens once, so it does not.
Whirlpool time and whirlpool rest are two fields on purpose: stir time and stand
time differ for breweries that run both.

**D3. No number restates the batch size.** v1 stored `batch_size_bbl`,
`volume_bbl` and `target_ko_volume_bbl`, three copies of one number. Pre-boil
volume is separate because it differs from the batch size by a knowable amount
and drives boil-off. Changed 2026-11-10 by the owner: the batch size is saved, in
one column, `recipe_versions.batch_bbl`. This design had kept it off the version.

**D4. No typed mash temperature.** Every mash step carries a temperature, and a
second field could disagree with the schedule. `recipe_versions.mash_temp_f`
stays as a derived column (decided 2026-09-13): the RPC fills it from the
saccharification rest, the longest step from 144 to 162 °F. The gravity formula
does not read it. The rest acts through the yeast attenuation
(`docs/plans/mash-temp-attenuation.md`).

**D5. No stored schedule totals.** v1 kept `fermentation_days` and
`conditioning_days` beside the stage list that sums to them. The list is the
source, and the sheet shows the total.

**D6. Step type and step name both stay.** A recipe can have two infusion steps.
The type says what the brewer does; the name says which step it is.

**D7. One stage per water addition.** v1 gave each addition a `timing` and a
`target`. For water chemistry those are one fact, because a salt added at mash
time goes into the mash water. One stage (mash, sparge or kettle) loses nothing
and cannot contradict itself.

**D8. The source water belongs to the brewery.** Source water is what comes out
of the tap, so it does not change with the beer. The design is a Settings value
that a recipe overrides only for an RO blend or a second supply. v1 stored it on
each recipe, so a new water report meant editing all of them.
- **Not built.** Today each recipe picks its source profile, and one without a
  pick reads "No source". The v1 completeness audit (its own D8, 2026-09-27)
  defers the brewery default to the post-v1 salt-suggestion work.

**D9. One note on a version, not three.** v1 had `brew_day_notes`,
`tasting_notes` and `development_notes` with no rule about which gets what. That
fills one and leaves two empty.

**D10. Superseded 2026-09-27.** This design kept Brew day from recording what
happened in the mash. `brew_records` now stores the confirmed ingredients and
process readings (`2026-09-27-actual-brew-record-design.md`).

## Named, not designed

How the data this spec named is stored, and why:

- `mash_schedule` and `fermentation_schedule` are JSONB arrays on the version,
  not child tables. They are always read with their version and never queried
  alone. A version is immutable, so no partial update exists.
- `water_profiles` is a catalog entity. Many recipes reference one profile, so a
  new water report is one edit. A profile has no source or target role (owner,
  2026-10-23, #1205). The recipe has no quick-create for one; its Water sheet links
  to the Water profiles page.
- `recipe_water_additions` holds one row per salt or acid. Its material comes
  from the materials catalog, so a salt is bought and stocked like any other.
- An ingredient line has a structured stage and timing, not a text subtitle.

## Calculations

This design records inputs only. Salt suggestions and the ion read-out are in
`2026-09-14-water-salt-suggestions-design.md`. A mash pH estimate is planned in
`docs/plans/recipe-mash-ph.md`. A computed water figure follows the OG, FG and
ABV rule: one shared pure function, never stored.
