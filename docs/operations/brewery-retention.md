# Data retention and closing a brewery (#766)

The scheduled prune of old command records, and the admin scripts that export and close a brewery.

## Daily prune

`.github/workflows/hosted-jobs.yml` calls `POST /api/retention/jobs/prune` daily.
The bearer token is the secret `RETENTION_JOB_SECRET`, equal to the Vercel value.
It removes records older than 90 days:

- command replay records (`private.command_requests`), except unfinished ones and
  any that QuickBooks or Square sync history or portal quotes still reference;
- agent sessions, with their steps and notes, and agent proposals.

## QuickBooks connects that died mid-exchange (#1034)

The same call then reaps QuickBooks connects whose callback died after Intuit
issued tokens. An exchange older than ten minutes is marked for recovery. Its held
refresh token is revoked at Intuit and discarded.

- A token is discarded without revoking it when a stored connection uses that QuickBooks company.
- While a newer connect for the brewery is still in progress, the token waits for a later run.
- A failed revoke keeps the token for the next daily run. After seven days it is
  discarded unrevoked.
- The response reports `qboReap: { done, failed }`. One failed row never stops the
  others, but any failed row makes the response HTTP 500 with `ok: false`.
- Without the QuickBooks variables (`QBO_CLIENT_ID` and the rest) the reap is
  skipped and `qboReap` is `null`.

## Export and close

Closing a brewery and exporting its records are admin-run, with a direct
service-role `DATABASE_URL`:

- `bun scripts/brewery-lifecycle.ts export <breweryId> <dir>` writes one CSV per
  business table (integration and chat plumbing excluded) from one consistent snapshot.
- `bun scripts/brewery-lifecycle.ts close <breweryId>` ends every staff and buyer
  login, revokes open invitations and stamps `breweries.closed_at`. Disconnect
  QuickBooks, Square and Slack in Settings first; close refuses otherwise. No
  record is removed. Keep records for 3 years from the printed date; removing
  them after that is a manual step.
