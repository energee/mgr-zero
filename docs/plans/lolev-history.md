# Historical brewing records: the books-opened date

Status: built (#868). Related plans: `docs/plans/readings-on-batch.md` (tankless
batches, brew records and readings), `docs/plans/historical-packaging.md` and
`docs/plans/lolev-orders.md`.

Finished batches from the legacy system come into MGR as real records. They must
not change on-hand stock, beer in process or any TTB period the brewery files.

## Decisions

- **Tasks 1–2, a books-opened date.** `breweries.books_opened_on` is the day
  compliance reports start counting. Rows dated before it stay in the ledger, lot
  trace and batch screens. Null means every row counts. Admin sets it with
  `set_books_opened_on`.
- **Why not opening balances.** `opening_balance` movements seed stock on hand at
  go-live and cannot carry history. An opening balance would also have to be
  computed by hand to cancel the history out.
- **Task 3, reports honor it.** `private.report_movements` looks back to the
  beginning of time for the opening balance, so it carries the date bound. A
  period that starts before the date is refused, so the reads that stay inside a
  period (cellar removals, invoice facts) need no bound of their own.
- **Task 4, the field** is **Books opened on** in Settings, Brewery details.
- **After the first filing** the date is locked. An admin correction is the only
  way to change it (`.agents/superpowers/specs/brewing-domain.md`, "TTB & compliance").
- **No tank history.** The source has no reliable tank records, so none are made
  up. A single "Historical" vessel with one made-up stay per batch was rejected.
  So was selling each lot through with a depletion on its packaging day.

## Import rules (local code, git-ignored, never committed)

- Historical means finished batches. Active batches come in through the normal
  commands into real tanks.
- One bad row never aborts the run. Each batch imports on its own, and a failure
  is listed as skipped.
- Reject a reading with no batch rather than invent one. Keep each source
  reading's own time.
- Derive each request id from the source record's id, so a rerun replays instead of
  duplicating.
- A batch with no recorded volume takes its planned volume as knockout. With
  neither, it is skipped and reported.
- An unmatched packaging format needs an owner decision, not an invented mapping.
- Dump dates, row counts, operational values and tenant mappings stay private.
- Hosted runs are ask-first.
