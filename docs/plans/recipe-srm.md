# Recipe color (SRM)

Status: plan, awaiting approval. Nothing is built. The recipe page it fits
into is live (`docs/plans/recipe-run-sheet.md`).

The recipe page heads with OG, FG, ABV and IBU. Color is the missing figure, and
no material holds a malt color today.

## What the brewer sees

- **Materials.** A malt or fermentable adjunct takes **Color °L · optional**,
  copied from the sack or the spec sheet. It sits beside Extract potential and
  shows for the same kinds of material.
- **Recipe page.** A fifth figure, **SRM**, to one decimal, beside IBU.
- **Missing color.** If any counted line has no color, there is no SRM figure. A
  line under the figures names the materials: *SRM not estimated: no color:
  Pilsner, Oats; set Color under Materials, then Refresh from Materials on the
  current recipe.*
- **Refresh from Materials** offers a refresh when a newly typed color would give
  an SRM, because it already compares the figures as printed.

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Stored unit | °Lovibond on the material | It is what US sacks print and what the formula takes. SRM describes the beer, not the malt. |
| EBC | Not stored and no unit picker. The guide gives the conversion: °L ≈ (EBC + 1.2) ÷ 2.65 | One unit. |
| Per lot or per material | Per material | Color moves little between lots. |
| Bounds | 0 to 600 | 0 is a real answer for rice hulls. 600 covers roasted barley. |
| Formula | Morey: MCU = Σ(lb per bbl × °L) ÷ 31; SRM = 1.4922 × MCU^0.6859 | The standard estimate. Per barrel is post-boil, as gravity is. |
| Which lines count | Mash-stage lines | Gravity also counts sugar added at boil or whirlpool; color does not (question 3). |
| Missing data | No figure and a named gap. No lower bound, no default | v1 assumed 2 °L and looked precise while wrong. |
| Where it is computed | One pure function, `lib/recipe-srm.ts`, used by `get_recipe` and the live preview | v1 kept a second SQL copy that drifted. |
| Stored result | None. SRM is computed on read | Same as OG and IBU. |
| Freezing | `recipe_ingredients.color_snapshot`, written at save | A material edit must not move a saved copy. |

## Build notes

```sql
alter table public.materials
  add column color_lovibond numeric(6,2) check (color_lovibond >= 0 and color_lovibond <= 600); -- °L, as on the sack
alter table public.recipe_ingredients
  add column color_snapshot numeric(6,2); -- materials.color_lovibond when the copy was saved
```

Copy each function body from its latest definition at build time. On 2026-12-25
these were:

| Function | Latest definition | Change |
|---|---|---|
| `public.create_recipe_version` | `20261215052200_recipe_base.sql` | Same signature. The ingredient insert also writes `m.color_lovibond` to `color_snapshot`. |
| `public.upsert_material` | `20261216024024_fractional_cent_prices.sql`, then patched in place by `20261216030159` and `20261217180514`. Copy the body from `pg_get_functiondef` on a migrated database, or their guards are lost. | New `p_color_lovibond`, so drop the old signature and re-grant. An omitted value keeps the saved one. |

Give `p_color_lovibond` a default and put it last, and add it to the replay
payload only when it is sent, as `p_pack_name` does. The app still running
during the deploy then keeps saving materials.

Goldens for the tests:

| Grain bill per bbl | MCU | SRM |
|---|---|---|
| 44 lb at 2 °L | 2.8387 | 3.05 |
| 44 lb at 2 °L and 4 lb at 60 °L | 10.5806 | 7.53 |

- `recipeSrm(lines)` returns an estimate, a list of named gaps, or none. A line of
  0 °L adds nothing and is not a gap. A mash line with no color, or in a unit with
  no weight, is a gap. No mash line gives no figure.
- Reuse `LB_PER` (`lib/recipe-gravity.ts`) and `GALLONS_PER_BBL` (`lib/volume.ts`).
- In `lib/mgr/recipe-view.ts`, `RecipeFigures` and `figureStrip` gain the SRM, and
  `materialsNowGive` counts color gaps as it counts hop gaps. `RecipeMaterial`
  (`lib/mgr/recipe-process-view.ts`) carries the color.
- The grain bar's tints (`GRAIN_TINTS` in `components/mgr/views/recipe.tsx`) can
  then follow malt color.
- The guide gains the Color field, the SRM figure and its gap line, the EBC
  conversion, and that fruit and late-added sugars do not count.

## Open questions for the owner

1. **Existing recipes.** All 169 imported recipes will read "SRM not estimated"
   until their malts have a color and each recipe is refreshed. Should a one-time
   local fill write the color onto saved copies that have none, and per database?
2. **Lolev's color data.** The old Lolev data has both a `color` and an `srm`
   field on malts, and nobody recorded which unit `color` holds. Should the fill
   use it once the unit is confirmed, or does the owner type the colors? There are
   a few dozen malts.
3. **What does not count.** Fruit, and dark sugar or syrup added in the kettle,
   add no color. Is that acceptable for now?
4. **Swatch.** Is a small color swatch beside the figure wanted later? It is not
   in this plan.

## Figures the page can already derive

The owner approved four on 2026-11-10. Each malt's share of the grain bill (#1819)
and the cost per barrel (`docs/plans/material-price.md`) are built. These are not,
and need no new data:

- **Total grain per barrel.**
- **BU:GU:** bitterness against gravity, shown once IBU has a value.
- **IBU per hop addition:** each boil and whirlpool line's share of the total.
