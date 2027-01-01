# Recipe page: one editable run sheet

Status: built in #1819 (merged 2026-11-11), with two follow-ups in #1826
(merged 2026-11-13). The approved look is `docs/plans/recipe-run-sheet-mock.html`;
its data is made up. What each part of the page shows is in the staff guide
(Recipes) and in the header of `components/mgr/views/recipe.tsx`.

## Owner decisions (2026-11-10)

| Decision | Why |
|---|---|
| One page that is always the editor. Nothing is written until **Save changes**. | A read-out and a separate form were two pages for one recipe. |
| The page never says "version". Each save still writes a frozen `recipe_versions` copy, so a batch keeps exactly what it was brewed from. | The word needed explaining. Command names and the HTTP API keep "version", because it is the integrator's word. |
| History is told by batches. **As brewed** lists each earlier copy that a brewed batch used. A copy nobody brewed is not listed. | A brewer knows batches, not copy numbers. |
| Layout option B, "the day at a glance", as in the mock. | The page should read as a brew sheet, in brew-day order. |
| The batch size is saved on the recipe. | The brewery writes recipes in whole bags for a batch, such as 23 bags of 55 lb at 22 bbl. |
| Pack size is tracked on every ingredient. | Anything sold by the piece then reads in pieces: a hop extract is one bottle, not `0.0455 lb / bbl`. |
| Batch actuals pools mash figures across recipes with the same grain bill, and a split batch gets a row per tank. | The import has 169 recipes on 99 grain bills, and 21 grain bills are shared, so a mash has far more history than one recipe shows. |
| A save moves the recipe's scheduled, unbrewed batches to the new copy (#1817). | With versions hidden, a batch that still brewed the earlier copy would surprise. |
| A recipe's name and note can be edited after creation (#1818). | |

An unsaved change is kept in the browser tab for that person, brewery and recipe, so
leaving the page does not lose it (decision 6, #906; `lib/mgr/recipe-draft.ts`).

Built on the agent's call; the plan never recorded the owner's answer:

- A brewer can also type packs when entering an ingredient.
- The page shows batch amounts only and says "when" once per moment. The current
  recipe names no rest or stage and shows only the target water profile. The two
  assumptions sit under the figures. Batch actuals is folded.
- The boil draws at a fixed height with no temperature, because the boiling
  point depends on altitude.

## Rules from PR 1: batch size and packs

- A pack count or total keeps its base amount and original batch size. The sheet,
  Planning and brew day scale from that pair and round each line to four places.
  A rate entered directly scales from `per_bbl_qty` instead.
- The batch size is optional. Without one, the page shows per-barrel amounts.
- New recipe offers the same optional batch size beside Name and in Recipe
  numbers. New batch follows the selected recipe's saved batch size until the
  brewer types planned barrels; a recipe without a size leaves them blank.
- Whole packs read as a count, "23 bags". Any other amount reads in its unit. One
  pack or more offers a Round choice down and up; under one pack offers none, because
  a hop using part of a box is not meant to be a whole box.
- The pack word comes from a fixed list: bag, sack, box, bottle, pitch, pail,
  drum, tote (`PACK_NAMES`). With no word the pack reads as its size, "× 55 lb".

## Rules for Batch actuals

- Two copies have the same grain bill when their mash materials and per-barrel
  amounts are equal. The match is exact, with no tolerance.
- Each batch is matched on the copy it was brewed from.
- A batch brewed as another recipe shows OG and efficiency only. Its FG, ABV and
  attenuation follow that recipe's yeast.
- A batch gets a row per tank only when two tanks held its beer at the same time.
  A whole-batch transfer stays one row. Efficiency is always the batch's.

## Known limit

Two people who edit one recipe at once both save. The later save is the current
recipe. The earlier one is kept, but is listed only if a batch brewed it.

## Not built

- Near-match grain bills.
- A compare view between two copies.
- Grain-bar tints from malt color. They need `docs/plans/recipe-srm.md`.

One brew split into differently named beers was left out here and built later:
`docs/plans/batch-split.md` and `docs/plans/recipe-base.md`.

## Open questions for the owner

1. **Batch size on existing recipes.** 130 of 175 imported batches are 22 bbl.
   Should a one-time fill set each imported recipe's batch size from its most
   common batch, and on which databases?
2. **Pack sizes.** None of the 41 malts had one on 2026-11-10. Does the owner
   type them, or should a fill propose them?
3. **Pack words.** Is the list above right?
4. **Prep pulls on a moved batch.** When a save moves a scheduled batch, a pull
   follows its line: the nth line of the same material in the same stage. A pull
   whose line is gone is deleted. Amounts stay as typed. #1826 asked the owner
   to review this.
