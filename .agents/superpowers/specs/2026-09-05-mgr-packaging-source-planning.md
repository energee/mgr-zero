# MGR — Packaging run source: plan by brand, execute against a tank

Date: 2026-09-05
Status: Shipped. Owners: `packaging_runs` in `supabase/migrations/00001_baseline.sql` and later migrations, and `lib/commands/packaging.ts`.
Amends the "FG lots" row of `2026-08-31-mgr-schema-decisions.md`: one run draws from exactly one vessel occupancy, and that holds when a run **starts**, not when it is planned.

## Decision

A run always names its **brand**. It gains an **occupancy** (one stay of beer in one tank) when someone picks the tank.

| Level | When | What is known |
| --- | --- | --- |
| Brand | "Stout cans, week of 9/11" | formats, BOM, planned quantity, required bbl |
| Occupancy | beer is in a tank | actual volume; required to start and close |

Reason: a brewery of one-off beers books a run, and the cans, labels and brew it implies, weeks before the beer has a tank. Required barrels are exact at that point: planned units times the format's `bbl_per_unit`. Only yield loss (barrels drawn minus barrels packaged) waits for close.

## Rules that hold

- **Started or closed needs a tank.** The check covers `closed_at` as well as `started_at`. `occupancy_volumes` subtracts a run's draw by joining on the occupancy, so a closed run with no tank would add finished goods and deduct no beer. The one exception is a historical run, which names its batch and posts no stock (`docs/plans/historical-packaging.md`).
- **The brand never changes when the tank is picked.** A trigger refuses a tank whose batch intends another brand. A batch with no intended brand is allowed and stays unbranded: writing the run's brand onto it would decide something the brewer did not.
- **Every planned output is a SKU of the run's brand.** Otherwise a Stout run could carry Pils cans, and the lot and its movements would name different brands.
- **A started run keeps its tank and its start time.**
- **Planned quantity is not checked against tank volume.** A plan posts nothing to the ledger. Close checks the draw.
- **Close asks for a destination location and bin.** Vessels have no location, so it cannot be derived from the tank.
- **A blend is a transfer into the surviving occupancy**, never a run with two sources.

## Rejected

- **Brand or occupancy, never both** (clearing the brand when a tank is picked). It erases what was planned and leaves nothing to check the tank against, so a Stout run could be bound to a Pils tank.
- **A batch level between brand and occupancy.** Materials forecasting needs only the brand. Binding a run to a batch automatically breaks when the match is not one to one: two Stout runs and one Stout batch would claim the same barrels, and a cancelled batch has no correct silent behavior.

## `product_volume_requirements`

This view answers how much to brew, per brand: barrels in open runs, minus unbrewed planned barrels and barrels in tanks.

- **`brewed_on` must be set when a batch's beer first enters a tank.** If it is not, the batch counts twice while in the tank (planned and in tank). After the tank empties, its planned barrels count as supply forever. Excluding batches with an open occupancy does not fix the second case.
- **An abandoned run counts as demand until someone cancels it.** Cancelled runs and batches drop out. There is no date horizon.
- A batch with no intended brand is not counted as supply, planned or in a tank.

## Open

- No command or page reads `product_volume_requirements` yet. Only tests do.
- Nothing models a seasonal or limited beer. `skus.active` is the only way to retire a SKU, so a brewery of one-off beers has a growing SKU list.
