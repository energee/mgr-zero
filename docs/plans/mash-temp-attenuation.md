# Mash temperature moves attenuation

Status: approved 2026-11-30, built in #1946 (merged 2026-12-12). It changes
`docs/plans/derived-assumptions.md`.

## Decision

A warmer mash leaves more unfermentable sugar, so the beer finishes higher and
weaker. One rule says how much: attenuation falls 1 point for each °F the
saccharification rest is warmer (`ATTENUATION_POINTS_PER_F` in
`lib/mgr/recipe-assumptions.ts`). It is a brewing rule of thumb for 148 to 158 °F,
not measured from the brewery.

It is used in two places:

- **Suggestion.** Each past batch is shifted to the sheet's mash rest before the
  median is taken. A batch mashed at 152 °F that finished at 73% counts as 71% for
  a 154 °F recipe. This replaced comparing only batches mashed within 2 °F.
- **Editor.** A mash schedule change that moves the rest moves the typed
  attenuation the same way (`attenuationAfterMashChange`), in the same unsaved
  change. The brewer can type over it. A number the save refuses is left as typed.

The owner chose this over a stored automatic attenuation. A recipe still saves a
plain number, and nothing changes a saved recipe. `recipeGravity` does not read the
mash rest: the rest acts through the attenuation the recipe saves.

## Known limits

- The 1 point per °F is one constant for every yeast. Fit it per yeast once
  batches record varied mash rests.
- The shift trusts each batch's recorded mash rest. Imported recipes default to
  152 °F, so a batch really mashed warmer reads too low when shifted. Correct the
  recipe's mash rest first.
- A batch with no mash rest on record is counted unshifted, under a sentence that
  says "adjusted".
- A shift from a much warmer mash can put the median over 100. It is then not
  offered, like any number over 100.
- The editor shifts from the rest before a change to the rest after it. Deleting
  the rest step and adding another passes through no rest, so nothing moves. A
  number stopped at 100, or rounded to a tenth, does not come back when the rest
  does. Closing both means keeping the last real rest in the draft; not built.
- A new recipe is not filled in from the suggestion. **Use** fills it.
