# Cellar: split to a new batch in one step, and backdated transfers

Status: built for #1970. Branch `feat/cellar-split-backdate`, PR to `main`.

## Why

Lolev split batch 203 (sour base, FV7) into FV10 and FV11 on Dec 2 and entered it on Dec 11.
Two things got in the way:

- A split took two steps: `schedule_batch`, then `record_cellar_transfer` with `toBatchId`.
  The first step's approval card read as a brew day, though nothing was brewed.
- A transfer was always dated now, so the cellar history showed Dec 11.

## What this reverses

`docs/plans/batch-split.md` decided "No batch created inside the transfer" and "No backdating".
#1970 asks for both, so this plan replaces those two decisions. The rest of that plan stands.

## The change

- **`split_batch`** (new command and RPC). Input: source occupancy, empty destination vessel,
  barrels, optional loss, the new batch's brand, optional recipe version, optional day.
  It creates the batch, planned for the day and the barrels of the transfer, and starts it
  from the beer moved. A refused transfer leaves no batch behind. Its proposal card says
  "Split part of a tank into a new batch" and names the source batch and tank.
- **`transferredOn`** (new optional input on `record_cellar_transfer` and `split_batch`).
  The transfer, its loss, the tank it opens and the batch it starts are dated on that day.
- Both RPCs call one `private.cellar_transfer`, which holds the transfer body.
- The transfer sheet gains **Transferred on**, and **Split into another batch** (was
  **Start a planned batch**) gains **A new batch** with **New batch's brand**.
  The sheet does not ask for a recipe version; the command takes one.

## Rules for an earlier day

A backdated transfer is timed at the last instant of its day, so anything recorded during that
day comes before it.

| Case | Result |
| --- | --- |
| Day in the future | Refused |
| Day before the source tank (or a blend's destination) held its beer | Refused |
| Empty destination held other beer at the end of that day | Refused as occupied |
| A filed report's period ends on or after the day | Refused |
| The transfer carries a loss | Refused: the removal reports date a loss by when it was recorded (#821 D1) |
| Beer or ingredients added to the source after that day | Refused: volume and lot trace would be wrong |
| A blend into a tank packaged after that day | Refused: the blend would join a lot already packaged |
| The transfer empties the source | The source ends on that day; refused if the source has readings, transfers, adjustments or packaging after it |

Volume and the destination's capacity are checked against what the tanks hold now; the rows
above keep that true of the day. A loss on an earlier day waits for an `occurred_on` column on
`volume_adjustments`, which #821 D1 deferred until a command needed it.

## Files

- `supabase/migrations/20261211200000_split_batch_backdate.sql`
- `lib/commands/production.ts`, `lib/mgr/field-vocabulary.ts`
- `lib/mgr/cellar-transfer-view.ts`, `components/mgr/views/cellar-transfer.tsx`,
  `app/(app)/cellar/cellar-transfer-form.tsx`, `app/(app)/cellar/page.tsx`,
  `app/(app)/cellar/occupancy-actions.tsx`
- `components/mgr/screens.tsx`, `lib/mgr/fixtures/production.ts`
- Tests: `tests/batch-split.test.ts`, `tests/cellar-transfer-view.test.ts`
- Docs: `content/docs/staff-guide.mdx`, `content/docs/api/`
