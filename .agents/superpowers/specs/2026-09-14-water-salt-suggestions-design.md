# Water salt suggestions: design

Status: decided 2026-09-14, half built. The calculation, the draft helpers and
the Water view shipped in #396. The live Water sheet hides the button and the
read-out, because no material says which salt it is. Turning them on is deferred
to post-v1 (v1 completeness audit D8, 2026-09-27).

A recipe's Water sheet suggests the brewing salts that bring the source water
closest to the target profile. The brewer can change any amount. The sheet shows
where each of the six ions lands against the target.

## Rules

- **One formula.** `waterChemistry` and `suggestSalts` in `lib/water-chemistry.ts`
  serve the editor preview and any server read. Nothing computed is stored.
- **Never guess a salt from a material's name.** Only the material's own `salt`
  value identifies it.
- **Volume basis.** Total brewing water is mash plus sparge gallons. Every
  addition counts toward that one total, whatever its stage.
- **Units.** Grams count as entered and ounces are converted. mL counts as
  grams; it is there for acids, which the solver ignores.
- **Suggestion.** Least squares over the six ions, no amount below zero, using
  only the salts the brewery stocks. Amounts round to 0.1 g and zeros drop. A
  small fixed-cap descent is enough, so this needs no dependency.
- **Split.** Each salt is divided between mash and sparge by volume. A stage that
  rounds to zero folds into the other.
- **Suggest additions replaces only the salts.** Acids and unknown materials stay
  where they were.
- **Read-out.** One row per ion, such as "180 of 200 ppm · −20". A row warns when
  it is more than 20 ppm off. Salts only add ions, so an ion the source already
  has too much of stays over the target.
- **Hide it until it works.** The button and the read-out are not drawn before
  materials carry a salt (#1481). An earlier version drew them locked.

Out of scope: mash pH prediction, acid suggestions, kettle-only targets and
per-stage targets.

## The seven salts

The ppm each salt adds is in `SALT_PPM_PER_G_PER_L` in `lib/water-chemistry.ts`.
Correct it there only. The numbers assume these forms:

| `salt` value | Label | Form |
| --- | --- | --- |
| `gypsum` | Gypsum | CaSO4·2H2O |
| `calcium_chloride` | Calcium chloride | CaCl2·2H2O |
| `epsom_salt` | Epsom salt | MgSO4·7H2O |
| `baking_soda` | Baking soda | NaHCO3 |
| `chalk` | Chalk | CaCO3 |
| `table_salt` | Table salt | NaCl |
| `magnesium_chloride` | Magnesium chloride | MgCl2·6H2O |

## Left to build

`docs/plans/recipe-mash-ph.md` (deferred until after v1) needs the same `materials.salt`
column and would turn this feature on. Build the column once.

1. Add `materials.salt text`, null allowed, with a check for the seven values.
2. `upsert_material` accepts `salt` and `list_materials` returns it. The Material
   sheet gets a **Salt · optional** pick with the seven labels.
3. Carry `salt` through `toRecipeMaterial` in `lib/mgr/recipe-process-view.ts`,
   and set `chemistryKnown` to true in `WaterSheet`
   (`app/(app)/recipes/[id]/schedule-sheets.tsx`).
4. Add the brewery's default source water to Settings, so a recipe that picks no
   source still gets suggestions. See D8 in `2026-09-07-mgr-recipe-builder.md`.
5. Update the staff guide. It says the Water sheet does not suggest salts and
   that Settings has no brewery-wide source default.
