# UX: density and one-hand reach

Status: approved by the owner 2026-12-26. Start with task 4, the two-line phone rows, because `docs/plans/rows-like-today.md` relies on it. Many screens have changed since the audit below, so check each finding on today's screen before building it. Done so far: task 10 (a State label that read "(required) (required)"), and the desktop sidebar, which lists only the active tab's children (approved 2026-12-24, #2437).

The owner asked for three things:

1. On a phone, navigation and actions sit where the thumb is.
2. Each screen shows more, with one line per fact where it fits, especially on the desk.
3. An icon replaces a word where that saves space.

## Open tasks

The findings come from an audit of 35 frames of the since-retired screen inventory, at 390×844 and 1440×900, made before 2026-11-04. Task numbers are stable, because `docs/plans/rows-like-today.md` cites them.

| # | Finding | Change |
| --- | --- | --- |
| 1 | Three screens pin their verbs with `BrewFooter` (`views/brew-prep.tsx`). Nothing else can. | Move it into `e.tsx` as `E.foot`: sticky at the scroll foot on a phone, inline and right-aligned on the desk. |
| 2 | On a phone a page's main verb sits at the top, out of the thumb's reach. | `E.hd` and `E.back` draw their `action` in `E.foot` on a phone. Needs 1. |
| 3 | Order, Batch and Cellar stack verbs above the facts. They take up to 160px. | One footer row: the primary verb fills it, the others are compact, and an overflowing row scrolls with `scroll-cue`. Needs 1. |
| 4 | A `RecordTable` record takes 3–5 lines on a phone, each fact printed as "Header value". Orders fits 4 records in the first screen. Two-line rows would fit 8. | Line one is the name, with the action trailing. Line two joins the other facts with " · ", unlabeled. A right-aligned number keeps its header label, because "4" alone means nothing. The action becomes a row field, so it is never mistaken for a fact. Target: the first phone screen of Orders fits at least 7 records. |
| 5 | A filter's label takes its own line above the control. | `ScopePick` shows "Status: All states" inside the trigger. The `aria-label` stays the plain label. |
| 6 | The phone header writes out "Search" and "Me", which takes space the brand and Ask MGR need. | Icon only on a phone, icon and word from md up. |
| 7 | On the desk, Batch, Brew day, Vessel, Route and Receive PO list one fact per line across the whole column. About 60% of it is empty. | Use `FactsGrid` (`views/facts-grid.tsx`, two columns today) with four columns on the desk, so the facts take at most 2 rows at 1440. A phone keeps label and value lines. |
| 8 | On a phone an Invoice or Order line item is a labeled grid. | One row: the SKU, then "qty × price", with the amount trailing. |
| 9 | "Remove" takes a whole line per order line on a phone. Materials writes out Edit and Count. | Remove becomes an × on the line's row, as Order lines already do. Materials' Edit becomes an icon. Count stays a word, because it is the row's main verb. |
| 11 | On the desk, Customer detail's short fields each take a full line. | Pair Type with Country, and State with License. |
| 12 | On the desk, Today's quick actions take their own row under the title. | Put them in the `E.hd` action slot. Needs 2. |

Every icon-only control keeps an `aria-label` and gets a tooltip. No new dependency: icons come through `components/mgr/icon.tsx`, tooltips from `components/ui/tooltip`.

Leave these alone, because they already work: the bottom tab bar (48px, safe area), the sticky Pick, Shop and Brew footers (#1747, #1748), desk table row height, and the Work kind tabs' scroll strip.

## Owner decision needed

**Visual order on a phone.** Task 2 draws the header verb at the foot while it stays early in tab order. That breaks the match between visual and DOM order on purpose, for reach. The alternative is to move the verb in the DOM, which meant editing 129 callers when this was written.
