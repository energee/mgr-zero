# Recipe manager: Batch actuals, the cellar plan and IBU

Status: PRs 1 to 3 shipped in #1767 (merged 2026-11-05). PR 4, yeast pitch rate,
is not built and waits for approval.

A recipe makes a prediction, a batch measures the result, and the gap informs the
next copy. MGR can do this because it already holds the batches, readings and stock.

## Decisions

- Every measured figure is computed on read. No outcome is stored.
- MGR shows the gap and the brewer decides. Nothing changes a saved recipe.
- A missing input gives a stated reason or a lower bound, never a guess.
- No typed `target_ibu`, no IBU actuals and no IBU in SQL. The `target_ibu`
  column stays, and no screen reads or sets it.
- No yeast viability, harvest or generation tracking.
- No efficiency from recorded mash consumption, because imported batches record none.
- No separate analytics page. Comparison stays on the recipe page.

## PR 1: Batch actuals

The formulas are in `lib/recipe-gravity.ts`. Pooling and tank rows are in
`docs/plans/recipe-run-sheet.md`.

- OG is the first gravity reading, because `brew_records` holds no measured OG.
  168 of 179 imported first readings fell between 8 and 22 °P, so it holds up.
- FG is the last gravity reading and needs a second one. An open batch's FG can
  still move, so its row says `still open`.
- Efficiency uses both the planned barrels, which the grain follows, and the
  knockout. A short knockout must not read as higher efficiency: 28.5 of 30 bbl
  at a true 72% shows 72%. Imported batches set `planned_bbl` to their knockout, so
  nothing is corrected for them.
- An open batch shows no efficiency and stays out of the summary line. Nothing
  records how many turns it will have, so turn 1 of a two-turn batch would read
  about half its true figure.
- Figures show unfiltered, with no 40 to 100% band, because hiding a number
  hides a bad reading. 13 of 77 imported batches read under 60% attenuation.
- The summary line states the gap and gives no advice. The Recipe numbers sheet
  offers the measured number (`docs/plans/derived-assumptions.md`).

## PR 2: the cellar plan

Prep, Brew day and the recorded batch list the fermentation stages and every later
addition (`cellarPlanRows`). Prep and Brew day total for the planned barrels. A
recorded batch totals each turn's own knockout, never the planned barrels.

## PR 3: IBU

The formula and its texts are in `lib/recipe-ibu.ts`.

- Boil hops use Tinseth. Whirlpool hops count at a flat 5%, which is v1's value.
  A boil-only IBU would estimate nothing for 122 of 168 imported recipes with
  hops, and none of the 209 whirlpool hop lines has a time. It is a rough
  estimate, and the page says so.
- Alpha acid freezes on each saved copy, like extract potential, so a material
  edit moves no saved copy. A copy saved without it reads "IBU not estimated"
  until **Refresh from Materials** saves it again.
- A material's hop kind is read live, not frozen, because kinds rarely change.

**Open: alpha acid on imported recipes.** On 2026-11-04, 0 of 139 hops in MGR had
alpha acid and 67 of 140 did in Lolev. A local-only fill could write
`materials.alpha_acid` and the null `alpha_snapshot` values on imported copies.
It needs its own go-ahead per database.

## PR 4: yeast pitch rate (not built)

94 of 169 recipes in Lolev have a target pitch rate. All 8 yeast materials are
stocked by `each`, so cells per unit means cells per pack.

- Unit: million cells per mL per °P, above 0 and at most 5.
- Packs = ceil(rate × 10^6 × knockout bbl × LITERS_PER_BBL × 1000 × OG °P ÷
  (cells per unit × 10^9)).
- Goldens at a rate of 0.75 and 200 billion cells per unit: 13.27 °P and 15 bbl
  give 87.6, so 88 packs. 9.71 °P and 14.6 bbl give 62.4, so 63 packs.
- `per_bbl_qty` stays required, because Planning demand reads it. A line without
  a rate keeps its per-barrel display.
- Columns: `materials.cells_per_unit numeric(10,3)`, above 0, in billion cells per
  base unit; `recipe_ingredients.pitch_rate numeric(5,3)`, above 0 and at most 5.
  The command caps `cellsPerUnit` at 100000.
- `create_recipe_version` writes the rate and refuses it on a non-yeast line.
  `upsert_material` takes the cells per unit. `private.brew_plan_snapshot` adds
  `cellsPerUnit` to each ingredient. Copy each body from its latest definition.
- The brewer types the rate on the Ingredient sheet and the cells per unit on the
  Material sheet.
- Packs show in `cellarPlanRows` (`lib/mgr/brew-prep-view.ts`), because a yeast
  line is a fermentation-stage line: "pitch 0.75 M cells / mL / °P · 63 packs for
  14.6 bbl". With no rate, no cells or no OG there is no pack count.
- Update the yeast scope note in `.agents/superpowers/specs/brewing-domain.md`.
