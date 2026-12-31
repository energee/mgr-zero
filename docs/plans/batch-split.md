# Batch split: part of a batch becomes another batch

Status: built (#1850 and #1855, 2026-11-17). `docs/plans/cellar-split-backdate.md`
(#1999) later reversed two decisions made here: a split can now create its batch,
and a transfer can be backdated.

## Why

A tank's beer can only be packaged as its batch's brand. So when part of a batch
became a different beer, it had to be entered as its own brew. That counted the
same beer as two brews, and it left the first beer's ingredients off the second
beer's lot trace.

## Decisions

- **A split is a transfer.** `record_cellar_transfer` takes an optional
  `toBatchId`: a planned, unbrewed batch. The destination tank must be empty, and
  the stay it opens belongs to that batch.
- **The `transfers` row is the link.** There is no new table and no parent or
  child column. Volume balance and lot trace already follow transfers.
- **The brand of an existing batch does not change** in a split.
- **A transfer into a tank that holds beer is still a blend** into that tank's
  batch.

## How a split batch differs

It is brewed but has no brew record. `brewed_on` is the transfer's day.

- Its volume baseline is the barrels transferred in
  (`.agents/superpowers/specs/brewing-domain.md`, "Loss accounting").
- Its page says **Started from** where a brewed batch says **Knockout**, and it
  cannot take a brew turn.
- A recipe's Batch actuals leaves it out. Its first reading is beer already
  fermenting, and it has no knockout.

## Cost

`private.batch_liquid_cost_per_bbl` gives a split batch its source's cost per
barrel, plus its own additions spread over the barrels transferred in. Packaging
close and output correction both call it.

- **Ceiling:** the source's cost per barrel is read when the split batch's run
  closes or is corrected, not at the split. A later addition to the source is
  shared. The upgrade path is to freeze the cost on the `transfers` row.
- A brewed batch that receives a blend is not apportioned.

## Not fixed retroactively

The batch that prompted this (B-0220, Monarch, from B-0189, Edo II) keeps its own
brew entry and its note. B-0189 is closed history with no tank, so no transfer can
start from it. Change it only if the owner asks for a one-off data correction.
