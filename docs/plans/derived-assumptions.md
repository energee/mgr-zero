# Derived efficiency and attenuation

Status: approved 2026-11-28 and built (#1935). `mash-temp-attenuation.md` (2026-11-30)
changed how mash temperature counts; the rules below include that change.

## Decision

Every imported recipe carries 75% brewhouse efficiency and 75% yeast attenuation. The
brewery's own batches say otherwise: Reptile finishes near 80% attenuation, and the
median efficiency is 73.8%. So the **Recipe numbers** sheet suggests each assumption
from the brewery's finished batches, and the brewer accepts it with **Use**.

Nothing changes a saved recipe. One thing moves an assumption without **Use**: a mash
rest change moves the typed attenuation on the unsaved sheet (`mash-temp-attenuation.md`).

## Which batches count (task 1)

`list_batch_measurements` returns a batch when all of these hold:

- It is brewed and closed.
- It was not started from a transfer (a split has no brew of its own).
- Every mash line of its copy has an extract potential, and every mash line and kettle
  sugar is stocked by weight. Otherwise its efficiency cannot be measured.

Its efficiency counts when it has a first gravity reading and a knockout volume.

Its attenuation counts when its last gravity reading is at least 7 days after brew day,
on the brewery's calendar, and below its first. A reading taken three days in is not a
final gravity.

## How a suggestion is chosen

Each assumption takes the first rule below that has at least two batches, so one odd
batch never sets a recipe's number. The value is the median, shown as a whole percent.
For attenuation, each batch is first shifted to the recipe's mash rest: its
saccharification rest, the one that sets fermentability.

| Assumption | Rule | Batches compared |
| --- | --- | --- |
| Efficiency | 1 | Same grain bill (`gristKey`, the mash lines alone) |
| Efficiency | 2 | Every counted batch in the brewery |
| Attenuation | 1 | Same grain bill, same yeast |
| Attenuation | 2 | Same yeast |
| Attenuation | 3 | Every counted batch in the brewery |

"Same yeast" means the copies share a yeast material, on a line at any stage.

A suggestion is shown only when it differs from the number in the field. So an imported
recipe at 75% gets one without 75 being treated as special. A number outside 1 to 100 is
not offered, because the save refuses it.

## What the screen says

Under each of the two fields:

- *3 batches on this grain bill and yeast, adjusted to 152 °F, finished at 80%.* **Use 80%**
- *197 batches across the brewery measured 74%.* **Use 74%**

**Use** fills the field as an unsaved change. The suggestion follows the sheet as typed:
change the yeast or the grain bill and it is worked out again.

## Limits

- A new recipe is not pre-filled. It shows the suggestion like any other sheet.
- A batch split across tanks is read as one batch: its last reading in any tank. Batch
  actuals reads each tank.
- Knockout volume on imported batches equals the planned volume on 188 of 197 batches,
  which looks like an import default. Efficiency measured from them may read a little
  high. Batches brewed in MGR record a real knockout.
- Every counted batch is read on each recipe page load. That is small at a few hundred
  batches. If it measures slow, store the keys on `recipe_versions` at save.
