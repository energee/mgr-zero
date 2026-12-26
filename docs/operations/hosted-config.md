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
2. **Preview on demand.** The former Preview Supabase project was removed
   (#1616). First confirm separate Preview credentials and a non-production
   database at the intended schema. Preview builds skip migrations. With
   [deployment approval](release-checklist.md), open Vercel **Deployments →
   Create Deployment**, enter `dev`, and confirm **Preview**. Record the SHA
   and URL so reviewers know which changes they tested.
3. **Open the release PR.** Run `gh pr create --base main --head dev`.
   On explicit user request, a local agent may open this PR and must stop there.
   Agents must never push to `main`, merge into it or enable auto-merge.
4. **Release manually as a human administrator.** Check the final SHA against
   any preview and follow the [release checklist](release-checklist.md).
   Merge with a merge commit and keep `dev` for the next batch. The production
   build runs migrations. Do not promote the preview in its place.

## Runtime and Auth settings

`vercel.json` pins functions to `iad1` (Virginia), alongside the production
Supabase project `uogrvqmrbmolvtftotsf` in `us-east-1`. Recheck this pairing if the database moves:
sequential Auth and Data API requests otherwise pay cross-region latency.

QuickBooks setup uses server-only `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`,
`QBO_REDIRECT_URI`, and `QBO_API_BASE`. The example API base is Intuit sandbox;
production must use `https://quickbooks.api.intuit.com`. The redirect must
exactly match the callback registered with Intuit.

A QuickBooks token refresh interrupted after Intuit answered (crash, deploy, or
the 20-second token timeout) can leave a retired token stored, so the next
refresh marks the connection for recovery and an Admin must reconnect; this is
an accepted risk (#1073).

`MGR_DEDICATED=1` hides the hosted-web **Create brewery** page and makes brewery
creation refuse (403) for every caller, web or API. The database function is
service-role only, so signed-in accounts cannot bypass the server through
PostgREST (#467). Omit it for the hosted web entry.

Accounts are invitation-only: local Auth sets `enable_signup = false`, and the
invite path (`inviteUserByEmail`) and admin-created accounts still work. Hosted
Supabase Auth keeps its own signup setting; turn off **Allow new users to sign
up** in the hosted project separately.

Hosted Auth requires the current password to change a password
(`security_update_password_require_current_password: true`, enabled 2026-10-26,
#1319). A direct `PUT /auth/v1/user` without `current_password` gets
`current_password_required` (400). The app's Change password sends it. A
reset-link session and a first password set while accepting an invitation do
not need it. Leave `security_update_password_require_reauthentication` off: that
is the recent-login nonce, not the same control.

Local Auth configs allow password-recovery callbacks on localhost and 127.0.0.1,
ports 3000 and 3002, under `/auth/confirm`. Restart the relevant local Supabase
stack after changing its redirect allowlist. Hosted Auth needs its own approved
origin and invitation template when deployment is configured.

Hosted Auth does not read `supabase/templates/`. Copy each file into its
hosted template by hand: `invite.html` to `mailer_templates_invite_content`,
`recovery.html` to `mailer_templates_recovery_content`, and `magic_link.html`
to `mailer_templates_magic_link_content`. The three share one layout; only
the copy between the `<!-- copy -->` markers differs. Each shows the MGR
mark from `{{ .SiteURL }}/email/mgr-mark.png` (`public/email/`, a PNG of
`app/icon.svg`, because mail clients do not render SVG), so deploy the app
before copying a template that uses it. The stock invite
template links to `{{ .ConfirmationURL }}`, which signs the person in through
a URL fragment the server never sees. The person then lands on `/login`
instead of `/accept`, and never sets a password. Keep the hosted Site URL
free of a trailing slash: the template appends `/auth/confirm` to it. Both
were set on 2026-11-23 after staff reported that invites did not let them in.

Keep `{{ .ConfirmationURL }}` in `recovery.html`. The app exchanges its code with
the secret kept in the browser that asked, so the link works only in that
browser. A `token_hash` link would open anywhere, but Auth then records the
session as `otp`, not `recovery` (checked on local Auth v2.199.0, 2026-12-24).
Both `hasRecentRecovery` and the current-password rule above need `recovery`,
so the person would be asked for the password they forgot.

Emailed links last 24 hours: `otp_expiry` in `supabase/config.toml` and
`mailer_otp_exp` on hosted Auth are both 86400. The reset and sign-in emails
state that limit, so change the setting and the wording together. An invite
uses the same limit; at one hour, invites opened the next day had expired.

Passwordless and password-recovery emails use the configured `APP_URL`, never
the incoming request's Origin. Hosted Auth's Site URL and redirect allowlist
must use the approved exact origin and `/auth/confirm` callback, without wildcard
hosts or paths. Inspect `site_url` and `uri_allow_list` through the read-only
Management API before release; a local allowlist is not evidence of hosted
configuration. Changing hosted settings remains owner-authorized work.

`APP_URL` is that one public origin, and Slack links and portal payment
redirects use it too. The `/api/command` and `/api/chat` Origin check accepts
the origin the request was sent to as well as `APP_URL`, so a Vercel preview
host passes it without an `APP_URL` of its own.

The hosted Site URL is `https://mgr-zero.vercel.app`, the same host as
`APP_URL`. Auth accepts any path on the Site URL's own host, so that callback
needs no allowlist entry. On 2026-12-25 the owner approved removing three
wildcard entries (#1659). The allowlist now holds only
`https://mgr-zero-mgr8.vercel.app/` and
`https://mgr-zero-mgr8.vercel.app/auth/confirm`.

Change one hosted setting without touching the others: put only that property
in a `supabase/config.toml` in an empty folder. Preview it with
`supabase config diff --remote=<ref> --workdir <folder>`, then run
`supabase config push` with the same flags. Properties the file does not name
are left unchanged: the preview lists them as `remote-only`, and the push skips
them.

To test an address without sending email, open
`https://<ref>.supabase.co/auth/v1/verify?token=x&type=recovery&redirect_to=<encoded URL>`.
Auth redirects to that address when it is allowed, and to the Site URL when it
is not. A change can take up to a minute to apply.

## Browser security headers

`proxy.ts` creates a fresh script nonce for each HTML request and supplies the
same CSP to Next's renderer and the browser. Framework scripts and the theme
boot script carry that nonce. Production does not allow inline scripts without
a nonce or `eval`; development permits `eval` for Next's debugger only.
`frame-ancestors 'self'` preserves same-origin documentation embeds.

Public guides and screen frames still perform no session refresh. Their HTML
now renders per request because a prerendered script nonce would be reused.
Next's renderer keeps dynamic HTML private and non-cacheable; the proxy does
not override route-owned caching. The published menu feed retains its public
200/304 cache policy. MDX content and valid documentation/frame paths are still
compiled and enumerated at build time.

Document requests receive a nonce even when an unknown URL ends in a static
file suffix. Browser script, style, image and font requests skip the proxy,
as do the exact search, command, image-optimizer and icon endpoints.

`next.config.ts` denies unused camera, microphone, geolocation, payment, USB,
display-capture, accelerometer, gyroscope, and magnetometer browser features
through `Permissions-Policy`. It retains the global frame, MIME-sniffing, and
referrer protections.

After an owner-approved deployment, inspect `/login`, `/portal/login`, `/docs`,
and `/docs/integrations`. Confirm each document has a matching CSP and
script nonce, two loads use different nonces, inline scripts without a nonce
are blocked, and login, theme switching, docs search, and guide images still
work without CSP violations. Local proof does not establish hosted enforcement;
deployment and this read-only hosted check remain owner-controlled.

## Integration failure diagnostics

QuickBooks, Square, and Slack OAuth failures keep their existing generic browser
errors. Server diagnostics record only `{ name, status, stage }`. `status` is an
integer provider HTTP status (including Slack SDK `statusCode`) or an existing
local command status. Failures without either use `null`. `stage` identifies
the local operation, such as `oauth_config`, `oauth_claim`, `oauth_exchange`,
`oauth_verify_realm`, `oauth_store`, or `invoice_sync_read_retry`. A plain
database claim error has no HTTP status.

Search for `qbo_oauth_failed`, `qbo_oauth_callback_failed`,
`square_oauth_failed`, `square_oauth_callback_failed`, or
`slack_oauth_callback_failed` when a connection cannot finish. QuickBooks
sanitization emits `qbo_unavailable`; Square transport and validation failures
emit `square_provider_failed` or `square_unavailable`. A callback can emit both
its specific operation failure and its final redirect failure.
Bill provider and failure-record diagnostics use `qbo_receipt_bill_failed` and
`qbo_receipt_bill_failure_record_failed`; quote tax diagnostics use
`portal_quote_tax_unauthorized` and `portal_quote_tax_failed`. Their stages
distinguish the initial read, credential refresh, retry, and failure recording.

Messages, response bodies, stacks, callback URLs, OAuth codes and state, tokens,
and bearer payment links are not included. Do not add them to support logs.

## Invitation delivery diagnostics

Auth invitation sending uses the hosted Supabase project's SMTP settings, not
the app's buyer-confirmation transport. An Auth `email_address_invalid`
refusal can reject example/test domains; `email_address_not_authorized` means
the default SMTP service restricts recipients and a custom SMTP provider is
needed. Email/request rate limits require waiting, not repeated submissions.
Check the invitation request's durable ledger and bounded Auth `/invite` logs
before assuming an email was sent. Never log provider response bodies, email
addresses, invitation tokens, SMTP passwords, or service credentials.

Read-only Production inspection for [#1318](https://github.com/energee/mgr-zero/issues/1318)
on 2026-10-24 found the reported request in `failed` with no bound Auth identity.
The corresponding 03:53:05Z and 03:53:20Z Auth events refused `/invite` with
`email_address_invalid` (400). Current SMTP host, sender, and password were
unset, and the email-send limit was 2. These observations establish the
reported test-domain refusal and the remaining configuration gate; they do not
prove actual delivery. The sending domain, custom SMTP, and approved real-inbox
acceptance remain owner work under [#311](https://github.com/energee/mgr-zero/issues/311).
No provider send or hosted setting change was performed for this inspection.
