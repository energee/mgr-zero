# Data rows like Today

Status: approved by the owner 2026-11-04. Today, Work and the shared queue table shipped (#1760, #1764). The tasks below are open, and some are partly shipped. Task numbers are stable, because PRs and a test cite them.

The owner asked for every data row in the app to look and work like Today's.

## The pattern

`QueueTable` (`components/mgr/views/queue-table.tsx`) draws a queue. Each row has the kind icon with its warning dot, the item, then one column per fact, then the verb at the trailing edge. A column is drawn only when some row fills it. State is a badge, and Overdue is a second badge beside it, not words in the detail. The rows are dense and keep their query's order.

Most of the work is in the view model, not the component. Each list below joins its facts into one `detail` string, and that string has to be split into fields.

## Decisions (owner, 2026-11-04)

1. **Phone rows.** A queue keeps Today's one truncating line, because its reader comes to act and the item, state and verb stay visible. A register keeps two lines (density plan task 4), because its reader comes to compare facts, and a phone has no hover to show text an ellipsis hid.
2. **Two components, one look.** The queue table has a fixed order and leads with its verb. `RecordTable` sorts and leads with its facts. Folding them together would need switches for sort, phone layout and verb placement. Both share the dense row classes and the State/Overdue badge cell, so the look cannot drift.

**No schema change.** Every split is made in the view model, from facts the query already returns. If a fact is missing from the query, stop and ask before adding it.

"Density plan" is `docs/plans/ux-density-and-reach.md`.

## Open tasks

Tasks 3–14 move `E.row` lists onto `QueueTable`. Tasks 2–14 can run in parallel. Task 15 waits for 16. Task 16 lands with density plan task 4.

| # | List | Columns after the split |
| --- | --- | --- |
| 2 | Work | Customer, Supplier and Overdue have shipped. State is still in the detail. POs add Due. Routes add Stops and Date. Target: at least 8 rows fit on a phone. |
| 3 | Transfers | From → To, Lines, State |
| 4 | Purchase orders | Vendor, State, Due. The Overdue badge has shipped (#2372). |
| 5 | Routes, Return route | Stops, Date, State. The Overdue badge has shipped on Routes (#2387). |
| 6 | Portal orders | State, Amount |
| 7 | Licenses | Number, Expires, Expired badge |
| 8 | SKU list | Volume, Active badge, Barcode, warning dot |
| 9 | Locations, Location bins | their facts |
| 10 | Water profiles, Package BOM, Sale channels | their facts |
| 11 | Planning (one table per vendor group), Replenishment reviews | Shortfall, Quantity |
| 12 | Keg history | Event, Pool, Customer |
| 13 | POS sales and menu items, QBO mapping | their facts, State badge |
| 14 | Brand price rows, Team members | their facts |
| 15 | Contracts, onto `RecordTable` because its four quantities are there to compare | Committed, Received, On order, Available, all numeric |
| 16 | `RecordTable` itself | The dense row classes shared with `QueueTable`, and a status dot. Its Overdue badges already go through `E.status`. |

`QueueTable` has wrapped its phone rows since #2018 (merged 2026-12-15), which differs from decision 1. No ruling on it is recorded.

## Rows this plan leaves alone

- **Line items inside a record** (Pick, Receive PO, New and Edit order, Ship, returns, counts, invoice lines, brew prep pulls). Many hold quantity inputs, so a table does not fit. Density plan tasks 8 and 9 cover them.
- **Read-only lists for a later phase:** keg fleet bins, keg report, inventory on hand and movements, lot trace, vessel readings, beer stock, vendor materials, transfer lines, portal order lines.
- **Rows that are not data:** settings switches, checklists, identity rows, single facts, and the Settings and More menus stay `E.row`.
- **Sorting the queue table.** Queues keep their query's order.
