# Recipes: a final beer that starts from a base beer

Status: built on branch `feat/recipe-base`. The owner chose this model over two unlinked recipes and over finishes on the base recipe (2026-12-12), and settled the four decisions below as recommended.

## Why

Lolev brewed one sour base (batch 203, FV7) and split it on Dec 2 into three beers:
Australian Spotted Jellyfish (FV10), Compass Jellyfish (FV11) and Barrel Jellyfish (the rest,
FV7). Each final beer is the base plus fruit added in the cellar.

MGR can record the split (`split_batch`, #1999) and the fruit (`record_batch_addition`).
It cannot describe the final beer:

- A recipe version needs a mash schedule, efficiency and attenuation
  (`mashSchedule: z.array(mashStep).min(1)` and the RPC's "a recipe version needs a mash
  schedule"). A recipe that is only "fruit on top of the base" is refused.
- Nothing links one recipe to another, so a fruit recipe would not say what it sits on.
- The transfer sheet does not ask for a recipe, and no command changes the recipe of a batch
  that has started. Batches 262 and 263 carry the Sour Base recipe and cannot be moved off it.
- A batch started by a transfer has no brew record, and **Later, in cellar** is drawn only
  under a brew record's plan sheet. So a split batch's page shows no cellar plan at all.

## The idea

A recipe may say it **starts from** another recipe. Such a recipe is a *final* recipe: it has
no brew day of its own, only what goes in after the split. Any recipe can be a base; "is a
base" is read from being pointed at, not stored.

## The change

- **`recipes.base_recipe_id`** (new nullable column, same brewery). Rules in the table below.
- **`create_recipe`** takes an optional `baseRecipeId`. **`set_recipe_base`** (new command)
  sets or clears it on a recipe with no versions yet.
- **`create_recipe_version`** on a final recipe: `mashSchedule` may be empty and efficiency
  and attenuation may be left out; ingredients must be at a stage after knockout
  (`fermentation`, `dry_hop`, `packaging`, `other`, i.e. not `isBrewDayStage`). A recipe
  without a base keeps today's rules.
- **`split_batch`** with no `recipeVersionId` uses the latest version of the one recipe that
  brews the new batch's brand. With no such recipe, or more than one, the batch gets none,
  as today. The transfer sheet shows the recipe it will use under **New batch's brand**.
- **`set_batch_recipe`** (new command): sets the recipe version of a batch that started from
  a transfer, has no brew record and is not completed or cancelled. This is how 262 and 263
  get their own recipes.
- **Batch page** for a batch started from a transfer: a **Cellar plan** section listing the
  recipe's fermentation stages and additions, totalled for the barrels transferred in. It
  reuses `cellarPlanRows` and `CellarPlan`.
- **Recipe page** for a final recipe: a **Starts from** line linking to the base, and no
  mash, boil, water or brew-day sections. A base recipe's page lists **Beers made from this**.

## Rules

| Case | Result |
| --- | --- |
| Base is the recipe itself, or is in another brewery | Refused |
| Base itself starts from a base | Refused: one level only |
| Setting or clearing the base on a recipe that has a version | Refused: its versions were written for the other shape |
| Final recipe version with a mash step, boil length, water or a brew-day stage ingredient | Refused |
| `schedule_batch` with a final recipe's version | Refused: a final beer is not brewed, it is split |
| `split_batch` into a brand whose recipe is not a final recipe | Allowed, as today |
| `set_batch_recipe` on a brewed batch, or one with a brew record | Refused: its frozen plan is the record |

## Decisions (settled 2026-12-12, each as recommended)

1. **Where the link lives.** Recommended: on the recipe, not on each version. The batch's
   actual base is already known from the split (`startedFrom`), so a pinned base version
   would store what lineage already says.
2. **Combined figures on the final recipe's page** (base OG, ABV and cost plus the fruit).
   Recommended: not in this slice. Slice 1 shows the link and the additions. Cost is the easy
   follow-up (`recipeCostTable` for the base plus the additions). ABV is not: fruit adds
   fermentable sugar and MGR has no figure for it.
3. **Dating an addition on an earlier day.** `record_batch_addition` has no date, and the
   Jellyfish fruit went in before today. Built as its own PR, #2010 (`addedOn`, with the
   filed-period and tank-held-beer checks of `transferredOn`, and a refusal on or before the
   day beer last left the tank). Note that a backdated
   split is refused once ingredients were added to the source after that day.
4. **A Record button on each cellar plan row** that opens Addition pre-filled with the
   material and the planned quantity. Recommended: follow-up; `batch_additions` already has
   `recipe_ingredient_id` to link the two.

## Not in this plan

- A base that is itself made from a base, and a final beer blended from two bases.
- Predicted ABV for fruit.
- Moving a brewed batch to a different recipe.

## Build order

Each step starts with its failing test. Steps 3, 4 and 5 can run in parallel after 2.

1. Migration (timestamp later than main's newest at build time): `recipes.base_recipe_id`
   with its checks; `create_recipe`, `set_recipe_base`, `create_recipe_version`,
   `schedule_batch`, `split_batch` and `set_batch_recipe` RPCs. Then
   `bun run migrations:lock`. Test: `tests/recipe-base.test.ts` (database), one case per
   row of the rules table, plus `tests/batch-split.test.ts` for the recipe a split picks.
2. Commands in `lib/commands/production.ts` and field meanings in
   `lib/mgr/field-vocabulary.ts`. Tests: `tests/rpc-allowlist.test.ts`,
   `tests/api-docs.test.ts`; `bun run docs:api`.
3. Recipe page: `lib/mgr/recipe-view.ts`, `lib/mgr/recipe-draft.ts` and the recipe views
   drop the brew-day sections for a final recipe and add **Starts from** and **Beers made
   from this**. Tests: `tests/recipe-view.test.ts`, `tests/recipe-draft.test.ts`,
   `tests/new-recipe.test.ts`.
4. Batch page: `app/(app)/batches/[id]/page.tsx` and `components/mgr/views/brew-day.tsx`
   draw **Cellar plan** for a transfer-started batch, with the recipe pick that runs
   `set_batch_recipe`. Test: `tests/brew-prep-view.test.ts`.
5. Transfer sheet: `lib/mgr/cellar-transfer-view.ts` and
   `components/mgr/views/cellar-transfer.tsx` name the recipe the split will use.
   Test: `tests/cellar-transfer-view.test.ts`.
6. Docs: `content/docs/staff-guide.mdx`, `content/docs/api/`. (The screen inventory,
   `components/mgr/screens.tsx`, was retired on main by #2012, so this feature has no inventory
   entries.) Proof: the screen list in `AGENTS.md`, then a look at the recipe page, a split
   batch's page and the transfer sheet.

## After it ships, for Lolev

Create a final recipe for each Jellyfish brand that starts from Lolev Sour Base, then set it
on batches 262 and 263 with `set_batch_recipe`. Batch 203 (Barrel Jellyfish) was brewed, so
it keeps the Sour Base recipe; its fruit is recorded as additions.
