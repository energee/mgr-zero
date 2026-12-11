# Recipe mash pH estimate

Status: Phase 1 plan, awaiting approval. Nothing is built. Branch
`feat/recipe-mash-ph`, cut from `main` once the plan is approved. PR to `main`.

## Why

The Water sheet takes a **Target mash pH**, which is a wish. The brewer wants
the pH the recipe would actually land on, and wants to watch it move as acid
is added. Today nothing in the app can work that out.

## What the brewer sees

- **Water sheet.** Under **Target mash pH**, a line reads *Estimated mash pH
  5.52 · 0.12 above target*. It changes as the grain, the mash water, the
  salts and the acids change. It is a read-out, never a field.
- **Acid additions.** An acid is a water addition like a salt, in mL, at the
  *Mash* stage. Adding 150 mL of lactic acid lowers the estimate as you type.
- **Recipe page.** The water line above the brew-day list reads *mash pH 5.40
  target · 5.52 estimated*.
- **Missing data.** With a gap there is no figure. The line names the gap:
  *Mash pH not estimated: no alkalinity on Lolev default; no malt type on
  Pilsner, Oats.* Nothing is assumed.
- **Brew day** is unchanged. Its **Mash pH** field stays the measured reading.

## What is missing today

Checked on the dev database on 2026-12-11.

| The estimate needs | What exists | Gap |
|---|---|---|
| How acidic each malt is | Nothing. Malt color is planned in `recipe-srm.md`, not built | A malt type and a color per malt |
| Calcium and magnesium added by salts | The formula in `lib/water-chemistry.ts`. No material says which salt it is | `materials.salt`, designed in the 2026-09-14 salt spec and never built |
| Which acid, and how strong | No acid material exists. No recipe has an acid addition. mL is treated as grams | An acid kind and a strength on the material |
| Source water alkalinity | `water_profiles.alkalinity_ppm`, optional | None. A profile without it is a named gap |
| Mash water and grain weight | `mash_water_gal`, mash lines, `batch_bbl` | None. A recipe without a batch size is a named gap |

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Stored result | None. Computed on read by one pure function | Same as OG, IBU and SRM. v1's second SQL copy drifted |
| Model | Grist pH in distilled water, shifted by the mash water's residual alkalinity over the water-to-grain ratio | The standard spreadsheet method. Its inputs are ones a brewer can read off a sack and a water report |
| Malt acidity | A **Malt type** pick on the material (*Base*, *Crystal*, *Roasted*, *Acidulated*) plus the color from `recipe-srm.md` for crystal malts | A typed distilled-water pH is more exact, but few sacks print it |
| Acid | `materials.acid` (*lactic*, *phosphoric*) and `materials.acid_strength_pct` | Strength varies by product: lactic is sold at 80% and 88% |
| Salt identity | Build `materials.salt` exactly as the salt spec wrote it | Already designed. It also unlocks **Suggest additions** and the ion read-out |
| Which additions count | *Mash* stage only | Sparge and kettle additions do not touch the mash |
| Alkalinity | The profile's **Alkalinity as CaCO3**. Bicarbonate never stands in | The guide already says so |
| Constants | Pinned by two worked examples in the test, taken from a published source the owner approves | A formula nobody checked reads as precise while wrong |
| Precision shown | Two decimals, labelled *estimated* | A meter reads two; the word carries the doubt |
| Suggest an acid amount | Not in this plan | Not asked for. One function away once the estimate exists |

## Order and dependencies

`recipe-srm.md` must land first, because crystal malt acidity reads the color
it adds. If you would rather not wait, the alternative is a typed
*Mash pH in distilled water* on each malt, and this plan drops its dependence
on color.

## Database

One migration, `supabase/migrations/<stamp>_material_mash_chemistry.sql`,
with a timestamp later than every migration on `main`:

```sql
alter table public.materials
  add column salt text check (salt in ('gypsum','calcium_chloride','epsom_salt','baking_soda','chalk','table_salt','magnesium_chloride')),
  add column acid text check (acid in ('lactic','phosphoric')),
  add column acid_strength_pct numeric(5,2) check (acid_strength_pct > 0 and acid_strength_pct <= 100),
  add column malt_type text check (malt_type in ('base','crystal','roasted','acidulated')),
  add constraint materials_acid_has_strength check ((acid is null) = (acid_strength_pct is null));
```

`public.upsert_material` gains the four parameters, so the old signature is
dropped and re-granted. Its body is copied from its latest definition at build
time, never from this plan. Merging deploys production and pushes the
migration to hosted. That step is ask-first.

## Tasks

Each task names its test first and starts by watching it fail. UI rendering is
checked in a browser. Order: 1, then 2 and 3 in parallel, then 4 and 5 in
parallel, then 6.

1. **Migration, lock, types.** Test first: pin the new `upsert_material`
   signature in `tests/rpc-allowlist.test.ts`. Run
   `MGR_TEST_DB_RESET=1 scripts/test-db.sh`, `bun run types:database`,
   `bun run migrations:lock`. Accept: `migrations-applied`, `rpc-allowlist`, tsc.

2. **Commands.** Test first: `tests/purchasing.test.ts` (each field saves; an
   edit that omits one keeps it; an acid without a strength is refused).
   - Files: `lib/commands/purchasing.ts` (`upsert_material`, `list_materials`).
   - Types: `salt: z.enum(SALTS).optional()`, `acid: z.enum(ACIDS).optional()`,
     `acidStrengthPct: z.number().gt(0).max(100).optional()`,
     `maltType: z.enum(MALT_TYPES).optional()`. `SALTS` comes from the
     existing `Salt` type and `SALT_PPM_PER_G_PER_L` in
     `lib/water-chemistry.ts`, so there is no second list. `ACIDS` and
     `MALT_TYPES` go in `lib/mgr/enums.ts`.
   - Accept: vitest on `mgr_test`, tsc, `bun run docs:api`.

3. **`mashPh`.** Test first: `tests/mash-ph.test.ts` (both worked examples;
   more acid lowers it; more alkalinity raises it; calcium lowers it; each
   missing input is a named gap; a sparge or kettle addition changes nothing).
   - Files: `lib/mash-ph.ts` (new). It reuses `SALT_PPM_PER_G_PER_L` and
     `gramsOf` from `lib/water-chemistry.ts` and `LB_PER` from
     `lib/recipe-gravity.ts`.
   - Types: `MashPh = { kind: "estimate"; ph: number } | { kind: "gaps";
     gaps: string[] } | { kind: "none" }`; `mashPh(input): MashPh`;
     `mashPhText(result, target?: number): string | undefined`.
   - Accept: vitest, tsc.

4. **Water sheet and recipe page.** Test first: `tests/water-view.test.ts`,
   `tests/recipe-view.test.ts`, `tests/mgr-screens.test.ts`.
   - `WaterView` takes the estimate line as text and draws it under Target
     mash pH. `chemistryKnown` turns true on the live sheet, which also
     unlocks **Suggest additions** and **Against target**.
   - `SaltMaterial` carries `acid` and `acidStrengthPct`. `RecipeWaterView`
     gains `estimatedMashPh`.
   - Files: `components/mgr/views/water.tsx`, `lib/mgr/recipe-process-view.ts`,
     `lib/mgr/recipe-view.ts`, `lib/mgr/recipe-day-view.ts`,
     `app/(app)/recipes/[id]/schedule-sheets.tsx`,
     `app/(app)/recipes/[id]/recipe-version-form.tsx`,
     `lib/mgr/fixtures/production.ts`, `components/mgr/screens.tsx`.
   - Accept: vitest, the screen proof list, browse a recipe with an acid.

5. **Material sheet.** Test first: `tests/purchasing-view.test.ts` (Salt and
   Acid on *chemical* materials, Strength only once an acid is picked, Malt
   type on *malt* only).
   - Files: `lib/mgr/material-view.ts`, `components/mgr/views/material.tsx`,
     `app/(app)/materials/material-form.tsx`, `lib/mgr/fixtures/purchasing.ts`.
   - Accept: the screen proof list, browse `/materials`.

6. **Docs.** Staff guide: the new Material fields, the estimate line, the
   gaps and what the estimate leaves out. Remove "The sheet does not suggest
   salt additions or show an ion read-out yet." Update the Water and Material
   records in `components/mgr/screens.tsx` and `lib/mgr/field-vocabulary.ts`.
   Accept: `tests/docs.test.ts`, `tests/design-docs.test.ts`,
   `tests/api-docs.test.ts`.

## Questions for the owner

1. **Wait for SRM, or type the malt's pH?** The plan waits for
   `recipe-srm.md`. The alternative is one typed number per malt.
2. **Which worked examples pin the formula?** A water spreadsheet you already
   trust, or a past brew with a measured mash pH, would both do.
3. **Saved copies.** OG and IBU freeze the material's values when a copy is
   saved. This plan does not freeze salt, acid or malt type, so editing a
   material moves an old copy's estimate. Is that acceptable?
4. **Data entry.** About 5 salts and a few dozen malts need their new fields
   set on dev and Production before any recipe shows a figure. Do you set
   them, or do I prepare a one-off fill for you to approve?
