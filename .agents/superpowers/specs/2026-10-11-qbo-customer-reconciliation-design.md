# QuickBooks customer reconciliation

Status: dropped by the owner, 2026-12-25. Do not build the rest. It was approved 2026-10-11,
and PR A (#829, 2026-10-12) shipped the storage and the QuickBooks client methods, which are
being removed separately. Refresh, matching, the screen, linking, sync and create on first
push were never built. **Portal login email readiness** below shipped and stays.

**Why:** a brewery may connect a QuickBooks company that already has customers. Today staff
link customers one at a time in **Fix mapping**. Duplicates are likely.

## Decisions

| Question | Decision |
| --- | --- |
| Which side owns a linked customer | MGR. MGR edits push to QuickBooks. QuickBooks edits are detected and flagged, never applied silently. |
| When a new MGR customer reaches QuickBooks | On first invoice push, after a duplicate check. |
| Contact fields | MGR stores billing email, phone, and billing address, and owns them. |
| Likely-match detection | Rules in Postgres (`pg_trgm`, `unaccent`), each suggestion with its reasons. |

- A person confirms every link. A suggestion never links itself. Mappings are exact IDs, and
  MGR never picks a record by name alone.
- Import from QuickBooks is per customer, not bulk. Real companies hold one-off and retail
  customers that do not belong in MGR.
- One QuickBooks customer links to at most one MGR customer, per realm (company).

## Built in PR A

- `20261012100000_qbo_customer_data.sql`: the contact and sync columns on `customers`,
  `qbo_customer_snapshots`, `qbo_customer_decisions`, and the unique index on realm and
  QuickBooks customer. Old mappings with no realm sit outside that index on purpose.
- `lib/qbo.ts`: `queryCustomers`, `createCustomer` and `updateCustomer`. Only
  `queryCustomers` has a caller, the mapping picker. Nothing writes snapshots or decisions.

Still open when it was dropped:

- Intuit's `requestid` is supported, but how long a replay is honored is not verified.
  Creating a customer safely on retry depends on it.
- How a sparse update clears a field is not settled.

`customers.qbo_sync_state` is `in_sync`, `pending` (an MGR edit waits to push),
`changed_in_qbo`, or `inactive_in_qbo`. It is null when unlinked. `qbo_sync_token` is
QuickBooks' version of the record at MGR's last write or accepted read.

MGR-owned fields are `name` (QuickBooks `DisplayName`), `billing_email`, `phone` and the
billing address. Drift and the field review compare exactly these.

Matching, the import list and drift read snapshots, never QuickBooks directly.

## Dropped design, never built

### Snapshot refresh

Runs on **Refresh from QuickBooks** and inside the existing invoice sync. The first refresh
for a realm reads everything. Later ones read changes since the newest `qbo_updated_at`.

After writing snapshots, for each linked customer:

- An inactive snapshot sets `inactive_in_qbo`.
- A snapshot whose `sync_token` differs from `customers.qbo_sync_token`, and whose MGR-owned
  fields differ from MGR, sets `changed_in_qbo`.

### Matching

One SQL function, `qbo_customer_match_candidates(p_brewery)`, compares each unlinked MGR
customer with each unlinked, active snapshot in the connected realm.

| Signal | Weight |
| --- | --- |
| Same email, lowercased | strong |
| Same phone, digits only, last 10 | strong |
| Same normalized name | strong |
| Name similarity (`pg_trgm`) ≥ 0.5 | medium, scaled by similarity |
| Same zip as the billing address or any ship-to | weak |

- Normalized name: unaccented, lowercased, no punctuation, no entity suffix (LLC, Inc, Co,
  Corp, Ltd), words sorted. The suffix list lives in one SQL function so tests pin it.
- Excluded: pairs and snapshots in `qbo_customer_decisions`, linked records on either side,
  and inactive snapshots.
- Each MGR customer gets its best candidate. Each snapshot goes to at most one MGR customer,
  the highest score.
- Each row returns its score, its matched signals and a band: `high` when email or phone
  matched, `medium` otherwise above the threshold.

### Reconciliation screen

**Settings → Accounting → Customer reconciliation**, Admin and Sales, with three lists:

1. **Likely matches.** Both records side by side, with reasons and band. **Link** opens the
   field review. **Not a match** records a decision. **Link all high-confidence** links only
   `high` rows, after a confirmation listing every pair, with the field review defaults.
2. **Only in QuickBooks.** **Import to MGR** creates the customer from the snapshot, with
   every MGR-owned field, and links it. **Ignore** records a decision.
3. **Only in MGR.** **Link to…** searches snapshots for a manual link.

**Fix mapping** keeps working and gains the snapshot search.

### Linking

The field review lists each MGR-owned field that differs, with **Keep MGR** or **Take
QuickBooks**. The default is Keep MGR, except that an empty MGR field defaults to Take
QuickBooks. On confirm, one command:

1. Rechecks that the realm is the connected one and the QuickBooks customer is still
   unlinked, because the snapshot may be stale.
2. Writes the link and the taken fields to MGR.
3. Sparse-updates QuickBooks with the kept MGR values and stores the returned sync token. If
   QuickBooks is unreachable, the link stands and the customer is `pending`.

### Sync after linking

- **MGR edit to a linked customer:** set `pending` and push a sparse update with the stored
  sync token. Success stores the new token and sets `in_sync`. A stale token sets
  `changed_in_qbo` and overwrites nothing. If QuickBooks is unreachable or needs
  reconnecting, it stays `pending`, and the next push or sync retries.
- **Changed in QuickBooks:** the customer shows a badge. The field review resolves it. Nothing
  resolves without a person.
- **Inactive or deleted in QuickBooks:** the customer shows a badge, the next invoice push is
  blocked with that reason, and nothing in MGR is deleted.

### Create on first invoice push

When an invoice push finds its customer unlinked:

1. Refresh snapshots.
2. If the customer has any candidate, or a snapshot has the same display name (QuickBooks
   requires unique display names), block the push with **Possible duplicate in QuickBooks**,
   linking to reconciliation.
3. Otherwise create the customer with a request ID derived from the invoice push request,
   link it, store the sync token, and continue the push.

### Errors

- Intuit 401 uses the existing refresh and recovery path.
- 429 and 5xx leave the work `pending` with the Intuit error code and request ID recorded.
- Validation errors, such as a duplicate name, show on the row with Intuit's message.
- A link made against a different realm is treated as unlinked. Reconnecting never reuses
  another company's IDs.

### Permissions

Admin and Sales reconcile, link, import, ignore and resolve drift. Warehouse cannot. The
portal never reads `qbo_*` columns, snapshots or decisions.

### Acceptance

- Database tests cover each signal, a rejected pair, ignored and inactive snapshots, the
  one-to-one rule, the link recheck, import and drift on refresh.
- In the sandbox: reconcile Test Company's sample customers, then push an invoice for an
  unlinked customer and confirm it is created once.

## Out of scope

- AI tiebreak on medium matches. It can use the same scores later.
- Products and items. Same pattern, its own spec after this ships.
- Merging two MGR customers into one.
- Linking without a person.

## Portal login email readiness (#651, shipped)

- The email source is the buyer's current portal login, by owner decision.
- A customer is ready when a current buyer login has an email. An invitation not yet accepted
  does not count. Several logins count as ready when any one has an email.
- `customers_missing_portal_email` (Admin, Sales) is the only test, for both the count in
  Accounting and the filtered Customers list. It returns no email address.
- Ready does not mean deliverable or sent.
- Staff fix it with **Invite portal user** and **Remove access**. MGR never changes a user's
  sign-in email.
- Invoices sent to QuickBooks use one portal login email as `BillEmail`, the first in
  alphabetical order. Nothing uses `customers.billing_email` yet.
