# Hugeicons — where icons go, and where they never do

Status: approved and shipped in #69 (merged 2026-09-03). This is the placement authority.
Find a name: `ls node_modules/@hugeicons/core-free-icons/dist/types | grep -i <word>`; each `<Name>.d.ts` is an importable `<Name>`. Never guess one. Free icons only: MGR has no Pro license.

## The one rule

An icon appears only where it answers a question the text cannot answer fast
enough: **which kind of thing is this** in a mixed list, **what state is this**
when state changes what you may do, and **where am I** in navigation. Never on
homogeneous lists, verbs, buttons, ledger tapes, tables, chips, or the composer.

## Placements

1. **Navigation** — the phone tab bar and the desktop rail's group heads only,
   never rail children. `lib/mgr/nav.ts` holds each tab's icon, staff and portal.
2. **State that changes what you may do** — `E.note`, `E.info` and `E.gated`
   carry their own icons.
3. **Mixed-kind lists** — a leading glyph per row kind, only where rows differ.
   `today-view.ts` and `work-view.ts` pick each row's kind, and
   `queue-table.tsx` maps it to a glyph. Homogeneous lists get nothing. The warning dot stays as the attention signal.
4. **Header** — `Search01Icon`, `UserCircleIcon`; icon-only on phone, icon and
   label on desk.
5. **Me sheet** — theme toggle `Sun01Icon` / `Moon01Icon`. Sign out stays a word.
6. **Docs** — landing cards and the sidebar (`icon` frontmatter), from
   `lib/mgr/doc-icons.ts`. Hugeicons has no QuickBooks or Square mark
   (`Square01Icon` is a shape). Use the marks in `components/mgr/brand-icons.tsx`,
   never a lookalike.
7. **Empty states** — `E.blank` accepts one muted icon. No screen passes one.
8. **Command form close** — `Cancel01Icon` through `Icon`.
9. **Layout switch** — Cellar's Tiles / Rows switch: `GridViewIcon` /
   `ListViewIcon`, icon-only, each named by its `aria-label`.

Not built: glyphs per record kind in Search results (SKU, customer, order,
invoice, ship-to).

If Today reads busy, its icons are the first cut.

## Left alone, on purpose

`E.btn` / `E.act` verbs; the irreversible button (color already carries
it); `E.tape`; tables; chips; composer. Lucide stays inside `components/ui/*` for shadcn chrome, and for the shadcn Data Table sort arrows in `components/mgr/sort-head.tsx`.

## Treatment

`components/mgr/icon.tsx` pins 24px in list rows, 16px in alerts and inline text, 20px in the tab bar,
stroke 1.5, `currentColor`, `aria-hidden` (adjacent text is the label). Icons
never take a color of their own.
