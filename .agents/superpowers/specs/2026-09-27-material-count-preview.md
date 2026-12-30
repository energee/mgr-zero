# Exact material-count preview (#648)

Status: shipped as a preview query and `record_material_count` (Admin, Warehouse, Brewer).

- One private planner, `private.plan_material_count`, works out the lot changes for both the
  preview and the commit.
- A shortage comes from the earliest best-by date first. Undated lots come last, then the
  order received. An overage goes to the newest received lot.
- Untracked stock is one bucket with no lot.
- A count that matches stock is still recorded.
- Counts are stored in base units. The form can take packs and converts them.
- There is no manual choice of lots.
- A material that a pending brew turn planned cannot be counted. See **Pending brew
  ingredients** in `brewing-domain.md`.
- A material that a started, unclosed packaging run's planned packages use cannot be counted
  either. See **BOM & packaging** there.

## Revision

- A new count must send the revision from its preview. If stock changed, the count is
  refused and needs another preview. It never picks new lots silently.
- The revision covers every lot that could be chosen, including empty ones, because an empty
  lot can be the newest.
- A request with no revision can only replay a count completed before this feature.
- When the result of a save is unknown, the form retries the same input and request ID.

## Locks

- Preview and commit lock `materials`, then `material_lots`, then `material_movements`.
  `private.lock_tables_or_busy` tries four times over 1.5 seconds, then says stock is busy.
- `materials` is locked first, in exclusive mode, so an edit to a material cannot hold its
  row and wait on the count. Receiving writes lots before movements, so the count must take
  them in the same order.
- These are table locks, so previews wait for each other across breweries. That is accepted
  at the current scale.
