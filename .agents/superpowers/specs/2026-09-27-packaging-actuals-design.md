# Packaging material actuals (#623)

Status: shipped in `close_packaging_run` and `correct_packaging_material_record`. Late and
pending packaging is in `docs/plans/late-packaging.md`.

## Close

- Materials leave stock at close, not when a run is scheduled or started. For example, 100
  cans staged, 90 used, 3 damaged and 7 unused lowers stock by 93.
- Used and lost quantities each post their own movement. Unused is an observation and posts
  nothing.
- A planned material that was not used needs an explicit zero. Leaving it out never means
  the planned amount.
- A material outside the plan is allowed when it is named and has a source.
- Counted materials use whole units. Measured materials use at most four decimals.
- A counted material rounds once per requirement, so floating-point errors do not add up per
  unit. This is a lesson from v1.
- There is one row per material, bin and lot. Each row freezes the material name, unit, lot
  code and planned quantity.
- The plan the operator reviewed is saved with the run. If the plan changed meanwhile, the
  close is refused with `MG409`.
- First-expiring stock is only a suggestion. MGR never swaps a source the operator confirmed.
- Output, materials, loss, lot and tank draw save together or not at all.

## Correction

- Admin, Brewer or Warehouse, with a reason. It keeps the original rows, reverses their
  movements and posts replacements. It never changes output or the tank draw.
- It is refused when the batch is completed, when a filed report ends on or after the
  packaged day, or when the lot has any movement other than `production_in`.
- Output quantities have their own command, `correct_packaging_run_outputs`.

`record_repack` is a separate operation.
