# Close packaging run: a shorter screen

**Goal:** the Close packaging run form shows each material source as one row,
and its top fields share rows, so the page is a fraction of its height.

**Why:** with four materials the form is about 4,600 pixels tall on a phone
(measured on the test stack, 2026-12-16). Each material appears twice: once in
a Planned materials table and once as a bordered card with three picks and
three steppers. The owner picked the "one table" option from three drawn
layouts (2026-12-16).

**Scope:** layout only. No schema, command, query or rule changes. The same
values are sent to `close_packaging_run` and `correct_packaging_run_materials`
as today. The Correct material actuals form uses the same component, so it
gets the same rows.

## Constraints

- Build from existing controls only: `E.*` in `components/mgr/e.tsx`, parts in
  `components/mgr/` and installed parts in `components/ui/`. No new shadcn
  component and no dependency.
- Every input renders once. Today's "table on desktop, cards on a phone" pair
  is not copied for inputs. The pattern to follow is `E.row` with a
  `hideLabel` field on the right, as `components/mgr/views/schedule-packaging-run.tsx:29`.
- No card, box or border around a row. No outline button. One filled button on
  the page: Close packaging run.
- Every field keeps an accessible name that says which material it belongs to,
  as `aria-label` (the pattern at `components/mgr/views/close-packaging-run.tsx:70`).
- Nothing a person can do today is lost: change a source, split a material
  over two sources, pick a lot, add a material that is not on the plan, remove
  a row.
- `packagingCloseReason` and `packagingActualsReady` are not changed.

## The layout

### Top of the form

| Today | After |
| --- | --- |
| Brand, Planned and Source as three field lines | unchanged (`ClosePackagingRunView` is shared with unstarted and cancelled plans) |
| Outputs: a table, then a bordered card per SKU with one stepper | one `E.row` per SKU: name, "136 planned · not recorded", the Actual units field on the right. No table, no card. |
| Barrels drawn, Lot code, Packaged on, Best by, each on its own line | one grid, two columns from the container width used by `components/mgr/views/brewery-settings-form.tsx:35` |
| Finished goods location and bin on two lines | the same grid, side by side |
| Two info boxes that both say quantities are suggestions | one, above the materials: "Prefilled quantities are suggestions. Nothing is recorded until you close the run. Used plus lost comes off the source. Unused is an observation and adds no stock. Confirm zero for a planned material that was not used." |

### Materials

One list, titled **Materials**, replaces "Planned materials" and "Material
actuals to record". One `E.row` per source row.

| Part of the row | Content |
| --- | --- |
| Title | the material's name. Rows of a split material share the name; the accessible names of their fields are numbered, such as "Source 2 · 16oz can". A row with no material yet is titled "Extra source". |
| Detail | first row of a planned material: "Planned 3,264 each · 9,000 on hand", then " · 480 on order" when above zero, then " · short 264" when short. A second source of the same material, or a material not on the plan: "Extra source". A row with no material yet: "Choose a material". |
| Right side | a ghost **Remove** button. |
| Foot | for a row with no material yet, the Material pick first: the title clips a focus ring. Then **Used**, **Lost** and **Unused** as compact number fields. `compact` draws a plain number box with a small label and no −/+ buttons (`components/mgr/qty.tsx:31`), so three fit side by side at 390 wide. Then the Source pick, the Lot pick for a lot-tracked material, and "9,000 each available at this source" ("after reversal" in a correction). Under them, the existing warning when used plus lost is more than the source holds. |
| Warning dot | when the material is short, or used plus lost is more than the source holds. |

- **Source** is one pick of "Location · Bin" for every bin, in place of the
  location pick and the bin pick. Picking one sets both ids.
- A planned material with no source row still shows as a row: its name,
  "Planned 136 each · no source recorded", and a ghost **Add source** action
  that adds a row for that material.
- **Add material source** stays under the list as a ghost action and adds a
  blank row.
- The right slot of `E.row` does not wrap (`ItemActions` is a plain flex
  line), which is why the picks sit in the foot. Which slot holds which
  control may be tuned against the real page, inside the constraints above.

## Tasks

### Task 1: the row text and the source options (pure)

**Files**
- Modify: `lib/mgr/packaging-actuals.ts`, `vitest.config.mts`
- Test: `tests/packaging-actuals-rows.test.ts` (new)

`vitest.config.mts` keeps a `pureTests` list; every file not on it runs in the
database project, which needs the shared test database on this branch's
schema. Add the new file to `pureTests`. Add `tests/packaging-views.test.ts`
and `tests/close-run-ready.test.ts` too: both import only views, fixtures and
pure modules. Run them with `--project pure`.

**Interfaces**
- `binSourceOptions(locations, bins): { value: string; label: string }[]`:
  one option per bin, value the bin id, label "Demo Warehouse · Dry", in
  location then bin order as given.
- `sourceOfBin(bins, binId): { locationId: string; binId: string }`: the patch
  for a picked bin; both empty strings for an unknown id.
- `materialRowDetail(requirement: PackagingRequirement | undefined, first: boolean): string`:
  the Detail text above. `undefined` or `first` false gives "Extra source".
- `unsourcedRequirements(planned: PackagingRequirement[], rows: PackagingActualDraft[]): PackagingRequirement[]`:
  planned materials that no row names.

- [ ] Write the tests first: two locations with three bins give three labelled
  options; a picked bin gives its location; detail for 3,264 planned, 9,000 on
  hand, 0 on order, 0 short is "Planned 3,264 each · 9,000 on hand"; with 480
  on order and 264 short it ends " · 480 on order · short 264"; a negative
  `short` reads as not short; an extra source reads "Extra source"; a plan of
  three materials with rows for two returns the third. Run; they fail.
- [ ] Implement. Quantities use the `qty` formatter already in
  `components/mgr/views/packaging-materials.tsx:11`; move it beside these
  functions and import it back, so there is one copy.
- [ ] `bunx tsc --noEmit`, then
  `node_modules/.bin/vitest run --project pure tests/packaging-actuals-rows.test.ts tests/packaging-views.test.ts tests/close-run-ready.test.ts`.

**Depends on:** nothing.

### Task 2: the form

**Files**
- Modify: `components/mgr/views/packaging-materials.tsx` (`PackagingMaterialActuals`;
  `PackagingRequirements` is deleted: only `tests/packaging-views.test.ts`
  imports it besides this file),
  `components/mgr/views/close-packaging-run.tsx` (`PackagingCloseFields`),
  `app/(app)/packaging/[id]/run-actions.tsx` and
  `app/(app)/packaging/[id]/material-correction.tsx` (`onAdd` takes an optional
  material id)
- Test: `tests/packaging-views.test.ts`, `tests/mgr-screens.test.ts`,
  `tests/e-hint-roles.test.ts`, `tests/disabled-action-reasons.test.ts`
- Docs: `content/docs/staff-guide.mdx`, closing a packaging run and correcting
  material actuals

**Components**

| Element | Use | Copy from |
| --- | --- | --- |
| Output row | `E.row(name, detail, field)` with `E.edit(…, "number", …, { hideLabel: true })` | `components/mgr/views/schedule-packaging-run.tsx:29` |
| Top fields grid | the `grid gap-4 @min-[24rem]:grid-cols-2` wrapper | `components/mgr/views/brewery-settings-form.tsx:35` |
| Material row | `E.row(title, detail, controls, cls, undefined, foot)`; `cls` "w" for the warning dot | `components/mgr/e.tsx:222` |
| Source and Lot picks | `E.pick` with `hideLabel` and an `aria-label` naming the material (the trigger takes `aria-label`, `components/mgr/e.tsx:440`) | `E.pick` in `components/mgr/e.tsx` |
| Used, Lost, Unused | `E.edit(label, value, "number", undefined, { compact: true, "aria-label": … })` | `components/mgr/views/recipe-numbers.tsx:31` |
| Remove, Add source, Add material source | ghost `Button`, or `E.act` | `components/mgr/views/packaging-materials.tsx:46` |
| Over-stock warning | `E.note(text, "alert")`, in the row's foot | `components/mgr/views/packaging-materials.tsx:45` |

- [ ] Update the view tests first, so they fail on today's markup: the close
  form has no "Planned materials" heading and no table; each material name
  appears once; the form has exactly one field named "Used · 16oz can (each)";
  there is no "Source location" or "Source bin" field and one "Source · 16oz can"
  pick per row; a planned material with no row shows "no source recorded" and
  an Add source action; a lot-tracked material has a Lot pick; the correction
  form says "after reversal"; the page still has one filled button.
- [ ] Build it. Keep the accessible names "Used · <material> (<unit>)",
  "Damaged / lost · <material> (<unit>)" and "Unused returned · <material> (<unit>)";
  only the visible labels shorten to Used, Lost and Unused.
- [ ] Sweep the tests that mock "react" and call these components as
  functions, if a hook was added.
- [ ] Update the staff guide: the source is one pick; the three numbers sit on
  the material's row; what Lost and Unused mean.
- [ ] Proof: `bunx tsc --noEmit`, `bun run lint`, and
  `node_modules/.bin/vitest run --project pure tests/packaging-views.test.ts tests/packaging-actuals-rows.test.ts tests/mgr-screens.test.ts tests/e-hint-roles.test.ts tests/disabled-action-reasons.test.ts tests/close-run-ready.test.ts tests/form-feedback.test.ts tests/theme-contrast.test.ts tests/docs.test.ts tests/api-docs.test.ts tests/guide-anchors.test.ts tests/purchasing-view.test.ts`.
- [ ] Look at the real page, on the test stack with made-up data: a run with
  four materials, at 1280 wide, 390 wide and dark. Record the page height at
  390 beside today's. Check: no sideways scroll at 390; a row with a
  lot-tracked material; a split source; the correction form. Change a source
  and a number and confirm Close turns on and off as before. Do not press
  Close on shared data that another check needs.

**Depends on:** Task 1.

## Not in this change

- The label row with Keep or Discard (label orders plan, Phase 4). It becomes
  one more `E.row` in this list.
- The material record history under a closed run.
- The run's header lines.
