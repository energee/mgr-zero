# Recipes: a final beer that starts from a base beer

Status: built in #2013 (merged 2026-12-15). The owner chose this model on
2026-12-12, over two unlinked recipes and over finishes on the base recipe.

## Why

Lolev brewed one sour base (batch 203, FV7) and split it on Dec 2 into three beers:
Australian Spotted Jellyfish (FV10), Compass Jellyfish (FV11) and Barrel Jellyfish
(the rest, FV7). Each final beer is the base plus fruit added in the cellar. MGR
could record the split and the fruit, but had no recipe for the final beer.

## The model

A recipe may say it **starts from** another recipe (`recipes.base_recipe_id`). It is
then a *final* recipe: it has no brew day, only what goes in after the split. Any
recipe can be a base. "Is a base" is read from being pointed at, not stored.

| Case | Result |
| --- | --- |
| Base is the recipe itself, or is in another brewery | Refused |
| Base itself starts from a base, or other recipes already start from this one | Refused: one level only |
| Setting or clearing the base on a recipe that has a version | Refused: its versions were written for the other shape |
| Final recipe version with a mash step, boil length, water, efficiency, attenuation or a brew-day stage ingredient | Refused |
| `schedule_batch` with a final recipe's version | Refused: a final beer is not brewed, it is split |
| `split_batch` with no recipe version | Uses the latest version of the one recipe that brews the new batch's brand. With no such recipe, or several, the batch gets none |
| `split_batch` into a brand whose recipe is not a final recipe | Allowed |
| `set_batch_recipe` on a planned batch | Allowed, except for a recipe that starts from a base. The batch gets the recipe's latest version, even when an older one is named; a changed recipe drops the batch's saved Prep pulls (#2729) |
| `set_batch_recipe` on a brewed batch, or one with a brew record | Refused: its frozen plan is the record |
| `set_batch_recipe` on a completed or cancelled batch | Refused |

## Decisions (settled 2026-12-12)

1. **The link lives on the recipe, not on each version.** The batch's actual base is
   already known from the split (`startedFrom`), so a pinned base version would store
   what lineage already says.
2. **No combined figures on the final recipe's page** (base OG, ABV and cost plus the
   fruit). Cost is the easy follow-up: `recipeCostTable` for the base plus the
   additions. The brand page does include the base, because its cost suggests a
   price group (#2772). ABV is not: fruit adds fermentable sugar and MGR has no figure for it.
3. **An addition can be dated on an earlier day** (`addedOn`, #2010). It is refused in
   a filed period, before the tank held the beer, and on or before the day beer last
   left the tank. A backdated split
   is refused once ingredients other than a brew's own were added to the source after
   that day, so record the split first.
4. **No Record button on a cellar plan row.** It is a follow-up that would open
   Addition with the material and the planned quantity filled in;
   `batch_additions.recipe_ingredient_id` already links the two.

## Not built

- A final beer blended from two bases, or a base that is itself made from a base.
- Predicted ABV for fruit.
- Moving a brewed batch to a different recipe.

## Still to do for Lolev

No record here says this was done. Create a final recipe for each Jellyfish brand
that starts from Lolev Sour Base, then set it on batches 262 and 263 with
`set_batch_recipe`. Batch 203 (Barrel Jellyfish) was brewed, so it keeps the Sour
Base recipe; its fruit is recorded as additions.
