# Brew day: Prep pull list, process timeline, pack quantities

Status: approved 2026-10-22 and built in #1103, changed 2026-10-28 by #1508. Prep and
timeline logic is in `lib/mgr/brew-prep-view.ts`; pack math is in
`lib/mgr/pack-qty.ts`. The staff guide (Prep, Brew day) describes the screens.
Clickable prototype: https://claude.ai/artifact/Mnw4PUb8xVkFeRhW4SKs2o (private;
shared by the owner).

## Why it changed

The old page asked for the vessel, barrels and date first, though knockout is the last
fact a brewer has. Every actual row had a Stage picker, though the recipe owns the
stage. Picking lots, a warehouse task done ahead, shared one form with logging the
brew live on the deck.

## Owner decisions

| Decision | What it means |
| --- | --- |
| Two tabs, **Prep** and **Brew day** (2026-10-22) | Brew day is a timeline by stage with one-tap confirm. On a phone one stage is open at a time. No step-by-step wizard. |
| Prep follows the order pick format (2026-10-22) | Lines start at plan and the brewer touches only exceptions. Amber when short. |
| Prep is saved (2026-10-22) | Lots and pulled amounts persist on the batch (`brew_pulls`), so the pull can be done the day before. |
| Pack size is the material's one purchase pack (2026-10-22) | `purchase_uom_factor` holds it. No second pack size. |
| Decimals and loose pounds (2026-10-22) | A pull is packs, decimals allowed (4.4), plus optional loose pounds. |
| No open-bag tracking (2026-10-22) | Inventory stays in base units. A partly used bag is just pounds. |
| Recipes share the pack math (2026-10-22) | The recipe page reads batch amounts in packs and offers rounding to whole packs. |
| Prep pulls start confirmed (2026-10-28, #1508) | Record still needs every line confirmed, so only lines Prep left off ask again. |
| Water additions are Brew day rows (2026-10-28, #1508) | Each planned addition is a confirmable row in its material's stock unit, recorded by `record_brew_day` as an actual with no recipe line. One whose unit cannot convert stays a reminder for Correct turn. |

Two later owner decisions of 2026-11-10 changed the first design: a material may have a
pack word ("bag"), and the recipe saves its batch size in place of an unsaved **Show
totals at** field (`docs/plans/recipe-run-sheet.md`).

## Rules

- Prep is a draft. `save_batch_pulls` (task 4) replaces the whole list, moves no stock
  and reserves nothing. Only `record_brew_day` consumes material.
- `save_batch_pulls` refuses a brewed or cancelled batch, a retired vessel, and a
  recipe line pulled twice from the same lot and bin. A line may be pulled from
  several lots or bins; short is then judged over all its rows (#2731).
- Once Prep is saved, a line it left off starts Brew day at zero.
- Short is derived (pulled less than plan), not stored.
- The timeline checks stock per lot and bin, summed over the lines that draw from it.
- Fermentation, dry-hop and packaging additions stay in the cellar. Both tabs only
  list them, under **Later, in cellar**.
- A recorded batch keeps the older one-page form for Correct turn and Add brew turn.
