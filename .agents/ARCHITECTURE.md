# Architecture

Ownership map and iron rules for MGR. `AGENTS.md` routes here; `README.md`
covers setup. When a concept needs changing, change it at its owner below —
never copy it into a second place.

## Ownership

| Path | Owns |
| --- | --- |
| `supabase/migrations/*.sql` | Schema, RLS policies, triggers, grants and the command-request ledger. The only source of truth for data rules. A committed file is immutable (`AGENTS.md` Authority). Application roles have read-only table access; private helpers are not executable by them. |
| `lib/commands/registry.ts` | `defineCommand` / `defineQuery`, `Ctx`, role checks, the limit on `ctx.agent`, `CommandError`. Every domain operation the app performs is registered here. `rpcError` passes domain messages through verbatim for `P0001` (plain `RAISE EXCEPTION`), `MG404`, `MG409`, `MGC01` and `MG412`. Write these messages for staff or buyers and omit internal details. For all other errors, `rpcError` returns fixed wording instead of the database message. A command that saved something before a deadlock reports an uncertain outcome (`DeadlockError`). |
| `lib/commands/<area>.ts` | Business logic per area. Handlers read through the RLS-bound `ctx.db`; writes call one RPC and forward `CommandExecution.requestId`. `catalog.ts` also owns sale channels, price groups, locations and bins; `inventory.ts` owns the movement ledger at bin grain, including the warehouse bin count (`record_bin_count`; `private.beer_count_block` says why unfinished paperwork keeps a beer from being counted, for the save and for the Count sheet); `customers.ts` owns channel prices and the portal fulfillment source; `orders.ts` owns allocations, shipping, invoices, credit memos and replenishment. `portal.ts` holds every brewery-scoped command a `customer` may call. |
| `lib/agent/mcp-tools.ts`, `app/api/mcp/route.ts` | The MCP tools outside agents get. They hold no business logic: reads go through `runCommand`, and writes become proposals. |
| `lib/agent/operations.ts` | What a model can find and describe. MCP and Ask MGR (`lib/chat/agent.ts`) share it, and `agentHidden` keeps an operation from both. |
| `lib/commands/agent-proposals.ts` | A person's side of an agent's proposal. `isProposable` is checked when proposing and again at approval, because a token can call `create_agent_proposal` directly. Approving runs the stored command on the person's session, in the brewery it was proposed for. Only the ids in its result are kept, for the agent to read back. |
| `lib/commands/purchasing.ts` | Vendors, materials, contracts, purchase orders, requirements and material counts. `send_purchase_order` is an attestation (`sent_via` mailto/external, never `direct` until a provider is approved): transport is a property, never a `po_status` fork. Observed lead time is a view, never stored. The typed lead time in business days has one rule, `public.add_business_days`, with its TypeScript twin `lib/mgr/business-days.ts`. How a count picks lots: `.agents/superpowers/specs/2026-09-27-material-count-preview.md`. What orders and batches add to Planning: `docs/plans/projected-packaging-demand.md`. |
| `lib/commands/releases.ts` | Portal releases (`docs/plans/portal-release-windows.md`): `release_sku`, `update_release`, `withdraw_release` (Admin/Sales), `list_releases` and `list_release_batches`. A release offers one SKU to portal buyers from a planned batch or packaged stock, from a ships-from date. `private.release_state` owns every count (confirmed, pre-ordered, remaining), whether a release is open, and what it holds back from the stock offer; `portal_availability`, `portal_releases`, the submit guard `private.assert_portal_offers` and `release_rows` all read it. `skus.portal_from_stock` turns a SKU's portal stock offer off; staff ordering is unchanged. |
| `lib/commands/packaging.ts` | Packaging runs: schedule (brand-first, no tank required), start against one exact source occupancy, close (lot + output movements + BOM consumption, first-expiring-first for lot-tracked materials), repack (breakdown only, admin/warehouse), and late packaging (`docs/plans/late-packaging.md`): releasing an emptied tank with counts pending, resolving it, and recording packages against an ended tank stay. |
| `lib/commands/delivery.ts` | Delivery routes: `save_route` (header + stops replaced in one call), `depart_route`, `leave_delivery_for_later`, `return_route`, `get_delivery_stop`. A departed route is frozen to replanning; an unattempted open stop can leave through `leave_delivery_for_later`, and return waits until no open stop remains. |
| `lib/commands/transfers.ts` | Cross-location `stock_transfers`, a document distinct from priced customer `orders`. A bin-to-bin move inside one location is `move_stock_bin` in `lib/commands/inventory.ts`, never a delivery. |
| `lib/commands/landings.ts`, `lib/commands/search.ts` | Beer, Work and More landing aggregates, and `search_entities`. Search runs parallel RLS-bound reads, not a definer function: RLS already decides the rows. |
| `lib/commands/invites.ts`, `lib/supabase/invites.ts` | Staff roster, portal membership, invitations and pre-tenant acceptance; the second file makes the sole Auth admin invite call. `update_staff_role` and `revoke_staff` are Admin only and always keep one admin. See the invitation gate below. |
| `lib/commands/qbo.ts`, `lib/qbo.ts` | QuickBooks connection, customer mapping, the company-wide Beer Sales item (`docs/plans/qbo-beer-sales.md`), invoice push, payment sync, vendor Bills from receipts (`docs/plans/qbo-vendor-bill.md`) and the staff link to an invoice (`docs/operations/qbo-staff-invoice-link.md`). |
| `lib/commands/pos.ts`, `lib/pos.ts` | Square operations and transport. See "Square publication" below. |
| `lib/commands/taproom.ts` | Keg pools and events, taproom counts, tap intervals. See "Taproom counts and Square sales" below. |
| `lib/commands/production.ts` | Recipe, batch, vessel, cellar and fermentation operations. A brew turn records actual ingredients or marks them pending, which consumes no stock until `correct_brew_record` reconciles it. Batch completion commits one database-owned formula and accepts no caller amount or classification. |
| `lib/commands/compliance.ts`, `lib/compliance-period.ts` | Compliance registry, lot trace, generated and immutable filed reports, loss review, and reporting periods as URL keys. Loss reattribution allocates one exact part of a generic loss (from completion, a transfer or a tank's remaining beer) through a frozen append-only signed pair. Removal totals include it once; the cellar breakdown only explains them. Direct cellar Taproom volume files under its frozen Taproom tax treatment (#816). |
| `lib/ttb/colas.ts` | TTB's public COLA registry client; it bundles TTB's missing intermediate certificate. An attachment URL cannot render without the TTB session, so an image read opens a fresh one, verifies approval, permit and attachment, and returns bounded bytes. A saved label is then served from MGR's copy; a buyer only ever gets that copy. |
| `lib/commands/all.ts` | The one side-effecting import that registers every command module. |
| `app/api/command/route.ts` | The single HTTP entry point. Dispatches to the registry. |
| `lib/commands/admission.ts` | The per-user request budget shared by `/api/command`, `/api/chat`, the MCP routes and the portal payment broker. It fails closed with 503. `get_cola_image` spends budget only on a cache miss. |
| `app/(portal)/portal/invoices/[id]/pay/route.ts` | Customer payment broker. It authorizes the customer's invoice before admission, reads the payment link from QuickBooks at click time, and redirects to the allowlisted URL. The link is a bearer link: never store it or show it in the portal. The form uses `rel="noopener"`, not `noreferrer`, to keep a verifiable Origin; the Next header rule keeps `Referrer-Policy: no-referrer` before the external redirect. An unavailable link returns `payment=unavailable`. Redirects use `APP_URL`, never request Host. |
| `lib/commands/client.ts`, `use-command-form.ts` | How the UI calls commands. |
| `lib/commands/recovery.ts` | Saved requests that got no answer. `RECORD_FIELD` names the input field that identifies the one record a command acts on, so a lost answer holds up only that record. Add such a command there, never with an id the person picks in the form. A caller's `target` (a price cell, a menu item) overrides it. |
| `lib/supabase/server.ts` | RLS-bound client for request paths. |
| `lib/supabase/admin.ts` | Service-role client. Import restricted by eslint; rule 4 lists every caller and what it may do. |
| `lib/commands/context.ts`, `lib/auth/request-context.ts` | `buildContext`: verified identity, brewery membership, and `ctx.agent` with its live-session check. The membership lookups are request-scoped and shared by layouts and commands. |
| `lib/brewery.ts`, `lib/brewery-provider.tsx`, `lib/portal.ts` | Which brewery or customer account the session acts as. The provider lives in `lib` because `lib` never imports from `app/` (`tests/boundary.test.ts`). |
| `proxy.ts`, `app/(auth)/` | Session refresh and login. Customer-only accounts land on `/portal`. An account with neither membership, or a staff account that opens the portal, goes to `/no-membership`. A form's server action in `app/(auth)/` is wrapped in `formAction` (`lib/auth/action-failure.ts`), so its failure stays on screen. |
| `app/(app)/<area>/`, `app/(portal)/` | Staff and customer pages and forms. Thin: read via queries, mutate via commands. |
| `scripts/release-cutover.ts`, `scripts/vercel-build.sh` | The gate before a Production migration push. It refuses an incompatible upgrade without the owner's maintenance record (`docs/operations/release-checklist.md`). |
| `lib/postgres-config.ts` | TLS settings for a direct Postgres connection, shared by chat state and the release gate. |
| `lib/auth/invite-cookie.ts` | Carries an emailed invitation's one-time code to the **Accept invitation** button. No GET route may spend the code. |
| `lib/mgr/page-scroll.ts` | Where a page stands in the shell: top on a new page, the saved place on Back. No list or page keeps its own scroll position. |
| `lib/env/{public,server,server-parser}.ts` | Runtime configuration. `public` holds the only Supabase values allowed in browser bundles. `readAppUrl` is the public origin for links and OAuth redirects, never taken from a request Host. |
| `lib/order-form-rules.ts` | Whether the New Order form can be submitted, mirroring `create_order`'s input schema. Only wholly blank spare rows are omitted. |
| `lib/portal-cart.ts` | Which command saves the portal cart. The unsaved new cart is kept in localStorage for 7 days per buyer, customer account and brewery (#710). Each saved draft has its own entry there: its unsaved edits, then the beer its orders have not sent yet (#2871). Exact-request recovery is in sessionStorage; a split draft's unanswered order is kept in its entry too. |
| `lib/mgr/pallet-fit.ts` | Advisory pallet packing hints on Shop, Review order and the staff Order page; nothing enforces them. |
| `lib/keg-deposits.ts` | Joins keg and deposit balances per customer, pool and size. It flags a mismatch only once a deposit was refunded and kegs on deposit differ from kegs out plus kegs lost at that customer. The deposit refund and the Returned shell event stay separate records; `return_shipment` can write both atomically. |
| `components/mgr/views/`, `lib/mgr/*-view.ts` | Live presentation and pure payload adapters. Pages load authorized data. Forms own editing, routing and request recovery. Views receive actual options, actions and links, not sample alternatives. Test inputs belong under `tests/`. |
| `lib/mgr/page-query.ts` | Page reads for staff: checks the registry's role permission before reading and redirects a denied deep link to the No access screen. Authorization itself stays in the registry and RPC. |
| `lib/mgr/not-found.ts` | `orNotFound()`: an unknown or malformed id renders `not-found.tsx`, not the generic error boundary. |
| `lib/email/` | Buyer order confirmations and the weekly release digest (`docs/plans/release-pool-and-ceilings.md`), which share the same delivery rows. The confirmation transaction snapshots recipients and order facts; the job sends that frozen request within Resend's deduplication window. |
| `lib/chat/` | Provider-neutral chat contracts, Chat SDK state, Slack adapter and renderer, OAuth and staff linking, and `jobs.ts`, the rule-4 owner. It never executes domain commands or impersonates staff. |
| `lib/commands/chat.ts`, `lib/commands/today.ts` | Staff chat linking and notification settings; the role-filtered Today projection. |
| `app/(app)/settings/chat/` | Connection settings, health, linked people, personal preferences, and a read-only link identity preview followed by explicit consent. |
| `lib/composer/` | The Composer's `record_movement` proposal (`state.ts`) and the offline outbox. A malformed proposal returns an operator error and never reaches the commit button. |
| `lib/commands/movement-input.ts` | The `record_movement` input schema. It registers no command, so the client-side Composer can import it. |
| `lib/time-window.ts`, `lib/volume.ts` | A stored `hh:mm` window (may wrap midnight) and a stored barrel figure as a brewer reads them. Storage and TTB stay bbl. |
| `lib/uuid.ts`, `lib/mgr/quantity-input.ts` | Client-safe UUID guard; numeric notation and storage limits shared by commands and forms. |
| `lib/hash.ts` | `sha256` digests and `oauthState`, the OAuth secret QuickBooks, Square and Slack starts share. Only its hash is stored. Retrying a pending start rotates the digest without extending expiry, so only the latest URL works. |
| `lib/mgr/money.ts` | Cents as text and back. Purchase prices keep up to four decimals of a cent. Eslint rejects a local `(cents / 100).toFixed(2)`; `lib/qbo.ts` is exempt because its string is a wire value. |
| `lib/mgr/labels.ts`, `lib/mgr/tax-treatments.ts`, `lib/mgr/enums.ts` | Stored enum labels and option arrays, imported by forms and by zod validation alike (`tests/boundary.test.ts`). |
| `lib/mgr/roles.ts` | Role-set predicates. Staff permissions and navigation are the union of the held roles. |
| `components/ui/` | shadcn primitives. Don't hand-edit; re-add with the shadcn CLI. Several files carry deliberate local changes, so after a re-add run `git diff components/ui` and put them back. Build every new part on Base UI, never Radix (owner, 2026-12-25). How to add one, and the move of the older Radix parts: `.agents/superpowers/plans/2026-09-11-base-ui-progressive-migration.md`. |
| `app/shadcn.css` | The base styles `components/ui/` relies on, copied unchanged from the shadcn package; its header says which version and when to copy it again. |
| `components/mgr/` | Product composites over `components/ui`: `app-shell.tsx` is the one staff and portal shell, `command-form.tsx` is every mutation form's surface (Sheet on phone, Dialog on desk), and `e.tsx` is the `E.*` vocabulary. |
| `lib/mgr/nav.ts` | Navigation manifests, role filtering, active-tab resolution and browser-tab titles. |
| `app/globals.css`, `app/layout.tsx` | Design tokens, fonts, coarse-pointer target sizes and the inline theme boot script. |
| `tests/` | Proof. Database suites run against the real local Supabase stack. |
| `content/docs/{index,how-mgr-works,staff-guide,portal-guide}.mdx` | Customer documentation, served at `/docs` by `app/(docs)/docs`. Customer language only: never implementation phases or internals. `lib/mgr/doc-icons.ts` is the one icon map it may use. |
| `content/docs/api/`, `lib/mgr/api-operations.ts`, `lib/mgr/api-schema.ts`, `lib/mgr/api-errors.ts` | The HTTP API reference. `bun run docs:api` writes the blocks between markers from the command registry; never hand-write them. |
| `lib/mgr/field-vocabulary.ts` | What each operation input field means to an outside agent, keyed by field name. A name with more than one meaning stays out and uses `.describe()` on its schema. |
| `lib/mgr/record-labels.ts`, `lib/mgr/proposal-labels.ts` | How to read a record's name, and an approval card built from it. A card names a SKU by its brand's current name; search uses its saved name. An id with no name shows as an unrecognised record with a warning. A command that replaces a whole list is declared in `LINES_REPLACED`, so the card lists what approving drops; add a new one there. |
| `.agents/agents/`, `.github/workflows/{dreaming,documentation-agent,http-api-agent,documentation-health}.yml` | The agents that maintain these docs, the guides and the API reference. `docs/operations/documentation-agent.md` is the runbook. |
| `.github/workflows/doc-agent-watch.yml`, `scripts/doc-agent-watch.ts` | Opens one issue per problem when Dreaming, the documentation agent, the HTTP API agent or `hosted jobs` fails, when no `dream:` commit lands on dev for 3 days, or when a Production deploy fails or `$MGR_URL/login` does not serve. The script keeps one issue per documentation workflow and failed stage, and closes it only when a later run checked that stage. |
| `app/icon.svg`, `lib/mgr-icon.ts`, `components/mgr-icon.tsx` | The MGR mark: favicon, path and in-app component. `docs/brand/mgr-github-app-icon.png` is a raster of the same path for the GitHub App. |

### Square publication

- Catalog publication owns one durable Square parent item per brand, premise and
  menu group. Poured formats are its variations.
- A location publish freezes its complete sorted brand manifest and reserves every
  child attempt before the first provider write. It takes the same per-brand locks
  as publishing one item, and includes prior-owned brands that now need retirement.
- Each attempt freezes its exact request body, idempotency key, source variations,
  expected provider versions, credential generation, catalog generation, and the owned
  or adopted identity.
- A sales mapping never grants write ownership or supplies a provider identity. An
  existing Square object becomes writable only through durable MGR ownership, or an
  explicit adoption verified against an observed mapped variation. Adopting a format
  that already has an owner must name that same variation, or it fails before an
  attempt is recorded.
- An unknown outcome replays the frozen body, and a menu replay covers only its saved
  manifest. A known version conflict needs a new snapshot of the current object. A
  missing or malformed owned object rejects its attempt. Only a confirmed missing
  parent releases its current ownership link; sales retain their mappings and
  publication history. Missing variations are recreated only when offered.
- A definitive child rejection records every child outcome, so corrected work can
  start. An uncertain child keeps the manifest recoverable.
- The catalog generation advances with a successful snapshot commit. A newer catalog
  or credential generation supersedes unresolved publication. Publication is refused
  while a newer catalog fetch is unfinished.
- A reconnect settles unresolved catalog work before it installs the new
  credential. Switching to a different seller also clears current publication
  ownership and keeps the event history.
- The publication lease admits a current Admin or Warehouse only, for its own
  durable attempt. If Square rejects the authorization, current-generation work is
  settled. Losing the role settles that person's unfinished work as
  `role_changed`, so another current Admin or Warehouse member can start corrected
  work. The original audit stays.

### Taproom counts and Square sales

- A count names explicit buckets and is durable. It covers the bin marked
  `bins.for_taproom`, or every bin at the location when none is marked.
- Tap intervals freeze nominal size and keep guest beer separate from own SKUs.
  Opening an own keg moves one into the taproom bin when that bin has no spare
  (`private.stock_tapped_keg`). Closing one at Empty posts one taproom depletion
  (`private.remove_kicked_keg`). Both take the keg `private.spare_keg` picks: one
  that no tap, order or transfer holds. Nothing else about an interval writes
  inventory.
- `tapped_stock` counts our own kegs on tap. `atp` and `portal_availability` both
  subtract it.
- Brand variance compares the sold depletion frozen by a count with immutable
  `pos_sale_expectations`. Destruction is reported separately.
- The draft projection reads expected consumption from the latest durable count
  through its server as-of. It posts no inventory and allocates no lots.
- Variance and the projection both reuse `private.taproom_pos_allocations`. `pos_sales_coverage` records which
  source and location windows were observed.
- `private.reconcile_pos_sale` owns the first serving interpretation of raw order
  facts. Sale recording and the two Square mapping commands call it; no application or
  service role may execute it.

## Changing a workflow

Start at the route. A page reads authorized data and hands it to the form. The form
owns input state, submission, navigation and recovery; a saved draft survives a
failed send (`app/(app)/purchase-orders/new-po-form.tsx`). Entries that must also
survive a reload build on `lib/mgr/order-draft.ts` or `lib/mgr/ship-draft.ts` and
`components/mgr/draft-notice.tsx`. If the form compares them with what the page
read, wrap it in `components/mgr/kept-entries.tsx`: after Back the page can be an
old copy, so the wrapper reads it again before the form restores. The view renders the
actual options, values and actions. Put calculations shared between callers in the
domain model, and stock changes in transactional commands. Test the result or
failure at its owner, with small typed inputs, not a parallel UI.

A command that replaces a whole record can undo a coworker's change when it comes from a
page opened earlier. Such a command takes what the page read (`expected`, `expectedLines`
or `expectedVersion`), and its function compares that with the locked row through
`private.refuse_outdated_save`, which refuses with a 409 and one wording. The older exception
is `adjust_order_lines`: it takes `expectedLines` but makes its own comparison and has its own
message. Add a new input to the request hash only when it is sent, so completed requests still
replay.

A view slot left `undefined` draws the view's default; `null` draws nothing. A slot never
replaces the whole drawing.

## Choosing a screen control

Look here before writing markup for a staff or portal screen. `E` is
`components/mgr/e.tsx`; bare names are in `components/mgr/` or its `views/`.
If nothing fits, say what you checked before adding a control.

| You need | Use | Not |
| --- | --- | --- |
| Page title with a create button | `E.hd(title, action)`; `E.back(parent, title, action, href)` when the page has a parent | A hand-written `<h1>` or a size override |
| Section heading | `E.group` (16px) for a page section, `E.ttl` (14px muted) for a list or field group | A raw `<h2>` with its own size |
| List of records to compare and sort | `RecordTable` | `E.row` with facts joined into one string |
| List of tasks to act on, in the query's order | `QueueTable` | `RecordTable` |
| Search, sort or filter above a list | `ListControls`; `ScopePick` for a filter alone | Client state, or filtering in the page |
| A document's read-only facts | `FactsGrid`; `E.fld` for one label and value | A two-column table |
| Link row to another page | `E.nav` | `E.row` wrapped in a link |
| Create or edit form | `CommandForm`, opened by `sheetTrigger` (ghost Edit on a row, Add beside the list) | A new Sheet or Dialog |
| Lines on a create form | Flat fields in a `section` named by `aria-label` (`new-po.tsx`) | Cards, separators, visible line numbers or a Draft badge, which review removed from New PO (#1267) |
| Several inputs for each record in a list | One `E.row` per record with the inputs in its `foot` (`packaging-materials.tsx`) | A bordered card per record. The owner picked rows for Close packaging run on 2026-12-16 (#2110) |
| Form's save button | `E.submit(label, { submitting, reason })`, with `submitReason` (`lib/mgr/submit-reason.ts`) for the "Still needed" text | A disabled button with no reason |
| Verb that cannot be undone | `IrreversibleSubmit`; its form takes `onKeyDown={stopEnterSubmit}`, so Enter in a box never posts it | A primary button |
| Button repeated on list rows | `E.verb(verb, name)`: the visible verb, then the row's name as hidden text | A bare verb that a screen reader cannot tell apart |
| Bar pinned to the bottom of a page or record sheet | `sticky` with `bottom-0` or `-bottom-4`, which `app/globals.css` matches to keep the focused control clear | Another pinning style |
| Delete, remove, disconnect | `ConfirmDeleteControl` | A destructive button that runs on one tap |
| Pick one from a list | `E.pick`; `E.searchPick` when the list is long | A native select |
| Search results grouped by kind | `Palette` | A second command list |
| Pick one of a few, or several | `E.chips`, `E.picks` | A hand-built `ToggleGroup` |
| Setting that is on or off | `E.row` with `E.sw` | A checkbox or Yes/No chips |
| Text, date or number field | `E.edit(label, value, type)`; `Qty` for a quantity with a unit, `VolumeField`, `TimeWindowField` | `Input` with its own label |
| Document or record state | `E.status(label, tone)` | A coloured word |
| Icon | `Icon` (`icon.tsx`), or a QuickBooks, Square or Slack mark from `brand-icons.tsx`; `docs/plans/hugeicons.md` says where icons go and how to find a name | The Hugeicons package component directly, or Lucide where that plan does not allow it |
| Nothing to show yet | `E.blank` for a whole list, `E.polite` for one empty section | An alert box |
| What a page, section or field means | `E.help` beside a title or heading; the `help` option on `E.edit`, `E.pick`, `E.picks`, `E.searchPick` and `E.fld` | A standing paragraph |
| Caution or consequence of an action | `E.note` (amber), `E.info` (blue), or the field's own `note` option; one visible sentence | `E.help`, which hides it |
| Date, money, volume, document number | `lib/date-format.ts`, `lib/mgr/money.ts`, `lib/volume.ts`, `lib/mgr/doc-no.ts` | Local formatting |

## Iron rules

Each rule names what enforces it. If a rule is only enforced by prose, that is
a gap to close, not a convention to trust.

1. **Every domain operation is a command.** All public-schema mutations and
   queries go through `lib/commands/registry.ts` and the single endpoint
   `app/api/command/route.ts` (cookie session or Bearer access token). No route
   handler or page contains inline business logic. There is no resource REST API
   and no API-key table: a new operation is a registered command, not a new route.
   - A handler signals a user-facing failure by throwing `CommandError`. Anything
     else surfaces as a generic 500, with the real error logged server-side.
   - An agent's OAuth token is Bearer only and runs queries only, through
     `/api/command` or `app/api/mcp/route.ts`, unless a query sets `agentHidden`.
     A role limits database reads only, so a query that reaches a provider or a
     credential must set it; `tests/agent-hidden.test.ts` fails otherwise.
   - Supabase Auth session primitives (sign-up, sign-in/out, magic-link exchange,
     password reset/update, session refresh) are the sole non-domain exception.
     They never authorize direct public-schema access.
   - Provisioning a brewery is domain work. `provision_brewery` uses the registry's
     authenticated pre-tenant context, never a fake `breweryId` or an RLS bypass.
   - AI write tools only propose registered commands. A person must confirm before
     execution.

   *Enforced by:* `tests/registry.test.ts` (validation and role checks);
   structure by review.
2. **`inventory_movements` is append-only.** `UPDATE`/`DELETE` are revoked at
   the database for `authenticated`/`anon`. A correction appends new rows through
   a declared compensating command; there is no generic Undo. A compensation is
   available only when the schema can link it structurally to the original and
   downstream reports preserve the original classification. Compound writes own
   their compensation: a shipped order is corrected through the
   return/credit-memo command, never by reversing one movement.
   `bbl` is computed by trigger from `qty * formats.bbl_per_unit`; callers never
   supply it. *Enforced by:* grants and trigger in `supabase/migrations/`,
   proven by `tests/rls-ledger.test.ts`.
3. **Every tenant table carries `brewery_id` with RLS.** Access derives from
   `brewery_users` / `customer_users` through the membership helpers. Staff
   membership stores a nonempty canonical role array; authorization uses overlap
   with explicitly allowed roles, not a primary role. Cross-tenant FKs are
   composite, so a row can't reference another brewery's data.
   - **Staff policies** use `brewery_id in (select my_staff_brewery_ids(array[...]))`.
     Customer, order, invoice, price and compliance reads admit only the roles of
     the commands that read them; a brewer gets none of them (#770). No policy calls
     a SECURITY DEFINER helper such as `is_staff_of` per row: it cannot be inlined,
     so it runs once per other brewery's row (#1102, #1198). Taproom access is the
     `taproom` role in that array, plus the taproom-location filter on `locations`,
     `bins` and `taproom_pars`.
   - **Buyers never read a base table that staff share.** Staff and customers share
     one table grant, so there is no customer SELECT policy on `breweries`,
     `invoices`, `order_events`, `shipments`, `deliveries` (#754), `orders`,
     `order_lines`, `order_deposit_lines`, `skus` (#788), `customers`, `brands`,
     `formats`, `channel_prices` (#793) or `invoice_questions` (#2865). Buyers read the
     `portal_*` projections, which omit QuickBooks bookkeeping, write-off attribution, event payloads, staff
     ids, `ttb_registry_no` and `settings`. Deliveries have no portal projection.
     `sku_prices` returns no customer rows, because it is `security_invoker` over
     `skus`. Membership discovery uses `portal_customers` too, not a base-table embed.
   - **A definer projection is never inlined**, so a filter on its view runs after
     every caller row is built. A single-row read passes an id to the rows function
     instead (`portal_order_rows(p_order)`).
   - **An outside agent's token** is an ordinary `authenticated` JWT with a
     `client_id` claim, so the guards are in the database.
     `private.request_scope_allows` hides a brewery with `agents_enabled` off or a
     revoked session. `private.refuse_agent_token` stops it committing.
     `private.agent_access_token_hook` gives the token a session id that does not
     exist, so Supabase Auth refuses it on `/auth/v1/user`; without that hook an
     agent could set the person's password. A new write outside
     `private.command_requests` needs the trigger too, and a new read that skips the
     scope check needs one of its own.
   - **QuickBooks customers.** A unique index links each QuickBooks customer to at
     most one MGR customer within a brewery and realm; legacy rows with a NULL realm
     sit outside that rule.
   - **`on_hand`** aggregates the RLS-bound ledger directly, so brewery, SKU and
     location predicates push below aggregation (#1643). Only taproom-only
     memberships use `taproom_on_hand_rows`, which exposes taproom quantities without
     raw history. A mixed-role member uses the staff branch, once.
     `keg_bin_on_hand_rows` resolves memberships once per query (#756).
   - **Taproom reads no orders or stock transfers.** `taproom_on_order` gives it one
     quantity per SKU and taproom, the same figure as **On order** in Replenishment
     (#2525).

   *Enforced by:* RLS policies in migrations, proven by `tests/rls-tenancy.test.ts`,
   `tests/rls-portal-columns.test.ts`, `tests/rls-portal-order-columns.test.ts`,
   `tests/staff-roles-schema.test.ts` and `tests/rls-taproom.test.ts` (each table's
   command role list). `tests/schema-rules.test.ts` reads `pg_catalog` to assert RLS
   on every table, `security_invoker` on every view, `search_path` on every function,
   and an `RLS-EXCEPTION:` comment on any permissive policy.
   `tests/agent-access.test.ts` covers agent tokens, including a reviewed list of
   volatile functions with no ledger claim.
4. **`createAdminClient()` is restricted to these nine files.** Each may call only
   the service-only RPCs its row describes. *Enforced by:* `no-restricted-imports`
   in `eslint.config.mjs`, run in CI. Which RPCs are service-only is pinned by
   `tests/rls-taproom.test.ts`.

   | File | What it may do |
   | --- | --- |
   | `lib/supabase/integration-tokens.ts` | The sole credential path. Each operation admits only its named roles, proves the connection is visible through `ctx.db`, then passes the verified actor to an RPC that rechecks membership and role in the same token statement. Integration modules must use it; they never get a service client. It also holds each brewery's write-only TypeSafe key and the count of what each suggestion answered. |
   | `lib/supabase/invites.ts` | Send the Auth invitation between an RLS-bound claim and completion, each of which rechecks the actor and role. A private trigger binds the Auth identity; no client-supplied user id can create membership. |
   | `lib/supabase/provision.ts` | Call `provision_brewery` (#467), after `lib/commands/tenancy.ts` has refused a dedicated deployment (`MGR_DEDICATED=1`, which the database cannot read). It passes the session-verified actor; the RPC rechecks that the account exists. |
   | `lib/supabase/public-menu.ts` | Call `get_published_pos_menu`, which takes an opaque public id and returns only location name, safe labels, prices, serving sizes and availability of rows published to the website. Never tenant or provider ids. |
   | `lib/supabase/cola-label-images.ts` | Call `store_cola_label_image`, after the command admitted the caller and TTB returned the permit-checked label. It keeps only labels saved on an approved COLA and never replaces a stored copy. No client supplies the bytes. |
   | `lib/auth/masquerade.ts` | Call `start_masquerade`. The database rechecks the operator and live Auth session. The PostgREST pre-request hook applies the target identity for one transaction. No target Auth token is issued. |
   | `lib/chat/jobs.ts` | Serve chat webhooks, the Slack assistant and scheduled jobs, where no user exists. Integration state only: never `from("chat_installations")`, never a domain command, never a minted user token. |
   | `lib/email/jobs.ts` | Lease and finish frozen deliveries, add the site's address to confirmations not yet attempted, queue the digest and count what is undelivered. An outcome needs the current lease token. The database, never the job, picks the recipient and checks membership. It hands its client to `lib/email/digest.ts`. |
   | `lib/retention/jobs.ts` | Prune command requests and agent history, and read the agent friction report. |

   - **Portal quote tax refresh.** Reads and new leases require an unexpired pending
     quote, customer membership and the original connected company. The holder of a
     refresh may still store rotated credentials, or mark recovery, after the quote
     expires, using its random lease and the immutable quote identity.
   - **Chat.** Never grant `activate_chat_installation` or `find_chat_oauth_intent` to
     `authenticated`. Never trust a caller's `token_store_key`: activation always
     stores `slack:installation:<team id>`. Callback receipts, deliveries and action
     intents are not pruned automatically; call `prune_chat_integration_logs` before
     hosted traffic (v1 90-day log prune). No scheduler is wired for the chat scan,
     delivery or cleanup jobs.
5. **Every mutation is one idempotent Postgres transaction.**
   Application roles have no direct table DML. A write handler calls one
   explicitly granted `security definer` RPC (`ctx.db.rpc(...)`) with
   `search_path = ''`. It asserts `auth.uid()`-derived tenant and role access, claims
   the actor and request ID against the canonical payload, performs all dependent
   writes, and stores the result before commit. An identical replay returns that
   result; a changed command, brewery or payload conflicts. MGR v1 learned this
   after real data loss (`.agents/superpowers/specs/2026-08-31-mgr-v1-review.md`).

   The exemptions each say so with an `// atomic-exempt:` comment: independent CSV
   rows, the durable Auth invitation workflow, and deleting the Slack credential
   after a disconnect. *Enforced by:* `tests/data-api-boundary.test.ts`,
   `tests/command-idempotency.test.ts`, `tests/schema-rules.test.ts`, and
   `tests/write-atomicity.test.ts`.

## Pre-implementation gates

- **A page asks the query for the rows it wants.** The filter is an input on the
  registered query and Postgres applies it (`list_locations` takes `use`). Narrowing
  in the page spends the row cap on rows the caller discards, and copies the domain
  rule into every page that asks. A predicate repeated across pages means the query
  is missing an input, not that the pages need a shared helper. When one column
  becomes many (a `kind` that becomes a set of `uses`), change the question the query
  answers. The exception is a page that needs the whole list anyway, such as
  `/settings`: derive the subset from the list you fetched.
- **Idempotent commands do not by themselves enable offline or AI writes.** A stable
  `requestId` permits transport retries (rule 5). The outbox and the composer also
  need a registry-owned preview or version contract and explicit eligibility.
- **Ask MGR writes require a registry-owned preview.** The language layer emits only
  a candidate command name and input. The hidden `preview_command` canonicalizes it
  and issues a version token; commit revalidates and rejects stale state. Only
  `record_movement` has a preview; any other command needs its own before Ask MGR can
  propose it. Only fermentation readings use the offline outbox
  (`lib/composer/outbox.ts`). The contract is
  `.agents/superpowers/specs/2026-09-07-mgr-ai-chat-design.md`; the transport is
  `.agents/superpowers/plans/2026-09-11-composer-ai-sdk.md`.
- **Outside agents submit proposals for human approval.** MCP's `propose_command`
  accepts tenant commands allowed by `canRun` and `isProposable`, never one marked
  `agentHidden`. No preview hook is required. Approval rechecks eligibility and runs
  the command on the reviewer's session. See `docs/plans/agent-access.md` (Q4).
- **Inventory correction needs durable identity.** An exact reversal of a hand-entered
  adjustment or removal, or of a kicked keg, links through unique same-tenant
  `compensates_id`; the trigger
  preserves the original bucket, classification and frozen BBL. `source_movement_id`
  is shipped-return provenance only. A taproom count persists its header and explicit
  bin/SKU/lot lines, including zero variance. It rejects stale revisions and incomplete
  buckets. An excess leaves stock unchanged and saves the physical quantity for
  Warehouse on Today. A shortage posts exact-bucket depletion, or destruction
  when marked Destroyed. Admin may correct the latest uncorrected count
  once, up or down, with linked signed movements that preserve the root, its
  classification, observation time and baseline.
  Batch completion links any exact automatic generic-loss root from
  `batches.completion_adjustment_id`, excludes that nonphysical row from vessel
  volume, and validates the reciprocal same-tenant graph at commit. See the
  accepted Program 12 completion and correction spec.
- **Auth invitations use a durable external-write workflow.** One canonical
  command request claims a private invitation. Auth's first `invited_at` write
  binds its user id in that same transaction, using an invitation token and
  matching email; mutable user metadata alone cannot create membership. Completion
  locks the invitation, creates membership and marks it complete atomically.
  - A completed replay returns the original user id and never restores revoked
    access. A new invitation does.
  - An unfinished request blocks its email only within its own brewery; a failed one
    never blocks a new one. A `pending_auth` row older than 15 minutes for that email
    is marked failed before the next claim, so a crash cannot block it forever (#580).
  - An existing Auth account gets a pending-consent invitation. The signed-in
    recipient accepts it; acceptance rechecks expiry, confirmed email and the
    inviter's current authority.
  - Never delete or change an existing Auth account to undo a failed invitation. A
    retry resumes the saved request.
  - Team, first-run and customer detail keep frozen input and request identity across
    reloads in the same browser tab, scoped to the original actor and tenant.
- **The CSV exemption stops between logical rows.** `import_csv` may continue after
  one independent row fails, but dependent writes inside a logical row still need one
  Postgres function. `begin_csv_import` binds the batch manifest to its request, and
  `import_csv_row` commits each row with its durable committed or blocked outcome.
  An exact rerun returns the original results; a corrected batch contains only blocked
  rows. *Enforced by:* `tests/commands-import.test.ts`.

## Schema conventions

Append-only ledgers over mutable counters; triggers for derived values;
no status columns that won't be kept accurate. Full rationale:
`.agents/superpowers/specs/2026-08-31-mgr-schema-decisions.md`.

- RLS predicates are index-backed: every table whose policy filters on `brewery_id`
  has an index whose first column is `brewery_id` (a unique constraint or query index
  leading with it counts).
- Policies call `(select auth.uid())`, never bare `auth.uid()`, so the lookup runs
  once per statement instead of once per row.
- `movements_onhand_idx` and `allocations_open_idx` carry `include (qty)`, so
  `portal_availability`'s per-brewery sums can be index-only scans. The cost: on
  `allocations`, a qty update on an open row is no longer a HOT update.
- No two indexes on one table may share the same keys, whatever their `include`
  (#794). Widen an existing index with `include` instead.

*Enforced by:* `tests/schema-rls-indexes.test.ts`, which also explains
`portal_availability` and expects both index-only scans.

A function that writes stock takes its locks in this order. Two functions that
disagree deadlock, and one person's save is refused (#2822).

1. The ledgers, through `private.lock_ledger`: `inventory_movements`, then
   `material_movements`, then `keg_events`. Skip the ones it does not write.
2. The document number. Inserting a numbered document, such as an invoice or a
   packaging run, locks that brewery's `brewery_counters` row until commit.

A function that changes an existing order locks that order before any record the
order names. Placing a portal order (`portal_submit_quote`) then locks, in this
order: customer, ship-to, brewery, QuickBooks connection, sale channel, source
location, SKUs, brands, formats, prices, keg pools, batches, releases. Rows of
one table go by id (#2798).

Lock a record that others only refer to with `for no key update`, not
`for update`. Both stop an edit, a delete and a second buyer. Only `for update`
also stops every insert that names the record, and every delete that checks
whether the record is in use. That wait causes deadlocks.
An update of several rows locks them in no fixed sequence, so lock them by id
first.

A function that cannot lock beers and packages in that order first takes the
brewery `for share`, which waits for a portal order being placed. Matching
Square sales and raising an order line do this. So does `update_sku`: it locks
the brand before the SKU so concurrent package edits cannot exceed the brand's
total share limit (#2927).
Ask MGR stock approvals also take this lock: they must lock a case before
reading its component packs, even when checkout locks the packs first (#2929).
A beer or format rename also renames its SKUs. It takes those rows `NOWAIT` and
is refused, so it never waits for an order (#2891).

*Enforced by:* `tests/return-ship-deadlock.test.ts` for a return against a
shipment, `tests/portal-submit-locks.test.ts` for placing a portal order, and
`tests/portal-adjust-deadlock.test.ts` for raising an order line. Add a
concurrent-session test for each new pair.

## Working files

Agent-facing files and where each harness reads them.

- `.agents/MEMORY.md` (durable facts and decisions), `.agents/PROGRESS.md` (dated Done log) and `.agents/DRIFT.md` (contradictions in artifacts the dreaming agent cannot edit) are written by the dreaming PR. State the change in your PR description; edit them directly only in a dedicated docs PR.
- `.agents/codemaps/` — two maps of where things live: `architecture.md` and `data.md`. Nothing regenerates them. This file stays the owner of every rule; a map that disagrees with it is stale.
- `.agents/superpowers/{specs,plans}` — design specs and plans; `docs/superpowers` is a symlink to it (the superpowers skills write there).
- `.agents/agents/` — subagent definitions; `.claude/agents` is a symlink to it (Claude Code only reads `.claude/agents`).
- `.agents/skills/` — project-local reusable workflows; `.claude/skills` is a symlink to it. `.pi/prompts/` holds thin Pi aliases and Pi's own `simplify.md`.
- `.claude/settings.json` — shared Claude Code allowlist: the proof checks and plain `git fetch`, in exact forms. `AGENTS.md` "Working files" says what never to add.
- `scripts/worktree.sh <branch> [base]` — `README.md` "Worktrees" says what it does. `.agents/worktrees/` is gitignored. Turbopack rejects a node_modules symlink, so each worktree runs its own `bun install`.
- `scripts/land-pr.sh <pr> [--merge|--sync-only]` — how to run it and its exit codes are in `.agents/skills/land/SKILL.md`. It syncs `origin/dev`, regenerates the lock, API docs and database types, then runs tsc, lint, the PR's tests and every test naming a SQL function its migrations define. Before syncing it requires a passed `claude-review` job, which reads the checklist from `main` and fails unless the review posted a `## Code review` summary naming the PR's head commit. Bot PRs and PRs editing that workflow are exempt.
- `.agents/agents/dreaming.md` — prompt for the dreaming workflow, which curates the agent docs on a `dreaming/main` PR as `mgr[bot]`. A dream that changes only `MEMORY.md`, `PROGRESS.md`, `DRIFT.md` or `TODO.md` merges itself once CI passes; one that touches `AGENTS.md`, this file or an agent definition waits for a person. Merged PRs are its input; committed `.remember/today-*.md` digests, when present, are extra evidence.
