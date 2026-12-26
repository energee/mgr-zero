# Cellar: split in one step, backdated transfers and backdated completion

Status: built. Split and backdated transfers are #1999 (for #1970). Backdated
completion is #2027.

This replaces two decisions in `docs/plans/batch-split.md`: "No batch created inside
the transfer" and "No backdating". The rest of that plan stands. The reason was a
real split of Dec 2 that was entered on Dec 11. It took two steps, the first step's
approval card read as a brew day, and the cellar history showed Dec 11.

## Decisions

- **`split_batch`** creates the new batch and transfers beer into it in one step.
  A refused transfer leaves no batch behind.
- **`transferredOn`** dates the transfer, the tank it opens and the batch it
  starts. It works on `split_batch` and `record_cellar_transfer`. Both call
  `private.cellar_transfer`.
- **An earlier day means the last instant of that day**, so anything recorded
  during the day comes before it.

## Rules for a transfer on an earlier day

| Case | Result |
| --- | --- |
| Day in the future | Refused |
| Day before the source tank (or a blend's destination) held its beer | Refused |
| Empty destination held other beer at the end of that day | Refused as occupied |
| A filed report's period ends on or after the day | Refused |
| The transfer carries a loss | Refused: a transfer does not write `volume_adjustments.occurred_on`, so its loss would be reported on the day it was recorded. Record the loss on its own |
| Beer or ingredients added to the source after that day | Refused: volume and lot trace would be wrong. A brew ingredient counts on its turn's brew day, not the day it was entered |
| A blend into a tank packaged after that day | Refused: the blend would join a lot already packaged |
| The transfer empties the source | The source ends on that day. Refused if the source has readings, transfers or adjustments after it, or a lot packaged after it. Reattributing an older loss does not count as an adjustment |

Volume and the destination's capacity are checked against what the tanks hold now.
The rows above keep that true of the day.

## Completing on an earlier day

A cellar entered a month late needs the old beer out of each tank on its real day
before the next brew can be dated. `complete_batch` takes `completedOn`, and the
sheet calls it **Emptied on**.

| Case | Result |
| --- | --- |
| An earlier day | The batch and its open tanks end at the last instant of that day |
| Day in the future, or before an open tank held the beer | Refused |
| A filed report's period ends on or after the day | Refused |
| A reading, transfer, adjustment, cellar addition or brew turn after the day | Refused. A brew ingredient counts on its turn's brew day, not the day it was entered |
| A lot packaged after the day | Refused, by the lot's packaged-on day |
| The write-off | Dated and reported on that day, through `volume_adjustments.occurred_on` |

- `occurred_on` is the column #821 D1 deferred until a command took a day.
  `private.report_cellar_removals` reads it and falls back to the day the row was
  recorded. `record_cellar_loss` (#2331) and late packaging also write it.
- **Compare packaging by the lot's packaged-on day, not the run's closing time.**
  A run closed late has a closing time after the day being entered. This holds for
  a completion and for a transfer that empties its source.
- **The one exception is a blend into a packaged tank.** It compares the run's
  closing time, because lot trace is keyed on it.
