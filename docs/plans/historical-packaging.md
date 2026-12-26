# Historical packaging runs: lots without stock

Status: built (#875, `20261014100400_historical_packaging.sql`).

Historical batches (`docs/plans/readings-on-batch.md`) need packaging records without
invented stock or tank stays. `close_packaging_run` cannot write them: it needs a
tank and puts the packages on hand.

## Decisions

- **A run may name its batch directly** through `packaging_runs.batch_id`. Only
  `record_historical_packaging_run` sets it. A live run reaches its batch through
  its tank.
- **History writes no stock movement.** The command writes a closed run, its
  outputs with actual quantities, and one lot. Writing stock and then depleting it
  was rejected. v1 counted kegs at packaging, never uncounted them, and
  over-reported stock.
- **`bbl_drawn` stays null.** Any value would make `packaging_run_yields` read the
  whole draw as loss.
- **Lot trace uses `batch_id` only when the run has no tank** (`trace_lot_sources`,
  `trace_batch_lots`, `private.lot_ingredients`, `trace_lot`).

## Rules

- Admin only. The batch must be historical: closed, with no tank stay.
- The packaging date is on or after the brew date and before `books_opened_on`,
  and no filed report covers it.
- Every output is a SKU of the batch's own brand, with a quantity above zero.
  Fractional quantities are kept.
- The lot code is unique in the brewery.
- Historical packaging cannot be corrected. `correct_packaging_run_outputs`
  refuses it, because there is no stock to correct.

## Import rules (local code, git-ignored)

- One run per batch and production date, with outputs summed per SKU.
- The lot code is always `L-<batch_no>-<yyyymmdd>`. Source lot numbers repeat or
  are missing. The command takes no note, so a source lot number is not kept.
- Use a separate SKU per keg owner, because the pool lives on the SKU. Later live
  packaging may reuse that SKU.
- A batch with no brand falls back to its recipe's brand before it is skipped.
- Skip and report finished goods with no batch, on a deleted batch, on a batch
  with no brand, or on an active batch. An active batch's packaging is live work.
- Source counts, lessor assignments and tenant mappings stay private.
