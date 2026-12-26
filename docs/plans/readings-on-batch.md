# History without tanks: readings and brew records belong to the batch

Status: built (#873, `20261014100300_history_without_tanks.sql`).

Imported batches have no reliable tank history (`docs/plans/lolev-history.md`).
The live path would have needed a placeholder vessel, and `complete_batch` would
have marked every past batch as dumped.

## Decisions

- **The batch is required and the tank is optional** on `fermentation_readings`
  and `brew_records` (chosen 2026-10-13). When both are set, a composite foreign key proves that the
  tank stay holds that batch. So a stay's `batch_id` cannot change once a reading
  or brew record names it.
- **Only one foreign key may point at `vessel_occupancies`.** A second one makes
  the PostgREST embeds ambiguous.
- **Live brewing still goes through tanks.** "Reading due" is per open tank.

### Readings

- With a tank, the tank must be open and the batch is derived. A different batch
  is refused.
- With only a batch, the batch must be brewed and not cancelled. It must also be
  open, or historical: closed, with no tank stay. That exception lets an import
  record readings after `record_historical_batch`, which sets the brew and close
  dates together. Before that call the batch is unbrewed, so a reading is refused.
  A live closed batch refuses.
- The 25 °F floor in `READING_BOUNDS` applies on both paths. v1's 32 °F floor
  rejected cold-crash readings.
- Sort by `at`, never by insert order, because imported readings sit beside live
  ones.

### `record_historical_batch`

- Admin only, because it rewrites the record of a past period.
- It writes a brew record with no tank and closes the batch on a past date. It
  writes no loss row and leaves `completion_adjustment_id` null.
- `books_opened_on` must be set and later than the close. No filed report may
  cover any day from brew to close.
- It sets `closed_at` explicitly. v1 left it unset, so history fell into the
  import month's TTB period.
- It locks the batch row before it checks that the batch is unbrewed. v1 read the
  status first and overwrote a live change (v1 #855).
- A knockout with no packaging after it is never a reported loss.
- Record an imported original gravity as a reading dated the brew day, not as a
  process field.

## Known gap

`correct_brew_record` can fix a historical batch's process, but not its knockout:
the batch is closed. Importing again does not help either, because
`record_historical_batch` refuses a batch that is already brewed.
