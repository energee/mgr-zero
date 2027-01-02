# Hosted configuration

## Git deployments

In Vercel **Settings → Environments → Production → Branch Tracking**, confirm
`main`. In GitHub, require a pull request and the `test` check on `main` and
`dev`. Vercel sees any push to `main` as a release, including a direct push.
Do not require a Vercel preview check to merge.

Select `test` from **GitHub Actions**, not an individual shard or another
publisher. The [CI workflow](../../.github/workflows/ci.yml) aggregates
quality, pure tests and all database shards into this one check.

To verify enforcement, run `gh api repos/{owner}/{repo}/rules/branches/dev`
and repeat for `main`. Both must include `pull_request` and a
`required_status_checks` rule for `test` from GitHub Actions (app `15368`).
On an open, non-draft PR targeting `dev`, run `gh pr checks <number> --required`
and `gh pr view <number> --json mergeStateStatus`. A failing required `test`
must block merging. A green run alone does not show that the check is required.

Keep GitHub's **Restrict updates** rule on `main` separate from the required
PR and CI rules. Only repository administrators may bypass the update
restriction, and only through a PR. Never give automation an administrator
token: GitHub cannot distinguish its requests from the administrator's.

1. **Integrate.** Start work branches from `origin/dev` and open PRs with
   `gh pr create --base dev`. Bots, Actions and `scripts/land-pr.sh` target
   `dev` only. `--merge` squashes the tested commit into `dev`. The
   [deployment rules](../../vercel.json) leave the last preview in place.
2. **Check changes on a local stack.** There is no Preview database and none will
   be recreated (owner, 2026-11-12, #1616). A Vercel Preview would first need its own
   credentials and a non-production database at the intended schema. Preview builds
   skip migrations.
3. **Open the release PR.** Run `gh pr create --base main --head dev`.
   On explicit user request, a local agent may open this PR and must stop there.
   Agents must never push to `main`, merge into it or enable auto-merge.
4. **Release manually as a human administrator.** Check the final SHA and
   follow the [release checklist](release-checklist.md).
   Merge with a merge commit and keep `dev` for the next batch. The production
   build runs migrations.

## Runtime and Auth settings

`vercel.json` pins functions to `iad1` (Virginia), next to the production
Supabase project `uogrvqmrbmolvtftotsf` in `us-east-1`. Recheck this pairing if the
database moves: sequential Auth and Data API requests otherwise pay cross-region latency.

`vercel env rm NAME preview` deletes the whole record when it also targets
Production. Add the environment-specific value first. (It removed four production
variables on 2026-09-18.)

The app reads only the names in `.env.example`. On 2026-09-18 Production also held
unused integration defaults: `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`,
`SUPABASE_JWT_SECRET` and `POSTGRES_*`. Remove them, but keep
`POSTGRES_URL_NON_POOLING`: `scripts/vercel-build.sh` needs it for migrations.

Every Production build first connects to that database to inspect migration
history, including routine releases after the maintenance cutover is complete.
Hosted Supabase uses its project CA. Keep `MGR_RELEASE_DATABASE_CA` set to the
project CA PEM in the Production build environment, and in the operator
environment used for cutover preparation. This is ongoing TLS configuration,
not an expiring cutover approval; do not remove it when the maintenance record
expires. `CHAT_STATE_DATABASE_CA` is separate and does not configure the build.
Certificate and hostname validation stay enabled. Never use
`NODE_TLS_REJECT_UNAUTHORIZED=0` or disable certificate verification.

Preview and local development builds do not run this production migration gate.
New projects without migration history need the owner bootstrap in the
[release checklist](release-checklist.md#fresh-project-bootstrap).

QuickBooks setup uses server-only `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`,
`QBO_REDIRECT_URI`, and `QBO_API_BASE`. The example API base is Intuit sandbox;
production must use `https://quickbooks.api.intuit.com`. The redirect must
exactly match the callback registered with Intuit. Before connecting Production,
follow the [start date steps](../plans/qbo-beer-sales.md#start-date-on-production-2027-01-01).

A QuickBooks token refresh interrupted after Intuit answered (crash, deploy, or
the 20-second token timeout) can leave a retired token stored. The next refresh
then marks the connection for recovery, and an Admin must reconnect. This is an
accepted risk (#1073).

`MGR_DEDICATED=1` hides the hosted-web **Create brewery** page and refuses brewery
creation (403) for every caller, web or API. The database function is service-role
only, so signed-in accounts cannot bypass the server through PostgREST (#467).
Omit it for the hosted web entry.

### Accounts and passwords

Accounts are invitation-only. Local Auth sets `enable_signup = false`; invites
(`inviteUserByEmail`) and admin-created accounts still work. Hosted Supabase Auth
keeps its own setting: turn off **Allow new users to sign up** there separately.

Hosted Auth requires the current password to change a password
(`security_update_password_require_current_password: true`, enabled 2026-10-26,
#1319). A direct `PUT /auth/v1/user` without `current_password` gets
`current_password_required` (400). A reset-link session and a first password set
while accepting an invitation do not need it. Leave
`security_update_password_require_reauthentication` off: that is the recent-login
nonce, not the same control.

Auth captcha was off on 2026-09-18, and no decision to turn it on is recorded.

### Email templates and links

Hosted Auth does not read `supabase/templates/`. Copy each file into its hosted
template by hand:

| File | Hosted setting |
| --- | --- |
| `invite.html` | `mailer_templates_invite_content` |
| `recovery.html` | `mailer_templates_recovery_content` |
| `magic_link.html` | `mailer_templates_magic_link_content` |

- The three share one layout. Only the copy between the `<!-- copy -->` markers differs.
- Each shows `{{ .SiteURL }}/email/mgr-mark.png` from `public/email/`, a PNG because
  mail clients do not render SVG. Deploy the app before copying a template that uses it.
- Do not use the stock invite template. Its `{{ .ConfirmationURL }}` signs the
  person in through a URL fragment the server never sees, so they land on `/login`
  instead of `/accept` and never set a password.
- The invite link only opens a page in MGR. Its code is used when the person selects
  **Accept invitation** there, so a mail scanner that opens every link cannot use it up
  (#2697). Until then the code waits in an HttpOnly cookie on `/accept`, so it is not in the
  page's address or in the telemetry and error logs that record addresses. The template and
  the hosted settings did not change for this.
- Keep the hosted Site URL free of a trailing slash: the invite template appends
  `/auth/confirm` to it. Both were set on 2026-11-23.
- Keep `{{ .ConfirmationURL }}` in `recovery.html`. The app exchanges its code with
  the secret kept in the browser that asked, so the link works only in that
  browser. A `token_hash` link would open anywhere, but Auth then records the
  session as `otp`, not `recovery` (checked on local Auth v2.199.0, 2026-12-24).
  `hasRecentRecovery` and the current-password rule above both need `recovery`, so
  the person would be asked for the password they forgot.
- Emailed links last 24 hours: `otp_expiry` in `supabase/config.toml` and
  `mailer_otp_exp` on hosted Auth are both 86400. The reset and sign-in emails state
  that limit, so change the setting and the wording together. At one hour, invites
  opened the next day had expired.

### Public origin and redirects

`APP_URL` is the one public origin. Passwordless and password-recovery emails use
it, never the incoming request's Origin. Slack links and portal payment redirects
use it too. The `/api/command` and `/api/chat` Origin check also accepts the origin
the request was sent to, so a Vercel preview host passes without an `APP_URL` of its own.

Hosted Auth's Site URL and redirect allowlist must use the approved exact origin
and `/auth/confirm` callback, without wildcard hosts or paths. Before a release,
inspect `site_url` and `uri_allow_list` through the read-only Management API, or run
`supabase config diff --remote=uogrvqmrbmolvtftotsf --output-format json`. A local
allowlist is not evidence of hosted configuration. Changing a hosted setting is
owner-authorized work.

The official address is `https://mgr-zero.vercel.app` (owner, 2026-12-26). `APP_URL`
and the hosted Site URL both use it. Auth accepts any path on the Site URL's own host,
so its callback needs no allowlist entry. The owner approved removing three wildcard
entries on 2026-12-25 (#1659). The allowlist now holds only
`https://mgr-zero-mgr8.vercel.app/` and `https://mgr-zero-mgr8.vercel.app/auth/confirm`,
an alias of the same deployment.

To change one hosted setting and leave the others alone, put only that property in a
`supabase/config.toml` in an empty folder. Preview with
`supabase config diff --remote=<ref> --workdir <folder>`, then run
`supabase config push` with the same flags. The preview lists properties the file does
not name as `remote-only`, and the push skips them.

To test an address without sending email, open
`https://<ref>.supabase.co/auth/v1/verify?token=x&type=recovery&redirect_to=<encoded URL>`.
Auth redirects to an allowed address, and to the Site URL otherwise. A change can take
up to a minute to apply.

Restart the local Supabase stack after changing its redirect allowlist.

## Browser security headers

`proxy.ts` creates a fresh script nonce for each HTML request and gives Next's
renderer and the browser the same CSP. Production allows no inline script without a
nonce and no `eval`; development permits `eval` for Next's debugger only.
`frame-ancestors 'self'` preserves same-origin documentation embeds. `next.config.ts`
sets the remaining headers.

- Public guides render per request, because a prerendered script nonce would be
  reused. They perform no session refresh.
- A document request gets a nonce even when an unknown URL ends in a static file
  suffix. The proxy skips browser script, style, image and font requests, and the
  exact search, command, image-optimizer and icon endpoints.
- The proxy does not override route-owned caching. The published menu feed keeps its
  public 200/304 cache policy.

After an owner-approved deployment, inspect `/login`, `/portal/login`, `/docs`,
and `/docs/integrations`. Confirm each document has a matching CSP and
script nonce, two loads use different nonces, inline scripts without a nonce
are blocked, and login, theme switching, docs search, and guide images still
work without CSP violations. Local proof does not establish hosted enforcement.
The owner controls this read-only hosted check.

## Integration failure diagnostics

QuickBooks, Square, and Slack OAuth failures show only generic browser errors.
The server logs `{ name, status, stage }`. `status` is the provider's HTTP status or
a local command status, or `null` when there is neither, as with a plain database
claim error. `stage` names the local operation, such as `oauth_config`,
`oauth_claim`, `oauth_exchange`, `oauth_verify_realm`, `oauth_store`, or
`invoice_sync_read_retry`.

| Search for | When |
| --- | --- |
| `qbo_oauth_failed`, `qbo_oauth_callback_failed` | A QuickBooks connection cannot finish |
| `square_oauth_failed`, `square_oauth_callback_failed` | A Square connection cannot finish |
| `slack_oauth_callback_failed` | A Slack connection cannot finish |
| `qbo_unavailable` | A QuickBooks call failed and its error was sanitized |
| `square_provider_failed`, `square_unavailable` | A Square transport or validation failure |
| `qbo_receipt_bill_failed`, `qbo_receipt_bill_failure_record_failed` | A receipt's bill failed, or recording that failure did |
| `portal_quote_tax_unauthorized`, `portal_quote_tax_failed` | A portal quote's tax lookup failed |

A callback can log both its specific failure and its final redirect failure.
Bill and quote-tax stages distinguish the initial read, credential refresh, retry,
and failure recording.

Messages, response bodies, stacks, callback URLs, OAuth codes and state, tokens,
and bearer payment links are not included. Do not add them to support logs.

## Invitation delivery diagnostics

Auth sends invitations through the hosted Supabase project's SMTP settings, not the
app's buyer-confirmation transport. Until custom SMTP is set (gates E1 and E2 in the
[pilot gate status](pilot-gate-status.md)), the default sender allows 2 emails an hour.

- `email_address_invalid`: Auth refused the address. Example and test domains can
  be refused; that was the cause in #1318.
- `email_address_not_authorized`: the default SMTP service restricts recipients. A
  custom SMTP provider is needed.
- An email or request rate limit needs waiting, not repeated submissions.

Check the invitation request's durable ledger and bounded Auth `/invite` logs
before assuming an email was sent. Never log provider response bodies, email
addresses, invitation tokens, SMTP passwords, or service credentials.
