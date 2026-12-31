# Late packaging: reuse a tank first, count its packages later

Status: built in PR #2342 (2026-12-23). How to use it: **Reconcile packaging** in
`content/docs/staff-guide.mdx`. Domain rules: `brewing-domain.md`.

**Why:** a tank is often empty and needed again before the keg sheet arrives.
Packages also turn up after a loss was recorded. Neither should reopen a batch,
invent stock, or touch the beer now in that tank.

## Decisions

- **Releasing a tank** ends its stay with the balance kept on it
  (`packaging_pending_on`). It records no stock and no loss.
- **While counts are pending**, the batch cannot be completed. A report ending on
  or after the empty date does not balance, names the barrels, and cannot be filed.
- **A pending tank is resolved** one of three ways: record the packages, undo the
  release before the tank is reused, or record the whole balance as loss.
- **More packages than a pending tank's balance** need a separate, exact confirmation.
  It posts a measurement on the day the tank emptied.
- **Packages found after a loss** add a new run and lot, and cannot exceed what is
  left of that loss. An offset dated to the loss reduces it; the original loss stays
  in history.
- **An unstarted plan** left on a tank emptied another way is not changed. Only a
  pending tank's linked run is closed by reconciliation.
- **After a loss, a remainder of 0.0005 bbl or less** is rounding and is not offered.
  A pending tank is offered at any balance above zero.

## Out of scope

Replacing late package counts after saving, and changing a filed period.
