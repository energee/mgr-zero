# Program 12 T4 — print labels, count correction, batch completion, loss review

Status: shipped. The owner accepted all three proposals on 2026-09-09: the completion and
removal-class model, the narrow Taproom print projection, and Admin correction of the
latest count only. Commands: `get_taproom_print_labels` (A, T4a), `correct_taproom_count`
(B, T4b), `complete_batch` (C, T4c) and `reattribute_loss` (D, T4d).

Rules for every part:

- Count, adjustment and correction rows are append-only. No role, including the service
  role, can write them directly.
- SQL derives the actor, brewery, role, tax, volume and source. The caller never supplies them.
- An exact replay returns before any stale or lifecycle refusal. The same request ID with
  different input is refused with `MG409`.
- Nothing parses notes, and no command here is a generic adjustment.

## A. Narrow Taproom print projection

- Taproom has no read access to `lots`. It sees lot codes through two queries only:
  `get_taproom_print_labels({ locationId, revision })` for the count sheet, and
  `get_taproom_count` for the lines of a saved count. All three count roles use both.
- The print query returns only current positive stock, for one exact count snapshot. A different
  revision is refused with `MG409`.
- Row numbers come from the full worksheet before empty rows are removed. A printed row
  number therefore matches the count screen.
- It leaves out run IDs, packaged and best-by dates, movement history and customers.
- Printing uses the browser. There is no PDF or label library.

## B. Latest-count Admin correction

### Model

- `taproom_counts.corrects_count_id` links a replacement to its root count. A root has at
  most one replacement, and a replacement cannot be corrected.
- `observed_at` is when the stock was observed. It bounds POS periods and orders counts.
  `created_at` is only the audit time. A replacement copies the root's `observed_at`, so a
  correction never moves a POS period.
- `correction_reason` is the durable explanation. Movement notes may repeat it.
- A replacement has one line for every root line, linked by `corrects_line_id`. Unchanged
  lines own no movement.
- A changed line posts the exact opposite of the original depletion (`compensates_id`),
  then a new depletion if any shortage remains (`correction_source_id`).
- The new depletion keeps the original bucket, channel and tax. Its BBL uses the original
  movement's frozen unit rate, never today's format.
- A line that matched stock at the count has no movement to copy. Its first depletion
  freezes the current format volume and Taproom channel.
- A positive `depletion` is legal only as the exact compensation of an earlier one: a
  count's, or since 2026-12-24 a hand-entered one.

### Rules

- Admin only. Only the latest count at the location, once, with a reason.
- Quantities can go up or down, from zero through `qty_before`, in whole units (owner
  ruling 2026-10-31). A quantity can go down only while that stock remains.
- A **Destroyed** line cannot be corrected.
- Rows are inserted in this order: replacement header, compensation and replacement
  movements, then lines. A trigger deferred to commit checks the whole set, so a partial
  correction cannot be saved.

### Reads

- Every reader uses one helper for the effective count. A corrected count shows once in
  history, not as a second weekly count.
- The next count uses the replacement as its prior count.
- An unchanged line counts the root's movement once. The original and its compensation
  never both enter variance.
- Correction entries fall in the period when the correction is made. A filed report is
  never changed.

## C. Batch completion and typed reconciliation

### Model

- `volume_adjustments.removal_class` is `loss`, `sample`, `taproom` or `destruction`.
  Signed `gain` and `measurement` rows have no class: they change the baseline.
- A `sample` needs a two-letter destination state. `taproom` freezes the Taproom channel's
  tax. `loss` and `destruction` have neither tax nor state.
- `volume_adjustments.bbl` is an unlimited `numeric` with at most eight fractional digits.
  A ninth digit is refused, never rounded.
- `affects_occupancy = false` marks a completion or reclassification row, or packages
  recovered from a completion loss (`private.recover_packaging_loss`). Packaging already
  took `bbl_drawn` out of the tank, while completion compares frozen packaged output. Such
  a row must not lower the tank volume a second time.
- `batches.completion_adjustment_id` points to the loss that completion posted. It is the
  only proof of origin.

### Calculation

The scope is every occupancy stored on the batch.

```text
baseline   = initial_bbl of each occupancy
           + transfers in from other batches - transfers out to other batches
           + signed gain and measurement adjustments
packaged   = frozen BBL of output movements from closed runs
attributed = -(signed BBL of every row with a removal_class)
residual   = baseline - packaged - attributed
threshold  = greatest(0.05 BBL, baseline * 0.005)
```

- Transfer losses are `volume_adjustments` rows, so they are already in `attributed`.
- A transfer into an occupied tank belongs to the receiving batch. A transfer within the
  batch changes nothing.
- Frozen output owns packaged BBL. The current format, the plan and `bbl_drawn` do not.
- Baseline, packaged and attributed volumes stay exact. A negative residual down to
  -0.0001 BBL is format rounding and becomes zero, without a gain or loss. Positive
  residuals and larger shortfalls keep full precision.

### Completion

- Admin and Brewer. The preview and the command use one SQL helper. The command accepts no
  loss amount or cause from the caller.
- It is refused when the batch is unbrewed or already complete, has no occupancy, has an
  open packaging run, has a tank still waiting for its packaging counts, has a negative
  baseline, or leaves a shortfall larger than 0.0001 BBL. A shortfall up to 0.0001 BBL
  is format rounding and counts as zero residual. A larger negative residual is a data
  conflict and never becomes a gain, a loss or zero.
- At or above the threshold it posts one loss. Below it, nothing posts and the pointer
  stays empty.
- The loss is attached to the latest occupancy, preferring an open one. That is only an
  anchor and does not change the batch figures.
- Completion closes the batch and all its open occupancies at the same time.
- Completion can be dated to an earlier day. It is refused when a filed report ends on or
  after that day, or when the batch has later entries.
- Beer still in a tank needs a separate acknowledgement. See **Batch completion in-tank
  acknowledgement** in `brewing-domain.md`.

### Locks

- `private.lock_cellar_workflow(brewery)` lets one cellar writer run at a time per
  brewery. Take it after the request replay and before any row lock, source check or write.
- Every new command that writes cellar volume, occupancies or packaging runs must take it,
  itself or through its helper. `private.lock_unrecorded_packaging_run`,
  `private.lock_unstarted_batch` and `private.recover_packaging_loss` take it for their
  callers, so keep the lock when you redefine one.
- `complete_batch` then takes the brewery's inventory ledger lock, then its batch and
  occupancy rows. Commands that only touch inventory do not take the cellar lock.

## D. Completion-loss review, reclassification, and compliance projection

### Reclassification

- `reattribute_loss` (Admin, Sales) moves part or all of a generic loss to `sample`,
  `taproom` or `destruction`. Moving it to `loss` is refused.
- The source is any generic loss: from completion, a transfer or a tank's remaining beer.
- Each allocation is one `volume_adjustment_reclassifications` row plus two adjustments:
  a positive `loss` that reverses, and an equal negative in the new class. A trigger
  deferred to commit checks the pair. The original loss is unchanged.
- One loss can be split across several allocations. Together they cannot exceed it.
- Packages found after a loss reduce it another way. See `docs/plans/late-packaging.md`.

### Compliance projection

- `figures.removals` is the additive filing total. `figures.cellarRemovals` explains the
  cellar part by class. Never add the two.
- Signed reclassification legs net the old class down and the new class up on the root loss's day. Once a report is filed for a period ending on or after that day, they count when the correction is posted. Total removals across all time are unchanged.
- Filed `report_filings.figures` never change.
- Direct cellar Taproom volume files as a removal under its frozen Taproom tax treatment
  (2026-10-13, #816). The earlier `externalMappingRequired` filing block is gone.

### Precision contract

First reds must prove a completion with baseline `1.00000000`, packaged `0.94258065`, and residual `0.05741935` returns and stores exactly `0.05741935` in the receipt, root, review, and report. Allocate `0.02000000` and `0.03741935`; remaining must be exactly zero, each reverse/replacement pair must net exactly zero, and the full signed reclassification must leave the all-class total unchanged. Also prove a negative residual beyond the 0.0001 BBL format-rounding allowance refuses at full precision, and caller `NaN`, infinities, and a ninth fractional digit refuse rather than round. Retain reds for target-specific frozen tax/state, editable Taproom channel name using `system_code`, missing system channel, excess/concurrent allocation, wrong source/tenant/role, invalid nonphysical-row structure, exact replay/conflict, direct DML denial, no occupancy-volume effect, no double addition between `removals` and `cellarRemovals`, signed corrections landing on the root loss's day, or in the actual correction period once a report is filed for a period ending on or after that day, immutable prior filing snapshots, and refusal to file a period with unresolved cellar-Taproom mapping.

The last item in that paragraph, refusing to file, was retired by #816.

## Explicit exclusions

No correction of older counts or of a correction. No generic correction framework. No extra
loss-cause list. No raw lot access for Taproom.
