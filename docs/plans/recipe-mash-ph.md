# Recipe mash pH estimate

Status: deferred until after v1 (owner, 2026-12-26). Nothing is built. It depends on
`docs/plans/recipe-srm.md`, also unbuilt.

The Water sheet takes a **Target mash pH**, which is a wish. The brewer wants the
pH the recipe would actually land on, and wants to watch it move as acid is added.

## What the brewer sees

- **Water sheet.** Under **Target mash pH**, a line reads *Estimated mash pH
  5.52 · 0.12 above target*. It changes as the grain, the mash water, the salts
  and the acids change. It is a read-out, never a field.
- **Acid additions.** An acid is a water addition like a salt, in mL, at the
  *Mash* stage. Adding 150 mL of lactic acid lowers the estimate as you type.
- **Recipe page.** The water line above the brew-day list reads *mash pH 5.40
  target · 5.52 estimated*.
- **Missing data.** With a gap there is no figure. The line names the gap:
  *Mash pH not estimated: no alkalinity on Lolev default; no malt type on
  Pilsner, Oats.* Nothing is assumed.
- **Brew day** is unchanged. Its **Mash pH** field stays the measured reading.

## What is missing

Checked on the dev database on 2026-12-11.

| The estimate needs | What exists | Gap |
|---|---|---|
| How acidic each malt is | Nothing | A malt type and a color per malt |
| Calcium and magnesium added by salts | The formula in `lib/water-chemistry.ts`. No material says which salt it is | `materials.salt`, designed in the 2026-09-14 salt spec and never built |
| Which acid, and how strong | No acid material exists and no recipe has an acid addition. mL is treated as grams | An acid kind and a strength on the material |
| Source water alkalinity | `water_profiles.alkalinity_ppm`, optional | None. A profile without it is a named gap |
| Mash water and grain weight | `mash_water_gal`, mash lines, `batch_bbl` | None. A recipe without a batch size is a named gap |

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Stored result | None. Computed on read by one pure function, `lib/mash-ph.ts` | Same as OG, IBU and SRM. v1's second SQL copy drifted |
| Model | Grist pH in distilled water, shifted by the mash water's residual alkalinity over the water-to-grain ratio | The standard spreadsheet method. Its inputs are ones a brewer can read off a sack and a water report |
| Malt acidity | A **Malt type** pick on the material (*Base*, *Crystal*, *Roasted*, *Acidulated*) plus the color from `recipe-srm.md` for crystal malts | A typed distilled-water pH is more exact, but few sacks print it |
| Acid | `materials.acid` (*lactic*, *phosphoric*) and `materials.acid_strength_pct` | Strength varies by product: lactic is sold at 80% and 88% |
| Salt identity | Build `materials.salt` exactly as the salt spec wrote it | Already designed. It also unlocks **Suggest additions** and the ion read-out |
| Which additions count | *Mash* stage only | Sparge and kettle additions do not touch the mash |
| Alkalinity | The profile's **Alkalinity as CaCO3**. Bicarbonate never stands in | The guide already says so |
| Constants | Pinned by two worked examples in the test, taken from a published source the owner approves | A formula nobody checked reads as precise while wrong |
| Precision shown | Two decimals, labelled *estimated* | A meter reads two; the word carries the doubt |
| Suggest an acid amount | Not in this plan | Not asked for. One function away once the estimate exists |

## Build notes

```sql
alter table public.materials
  add column salt text check (salt in ('gypsum','calcium_chloride','epsom_salt','baking_soda','chalk','table_salt','magnesium_chloride')),
  add column acid text check (acid in ('lactic','phosphoric')),
  add column acid_strength_pct numeric(5,2) check (acid_strength_pct > 0 and acid_strength_pct <= 100),
  add column malt_type text check (malt_type in ('base','crystal','roasted','acidulated')),
  add constraint materials_acid_has_strength check ((acid is null) = (acid_strength_pct is null));
```

- `public.upsert_material` gains the four parameters. Extend it as the build notes
  in `recipe-srm.md` say.
- The salt list comes from the `Salt` type and `SALT_PPM_PER_G_PER_L` in
  `lib/water-chemistry.ts`, so there is no second list. The acid and malt type
  lists go in `lib/mgr/enums.ts`.
- `mashPh` reuses `SALT_PPM_PER_G_PER_L` and `gramsOf`, and `LB_PER` from
  `lib/recipe-gravity.ts`. It returns an estimate, a list of named gaps, or none.
- Tests: both worked examples; more acid lowers the pH, more alkalinity raises it,
  calcium lowers it; each missing input is a named gap; a sparge or kettle addition
  changes nothing; an acid without a strength is refused.
- `WaterView` takes the estimate as text. `chemistryKnown` turns true in
  `app/(app)/recipes/[id]/schedule-sheets.tsx`, which also turns on **Suggest
  additions** and the ion read-out.
- On the Material sheet, Salt and Acid show on *chemical* materials, Strength only
  once an acid is picked, and Malt type on *malt* only.
- The guide loses "The sheet does not suggest salt additions or show an ion
  read-out yet."
- Each new command field needs its meaning in `lib/mgr/field-vocabulary.ts`.

## Questions for the owner

1. **Wait for SRM, or type the malt's pH?** This plan waits, because crystal malt
   acidity reads the color SRM adds. The alternative is one typed *Mash pH in
   distilled water* per malt, and no dependence on color.
2. **Which worked examples pin the formula?** A water spreadsheet the owner
   already trusts, or a past brew with a measured mash pH, would both do.
3. **Saved copies.** OG and IBU freeze the material's values when a copy is saved.
   This plan does not freeze salt, acid or malt type, so editing a material moves
   an old copy's estimate. Is that acceptable?
4. **Data entry.** About 5 salts and a few dozen malts need their new fields set
   on dev and Production before any recipe shows a figure. Does the owner set them,
   or approve a one-off fill?
5. **Release scope.** D8 of the v1 completeness audit (2026-09-27) defers live salt
   suggestions to post-v1 and keeps acids and mash-pH prediction out of scope. This
   plan builds all three. Does it wait until after v1?
