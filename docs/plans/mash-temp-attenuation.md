# Mash temperature moves attenuation

Status: approved 2026-11-30; built in the same PR. Changes `derived-assumptions.md`.

## Problem

A warmer mash leaves more unfermentable sugar, so the beer finishes higher and
weaker. The predicted ABV did not move with the mash rest. The suggestion only
compared batches mashed within 2 °F, and ignored the rest.

## Decision

One rule: attenuation falls 1 point for each °F the saccharification rest is
warmer (`ATTENUATION_POINTS_PER_F` in `lib/mgr/recipe-assumptions.ts`). It is a
brewing rule of thumb for 148 to 158 °F, not measured from the brewery.

The rule is used in two places.

- **Suggestion.** Each past batch is shifted to the sheet's mash rest before the
  median is taken. A batch mashed at 152 °F that finished at 73% counts as 71%
  for a 154 °F recipe. The rules are now: same grain bill and yeast, then same
  yeast, then every batch. The sentence reads *6 batches on this yeast, adjusted
  to 154 °F, finished at 71%.*
- **Editor.** A change to the mash schedule that moves the mash rest (a step
  saved, deleted or moved) moves the typed attenuation the same way
  (`attenuationAfterMashChange`), as part of the same unsaved change. The brewer
  can type over it. A number the save refuses is left as typed.

A recipe still saves a plain number. Nothing changes a saved recipe.

## Not done

- No database change, and `recipeGravity` is untouched: the mash rest acts through the attenuation the recipe saves.
- A new recipe is not pre-filled from the suggestion. **Use** fills it.
- The shift trusts each batch's recorded mash rest. Imported recipes default to 152 °F,
  so a batch really mashed warmer reads too low when shifted. Correct the recipe's mash rest first.
- The 1 point per °F is one constant for every yeast. Fit it per yeast once batches record varied mash rests.

- The editor shifts from the rest before a change to the rest after it. Deleting the rest step and adding
  another passes through no rest, so nothing moves. A number stopped at 100, or rounded to a tenth, does not
  come back when the rest does. Closing both means keeping the last real rest in the draft; not built.
- A batch with no mash rest on record is counted unshifted, under a sentence that says "adjusted".
- A shift from a much warmer mash can put the median over 100. It is then not offered, like any number over 100.

## Tests

`tests/recipe-assumptions.test.ts`: the shift, the three rules, and `attenuationAfterMashChange`.
