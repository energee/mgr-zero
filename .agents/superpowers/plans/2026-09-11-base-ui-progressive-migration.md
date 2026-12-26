# Base UI progressive migration

Status: phase 1 done; phases 2–7 not started. `vaul` is gone, and the shared
Drawer was later removed (#1368). `radix-ui` is still imported by 20
`components/ui` files and by `command-form.tsx`, `volume-field.tsx` and
`cellar-loss-menu.tsx`. Base UI is used by `components/ui/combobox.tsx`,
`components/mgr/suggest-input.tsx` and `components/mgr/views/composer-panel.tsx`.

Goal: move the shadcn primitives from Radix to Base UI without a preset-wide
rewrite. The application stays releasable after each phase.

## New parts use Base UI

The owner chose Base UI on 2026-12-25. shadcn made it the default in July 2026, and
one toolkit is simpler than two. Do not add a new `radix-ui` import.

`components.json` is still on `radix-nova`, so plain `shadcn add <name>` brings the
Radix version. Add the Base UI version by its address, with `--dry-run` first:

`bunx shadcn add https://ui.shadcn.com/r/styles/base-nova/<name>.json`

This rule does not schedule the phases below. Radix is still maintained, so the older
parts can wait. shadcn's `migrate-radix-to-base` agent skill converts one part at a time.

## Rules

- Migrate one shared `components/ui` primitive at a time, and update all of its consumers in the same change.
- Do not add compatibility wrappers for both APIs. Git history is the rollback path.
- Keep `components.json` on `radix-nova` until every installed primitive is migrated.
- Before each primitive, list its imports and API differences with `rg`, `shadcn info` and the current shadcn docs.
- A phase is done when the primitive has one implementation, every consumer uses its native Base UI API, and the dependency it removed has no imports left.

## Remaining phases

| Phase | Primitives | Watch for |
| --- | --- | --- |
| 2. Leaf controls | `separator`, `label`, `switch`, `slider`, one at a time | Small APIs. They set the Base UI styling and form-state conventions |
| 3. Selection controls | `toggle`, `toggle-group`, `tabs` | Change controlled values at the consumer. Do not hide Base UI's array/value differences in adapters |
| 4. Floating surfaces | `tooltip` and `popover`, then `select` as its own change | Keyboard navigation, focus return, collision placement, mobile. List every `select` consumer first: Base UI uses root `items` and different placeholder semantics |
| 5. Modal surfaces | `dialog`, then `sheet` | Focus trapping, Escape and pointer dismissal, nested forms, every customer-visible entry flow |
| 6. Composition layer | `button`, `badge`, `item`, `attachment`, `button-group`, `sidebar` | Last, because their triggers reach the most consumers. Replace Radix `asChild` with Base UI `render` only at affected call sites |
| 7. Finalize | None | No `from "radix-ui"` import remains. Switch `components.json` to `base-nova` and preview every component diff before accepting it. Remove `radix-ui`. Check the staff, portal, docs and composer flows in a browser |

`hover-card` and `progress` also import `radix-ui` and are in no phase yet.
