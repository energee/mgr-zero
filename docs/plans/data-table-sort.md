# Data table sort: every column sortable, last sort remembered

Status: shipped 2026-10-22 (#1096). Code: `components/mgr/sort-head.tsx`, `lib/mgr/table-sort.ts`, `components/mgr/sort-table.tsx`.

## Decisions (owner, 2026-10-22)

| Question | Answer |
| --- | --- |
| Component | The shadcn Data Table recipe: TanStack Table (`@tanstack/react-table`, dependency approved) for the logic, the existing shadcn `Table` for the drawing. Its primitives are Radix, like most of the repo, not Base UI or React Aria. |
| Which columns | Every data column. A column with no visible header text, such as an action column, does not sort. |
| Where sorting runs | In the browser, on the rows the page already loaded. Derived cells (status, totals, labels) sort too. |
| Persistence | `localStorage`, one key per table. No cookie, no database. |
| Which pages | Every `RecordTable` and every `E.tbl`, except where a row's position carries meaning. |

A list may also sort in the query, as Catalog's `?sort=` does (`docs/plans/list-filters.md`). A header click reorders the rows that query returned.

On phone cards, **Sort this list** shows the current order and offers the same sortable columns as the desktop headings (#2636). On screens with several lists, each control names its list.

## Known costs (accepted)

1. **The default order paints first.** The server cannot read `localStorage`, so a saved sort applies after hydration: one reorder on load.
2. **Paged lists sort within the page.** Orders and Invoices load one page of history. A header sort orders that page, not all history.
3. **The tables are client components.** About 15 kB of JavaScript.

## Rules for a caller

- A cell sorts by its own text. A function component's text cannot be read, so its caller passes `sort` for that row.
- Two tables with the same headers on one page share a saved sort, because the key is the path and the header texts.
- An input inside a row keeps its draft under the record's id, never the row's position. Its `sort` value is the current draft. `RecordTable` draws a desktop and a phone copy of each row, so each input needs its own DOM id.
- Replenishment opens by SKU name. Do not invent a priority or urgency score for it: **Suggested** already sorts with a header click (#1269). Rows with a zero suggestion stay visible and editable.

## Tables that do not sort

Pass `sortable={false}`, or `{ sortable: false }` to `E.tbl`, when the order is the point:

- **Monthly compliance** class lines and state rows follow the TTB report's order, and staff copy them row by row onto the form.
- **Finished goods** sits under a heading per brand, and **Packaging runs** history under a heading per day. Sorting would scatter the rows from their headings.
- **Batch** loss history shows a running yield. Its packaging history is newest first.
- **Weekly count**'s saved receipt.
- **Price groups** is a hand-drawn grid of inline editors in saved order, not a `RecordTable`.

Not built: multi-column sort, sorting across all pages of a paged list, column filters or hiding.
