---
name: screen-parity
description: Enforce shared rendering between MGR screen inventory and the live application when adding, changing, reviewing, or auditing screens, forms, dialogs, and entry flows. Validate component composition and data boundaries in code; inventory supplies fixtures and the application supplies database-backed data and actions.
---

# Screen parity

The inventory and the application render the same components, forms and
surface wrappers included. Given equal data, permissions and viewport, they show
the same layout, fields, labels, actions, validation and responsive behavior.
Only the data and effects differ: fixtures and simulated actions in the
inventory, authorized queries and commands live.

The screen explorer is the source of truth for the interface. When it and the
live screen differ, keep the explorer's layout, hierarchy, fields, verbs,
states and responsive behavior unless the user changes the design. Extract it into shared
components and bind live data to them. Never redraw the explorer to match a
thinner live screen.

## Owners

Read `AGENTS.md` and `.agents/ARCHITECTURE.md`, then trace the screen through:

- `components/mgr/screens.tsx`: inventory records and composition.
- `components/mgr/views/`: shared presentation, including form bodies.
- `lib/mgr/*-view.ts`: pure adapters; `lib/mgr/fixtures/`: inventory data.
- `lib/mgr/screen-routes.ts`: inventory-to-live mapping.
- `app/(app)/`, `app/(portal)/`, `app/(auth)/`: live data and action adapters.
- `components/mgr/screen-frame.tsx`, `screen-explorer.tsx`, `demo-screens.tsx`,
  `me-sheet.tsx`, `command-form.tsx`, and layouts: surface composition.

`components/mgr/screens.tsx` and the pages that render it are where interface
work starts. An audit is read-only. A fix covers the shared owner and its
callers, not unrelated debt it uncovers.

## Controls

Reuse `components/mgr/e.tsx` inside the shared view: `E.pick` for selects,
`E.edit` for fields (including the numeric stepper), `E.sw` for on/off. Import
`Qty` (quantities), `VolumeField` (beer volume), `TimeWindowField` (time
windows) and `Palette` (grouped search results) from their `components/mgr/`
modules, and existing E layouts and actions. If a control lacks an option or
controlled state, extend the shared primitive instead of drawing a local one,
keeping its labels, bounds, required and disabled state, and callbacks.

Lint rejects native `<select>` and number inputs in product screens. Number
inputs live only in `components/mgr/qty.tsx`. The Slack venue replica's native
select is an exception, not a pattern. Do not suppress the rule.

## Schema gates and proof

Schema, migrations and RPCs are normal work, run on the `mgr_test` stack
(`scripts/test-db.sh`). A screen whose `writes` holds the `SCHEMA-GATE` token
waits on a named decision: say what is missing and leave it gated; never
decide it inline. The token
alone is the gate (`lib/mgr/screen-routes.ts`), so a note in `writes` that
mentions it hides the screen; put migration notes in `spec`.

A screen-only change is proved by the command in `AGENTS.md` "Current focus:
screens". A change touching schema, RPCs or commands runs `AGENTS.md`
operating-loop step 4.

Converting an inventory screen to a live one must not:

- Invent a SKU, ATP, unit or barrel volume the command did not return.
- Default `backHref` or other live paths on fixture adapters; inventory
  `E.back`/`E.act` stay `"#"` unless the caller passed an href.
- Drop live verbs (Pick vs Open, Reorder on detail, Question on every invoice
  state) or suppress the `question` or `footer={null}` slots.
- Ship a customer-visible field or verb without updating
  `content/docs/staff-guide.mdx` and/or `portal-guide.mdx`.

## Required code patterns

1. Both paths mount the same exported view component. Resolve it through
   aliases, barrels and intermediate components; an import alone is not proof.
   Inventory records use the shared component, not a second inline `E.*` drawing.
2. Both paths use the same surface: shell, entry card, dialog or sheet, header,
   footer, sizing, mobile behavior. Explorer-only viewport controls and captions
   may surround it. A generic inventory `CommandForm` beside a separate live
   dialog fails even if the inner view is shared.
3. Fields and layout have one owner. Pass values, callbacks, options, errors,
   busy state and destinations into shared controls. A slot may bind behavior
   or compose another shared component; one that replaces the whole form,
   table, header or footer with live markup is a bypass.
4. No fixture imports, sample values or demo identities in the live render
   path. No database clients, server actions, session lookups or command
   execution in shared views or inventory adapters. Inventory callbacks may
   simulate state but never call live mutations. Live reads and writes stay at
   the existing authorized query and command boundaries; never add direct
   database access to make a view work.
5. Data differences stay data differences: no `isDemo`, `isInventory`, route or
   environment branches that pick another layout. Fixture and live adapters
   meet the same view contract; fixture data must not invent facts the live
   payload lacks. Keep explicit `null` slots and missing values. Inventory links
   stay inert or inside the explorer; live destinations are explicit.
6. Fixtures use fictional names, never real customers, vendors, products or
   beers. A fixture's export name says the screen state (`receivePoSent`), not
   its sample record. Side panels overlay the content. Frames render at desktop
   width unless the screen is phone-only.

Sharing `E.*`, CSS classes, a view model or `CommandForm` alone does not meet
this, nor does mounting the right view while overriding all its content.

When a static explorer control becomes a working one, keep its design and add
the smallest controlled interface the live adapter needs. Keep live behavior
that is not visual: payloads, authorization, validation, busy and error
handling, request ids, redirects, unless it contradicts the screen spec. If live data cannot supply a fixture fact,
leave the field absent or gated; do not delete it from the explorer.

## Validate from source

For each screen, record this chain with file and symbol references. A routed
screen starts at its public `page.tsx` (a header- or dialog-only screen at its
mounted component); never point the route map past a server adapter at a nested
form just to make composition pass:

`inventory record → shared surface + view ← live route/trigger adapter`

Follow JSX composition, props and slots until both paths meet, including
header-opened dialogs, nested forms, success states, auth pages and persona
overrides. A file without a `views/` import may delegate to a shared child.

An audit reports each chain as shared, bypassed or unresolved, naming the
divergent component. Enumerate routes and records in both directions. Separate
gated future work from duplicated UI; venue frames are not live routes.
Different customer data or permissions are not visual defects. Never publish a
total from an import-only search.

Refactor in this direction:

`explorer drawing → shared interactive view ← live data/action adapter`

Before starting, check the latest `main` CI result and record unrelated
failures as prerequisites. Start from the explorer record and its states. Move
its presentation into the shared view unchanged, replace static controls with
controlled shared ones, then adapt the
live route to it. Remove the old live JSX only after its command and validation
behavior runs through the shared interface.

Add or strengthen a deterministic check for the contract you changed, using
the installed TypeScript parser or component assembly tests, not a new analysis
framework. Test form state through controlled inputs, without a database where
possible. Prove it with two tiny fixtures: a delegating wrapper that passes,
and an unused expected import beside different JSX that fails. It must reject:

- An unused import of the expected view beside a separate JSX tree.
- A different wrapper around the correct shared body.
- A live-only form or table replacing the fixture drawing through a slot.
- Fixture code reaching live presentation, or live mutations reaching inventory.

They must accept a thin adapter or re-export that delegates to the shared
component.

`tests/app-screen-parity.test.ts` only checks routes exist;
`tests/screen-view-composition.test.ts` follows the mounted component chain.
Do not weaken assertions or add blanket exceptions. Known debt stays as exact
entries, tracked separately for view composition, inline inventory JSX and
surface mismatches: each conversion removes its own, and a stale entry fails.
Report remaining debt; never claim global enforcement from a one-flow check.

## Done

A behavior change shows its regression test failing, then passing. Full CI must
be green on the pushed commit; pending is not a pass. Screenshots prove the
look, never the parity. Report the shared view, surface, both adapters, the
code evidence and any gap left.
