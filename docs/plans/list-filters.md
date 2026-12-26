# List filters and sort: search, sort and filter in the URL, applied by the query

Status: shipped for Catalog (#896, 2026-10-15). Customers, Vendors, Materials, Recipes and Compliance's lot search use the same pieces.

## Decisions (owner-approved 2026-10-14: "use shadcn components")

| Question | Answer |
|---|---|
| Where is the state? | The URL (`?q=&sort=&category=`). Links can be shared, Back works, and the server re-renders. There is no client state. |
| Who filters and sorts? | Postgres, through optional inputs on the registered query. The page never narrows rows. |
| TanStack Table? | Not for search or filter. Column headers use it (`docs/plans/data-table-sort.md`). |
| Generic filter language? | No. Each list command declares its own few inputs. The shared parts are the URL parser and the control strip. |
| Search semantics | Case-insensitive *contains* on name and alias, with `imatch`. `quotedSearchPattern` (`lib/escape-regex.ts`) makes the typed text literal. Do not use `ilike`: PostgREST rewrites `*` to `%`, and that cannot be escaped (#1029). |

## Adding it to another list

1. **Query.** Add optional inputs to the list command, so its other callers do not change.
2. **`listParams(schema, raw)`** (`lib/mgr/list-params.ts`) parses the URL. Every field needs `.catch(default)`, so one bad value falls back instead of failing the page. `hrefWith` and `queryWith` change one param and keep the others.
3. **`ListControls`** (`components/mgr/list-controls.tsx`) draws the search box and the labeled `ScopePick`s, whose options are links (#965). Pass `search.path` and the list narrows shortly after typing stops. The box is still a GET form, so Enter works before scripts load.
4. **Empty state.** Tell the view the list is filtered, so an empty result says "No brands match", not "No brands yet".

`list_brands` returns name order when no sort is given. The Catalog page asks for newest first.

Not built: saved views and multi-column sort.
