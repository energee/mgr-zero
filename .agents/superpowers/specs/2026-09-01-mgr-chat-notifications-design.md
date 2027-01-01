# MGR chat notifications — Slack-first portable design

**Status:** Stages 0–3 are built: installation, linking, App Home, personal DMs, the channel digest and integration-owned controls. Stages 4–7 are not. Hosted delivery is not running: no schedule calls the chat jobs, and notification delivery is outside the pilot (`docs/operations/slack-setup.md`).

This is the Slack **notifications app** (`lib/chat/`, `/settings/chat`). The #mgr channel bot is a separate Slack app; see `docs/plans/agent-access.md` and `docs/operations/slack-setup.md`.

Where the rest lives:

- Tables, states and the `chat_sdk` grants: `2026-08-31-mgr-schema-design.md` §17. Why they are shaped that way: `2026-08-31-mgr-schema-decisions.md`.
- The service-role boundary: `.agents/ARCHITECTURE.md`.
- Setup, env vars, key rotation, manifest: `docs/operations/slack-setup.md`.
- What staff see: `content/docs/staff-guide.mdx`.

Section numbers have gaps because code cites them.

## 1. Capability

Linked brewery staff learn about actionable work in chat. The integration projects the same role-filtered, current work that Today shows. It is not an activity feed, and it is never a second source of brewery truth.

## 2. Fixed decisions

- Staff only. Wholesale customers and the portal are excluded.
- One active installation per brewery and provider. A Slack workspace maps to exactly one brewery.
- Slack first. The schema and notification contracts are provider-neutral, but no second adapter ships until one is chosen (§23, stage 7).
- Personal detail goes only to App Home and DMs. Shared summaries go to one private channel an Admin approves.
- Public channels and Slack Connect destinations are prohibited.
- No reason bypasses quiet hours.
- Chat is projection-only. No Slack action writes MGR domain data until §14 is met.
- A leased Postgres table is the delivery queue. Redis, an event bus and a workflow engine wait for a measured need.
- Delivery is at least once with semantic deduplication. MGR does not promise exactly-once messages.
- There is no arbitrary rule builder.

## 4. Surfaces

### 4.1 Personal App Home

Home is queried fresh each time it opens or refreshes. It shows due or undated work only, soonest due first and undated last. Submitted orders always appear. Slack shows the first 20 items. Work that is resolved, reassigned or no longer authorized disappears.

A persistent home is an enhancement. A provider without one falls back to personal messages and MGR links.

### 4.2 Personal DM

One DM goes out when an item first becomes assigned, due or overdue for that person. A repeated scan or retry never adds a second message for the same occurrence and destination. Work that comes back after its message became **Resolved** sends a new one (§16, Deduplication). Resolution updates or suppresses the message. Deleting a chat message never changes MGR.

### 4.3 Private channel digest

The channel gets a morning (08:00) and a midday (12:00) summary in brewery local time. The hours are fixed. The two are separate occurrences and separate messages. A missed window is recovered later the same day. Each reloads current unresolved work rather than grouping item deliveries.

The digest holds aggregate counts and labels that every channel member may see. A person who clicks is always authorized individually.

### 4.4 Preview gallery

Once Slack is connected, `/settings/chat` previews App Home, a personal DM, the team digest and preferences. The previews and the Slack renderer tests use one fixture catalog (`lib/chat/preview-fixtures.ts`), so product copy and data limits cannot drift. Previews never read live brewery data, call a provider, or imply that a gated action is available.

## 5. Notification reasons

`lib/chat/contracts.ts` lists the seven reasons. Six are personal. `operations_digest` goes only to the channel. The due rules live in `private.today_candidates`, which Today reads too.

| Reason | Sent to | Due rule |
| --- | --- | --- |
| `submitted_order` | Admin, Sales | As soon as the order is submitted |
| `pick_due` | Admin, Warehouse | The requested ship date. An order with no date has a null due time and is always due |
| `restock_due` | Admin, Warehouse | Staged beer must go back to stock, for example after a picked order is cancelled |
| `delivery_next` | The assigned driver only (owner, 2026-12-26: Admins see the other stops on Today); every Admin and Warehouse person when the route has no driver | The next open stop of a route that has departed and not returned, from its delivery date |
| `fermentation_reading_overdue` | Admin, Brewer | An open occupancy outside a brite tank whose latest reading, or start when it has none, is older than the brewery's cadence |
| `invoice_question` | Admin, Sales | A buyer's question is unanswered |

- The fermentation cadence (`breweries.fermentation_reading_due_hours`, default 24, 1–168) is an MGR operating default, not a chat preference. Today and every chat provider use the same value. A change is rechecked before a queued message is sent.
- The notification layer never invents a due rule. A reason needs an owning MGR query that supplies a stable subject, due time, version token, eligible people and a resolution condition. Without that contract the reason does not ship.
- **A new Today reason does not reach chat by itself.** The scan sends only the reasons in `public.today_live_reasons()`. `ship_due`, `refused_return`, `refused_credit` and the late-work items are Today-only on purpose. To send a new reason to chat, add it there, to `lib/chat/contracts.ts` and to the `reason` checks on `notification_preferences` and `notification_occurrences`.
- Chat payloads carry no customer name and no amount. An invoice question sends only the invoice number and that the buyer asked; the buyer's note stays in MGR.

## 6. Excluded and deferred reasons

Never send generic activity, page views, ordinary inventory movements or routine success events.

These stay in MGR until separately approved:

- pick quantities and short picks;
- shipping, invoicing and deferred-invoice delivery completion;
- inventory movements and corrections;
- weekly taproom counts;
- PO receiving and multi-line material reconciliation;
- QuickBooks push and mapping repair;
- compliance filing and loss reattribution;
- invitations, role changes, imports, customer operations and bulk work;
- financial, legal or append-only corrections.

Add reasons one at a time from measured demand. Candidate order: ATP shortfalls, QuickBooks failures, overdue PO receipts, packaging close, compliance expiration. There is no "mirror every Today row" switch.

## 7. Data rules

- A stored notification payload is never authoritative. The owning query is asked again before each send (§16).
- `chat_installations` holds a token store key, never a token. A callback receipt keeps identifiers, a disposition and a payload hash, never the raw body.
- Direct table reads are narrow. A signed-in person reads only their own link, personal destination and preferences. An Admin also reads the shared channel and the installation's health columns. Nobody signed in reads the occurrence, delivery, callback receipt or action intent tables.

## 8. Chat SDK state

`@chat-adapter/state-pg` runs `CREATE TABLE IF NOT EXISTS` every time it connects. Postgres therefore requires schema `CREATE` even when the tables exist. The runtime login gets `CREATE` only inside the private `chat_sdk` schema and has no access to tenant data. This is the one exception to "no runtime DDL". If the adapter ever needs public-schema access or broader privileges, stop; do not widen the grant.

Cleanup deletes expired rows but never subscriptions.

## 11. Installation lifecycle

- Only an Admin starts an installation. The intent is single-use, lasts ten minutes, and is bound to the Admin, brewery, provider and exact redirect URI.
- The team id comes from Slack's `oauth.v2.access` response, never from a caller. The token store key is always `slack:installation:<team id>`.
- `APP_URL` is required. The request Host is never a fallback.
- Granted scopes must match the requested set exactly.
- Token storage and MGR activation cannot share a transaction. MGR activates the installation first, then saves the Slack credential. If that save fails, it marks the installation as needing reauthorization.
- An Admin can stop every Slack send at once from the Chat settings, even when Slack cannot be reached (`disable_chat_installation`). Delivery starts again only after the Admin reauthorizes in Slack.
- Disconnect is local first: mark it disconnected, stop queued sends and invalidate action intents, then delete provider credentials. A failed credential deletion can be retried and never restarts delivery. Links are unlinked and destinations blocked. A tombstone without secrets stays.

## 12. Staff identity linking

- A Slack user starts from **Link MGR** in their App Home. The proof is single-use, lasts ten minutes, and is bound to the installation and the Slack user.
- The person signs in to MGR normally, sees both identities, and consents.
- **Never link by email, Slack profile, display name or workspace domain.** Customer accounts are rejected.
- An unlinked person, a removed member and a disconnected workspace fail at their next action. A changed role applies at once.
- Personal preferences stay readable and editable before linking and after unlinking.

## 13. Trust invariants

- Slack request verification authenticates transport only. Team, channel, user, metadata and form values are untrusted until resolved against server state.
- The brewery comes only from the active installation mapping. A channel id is unique only within an installation.
- Every personal action re-reads the installation, the link, brewery membership and current role.
- Being in the shared channel never grants MGR authorization.
- Slack expects an answer within three seconds, so slow work runs after the response. A callback receipt is stored before any other work. If it cannot be stored, return a retryable failure instead of handling an untracked callback.
- The service role maintains integration metadata through a narrow exception. It never impersonates staff or does ordinary tenant work. Do not grant `activate_chat_installation` or `find_chat_oauth_intent` to `authenticated`, and do not trust a caller's `token_store_key`.
- An action carries only an opaque intent id that expires after ten minutes and works once.
- Raw Postgres, stack, OAuth or provider errors are never echoed to chat.
- Privilege grants, bulk writes, append-only corrections, financial or compliance operations and other high-risk actions require review in MGR.

## 14. Delegated command gate

Before any chat action commits an MGR domain command, a separately approved design must show how a linked person gets a short-lived, narrowly delegated, RLS-bound actor without:

- storing a Supabase refresh token per chat user;
- minting broad impersonation credentials;
- bypassing RLS with the service role;
- duplicating command role checks in the chat route;
- granting arbitrary internal-job access.

It must also prove durable request replay, preview and version tokens, current-state revalidation, and a named correction path in the registry. Until then a chat action may change only integration state or open MGR.

## 15. Interactive form eligibility

A chat form is eligible only when all of these hold:

- it is personal to one linked operator and fits one bounded form;
- MGR owns the current-state query and the registered command;
- a canonical preview and expected-version check exist;
- a retry durably returns the first result;
- the correction path is explicit;
- it needs no broad context, financial or compliance review, or multi-line reconciliation;
- the provider can render it safely or fall back to MGR.

Built integration-owned controls: open in MGR, snooze for one hour, mute a reason, preferences, refresh, link and unlink. **Snooze affects delivery only.** It never changes whether MGR considers an item due. A muted reason sends no DM but still shows in App Home.

**First operational form: fermentation reading** (not built). Personal only. It loads the current occupancy and prior reading, accepts gravity, temperature and pH, shows canonical values, and confirms with **Record reading**. The intent binds occupancy version, actor, brewery, command and request id. A closed or changed occupancy is rejected as stale. A correction is a newer reading in MGR.

**Clean-order confirmation** (not built, conditional). A later risk review may allow it only when the current server preview has no ATP, registration, pricing, source, permission or stale-state warning. Any warning sends the person to the full MGR flow.

## 16. Delivery policy

- **Quiet hours.** Brewery hours are the default, and a personal window overrides them. A personal timezone without a window is only a preference. Quiet hours delay DMs; App Home and the digest are unaffected.
- **Taproom-only staff** may mute reasons and choose a destination. They may not snooze or set quiet hours.
- **Deduplication.** An occurrence key binds reason, subject and source version, or the digest window. A delivery key adds the destination. Callback receipts, notification deliveries and browser command requests are three separate dedupe identities; do not merge them.
- **Returning work.** Work that comes back has the same key, so its occurrence becomes active again with the current wording and its deliveries are queued again. A delivery's message ID means Slack shows a message that reads as due: that message is edited, with no new alert. When a message becomes **Resolved** the worker drops its ID, so returning work posts a new message. A leased delivery belongs to its worker; the scan and a return leave it alone. `tests/chat-delivery-policy.test.ts` lists every state a delivery can be in at that moment. The rest cannot be reached: a `sent` row always has an ID and no resolved date, an `updated` row has exactly one of the two, and a `terminal` row always has a resolved date.
- **Lost legacy references.** An `updated` Slack delivery marked `slack_reference_missing` can still read as due even though it has no message ID. Snooze keeps it `updated` so neither the worker nor log cleanup can cause another post. The next resolved-to-active transition clears the marker and queues a new reminder.
- **Atomic occurrence.** `submit_order` writes its occurrence in its own transaction. The scheduled scan is catch-up and derives the same key.
- **Resolution.** Before each send, update or action the owning query runs again. Resolved, reassigned, stale or hidden work suppresses an unsent message, updates a sent one, or rejects the action with a generic stale message.
- **Worker.** Leases last 60 seconds. The worker stops when under five seconds of lease is left, because a later send could post twice. Sends are paced to one per second per conversation inside one process. Running more than one worker instance needs a shared limiter first.

## 18. Slack permissions and content

Scopes are `chat:write`, `im:write`, `groups:read` and `users:read` (`lib/chat/oauth.ts`). `users:read` shows the person's Slack name before they link.

Do not request `chat:write.public`, message histories, `users:read.email`, files, user tokens, admin scopes or slash commands until a named feature needs them.

The channel is validated when it is saved and at every send: private, not archived, bot is a member, not shared externally or pending. A failure blocks the digest; there is no fallback channel.

Never post:

- provider or MGR credentials;
- customer contact information;
- prices, balances or license numbers;
- signatures or free-text notes;
- raw command inputs or hidden identifiers;
- raw database or provider errors.

## 19. Secrets

Installation tokens are encrypted with AES-256-GCM in `chat_sdk`. The key is `CHAT_SDK_ENCRYPTION_KEY`. If the adapter cannot safely manage token rotation, move token custody behind a reviewed external installation provider. Do not drop the requirement.

Never log OAuth codes, tokens, client, signing or encryption secrets, authorization or signature headers, response URLs, raw callback bodies or raw form contents.

## 20. Failure and recovery

| Failure | Behavior |
| --- | --- |
| OAuth canceled, forged, expired or for another workspace | Installation stays inactive; start again from MGR |
| Token revoked or app uninstalled | The next send is refused, delivery stops, and the installation is marked as needing reauthorization. MGR handles no Slack uninstall event |
| Channel archived, externalized or bot removed | Digest stops; personal delivery continues; an Admin must fix it |
| Provider `429` | Wait for `Retry-After` |
| Provider or network `5xx` | Bounded exponential backoff with jitter |
| Permanent provider `4xx` | Terminal, redacted failure; no retry |
| Worker crash, or a batch outlives its lease | The lease expires and a later batch takes the rows |
| Scheduler outage | The next scan recovers missed work under the same key |
| Slack accepts a message but MGR cannot record it, or Slack answers too late | A rare duplicate is accepted |

## 21. Immediate disable

Any cross-tenant disclosure, unauthorized action, token exposure, repeated duplicate domain write, externally shared destination, or failure to stop delivery after disconnect means disable the integration at once and hold an incident review.

`/settings/chat/health` shows integration health to Admins. It is not a notification history for staff.

## 22. Before hosted traffic

Open:

- **Schedule.** `.github/workflows/hosted-jobs.yml` has no chat scan, delivery or state-cleanup job.
- **Log prune.** `prune_chat_integration_logs` (90 days, service role) must run on a schedule first. It deletes finished callback receipts, used or expired action intents, and suppressed or terminal deliveries. It does not delete sent or updated deliveries, or occurrences.
- **Preview credentials.** Preview stays disabled: owner decision 2026-12-19, #2215.
- **Slack sandbox.** No run of this matrix is recorded. Automated tests never call Slack.

| Do | Expect |
| --- | --- |
| Install, then link an Admin, Sales, Warehouse and Brewer person | App Home shows each role's work |
| Submit an order | Sales and Admin get a DM; confirming the order updates it |
| Make a confirmed order due | Warehouse and Admin get a DM |
| Depart a route with a driver | The driver gets a DM for the next stop |
| Let a reading pass 24 hours | Brewer and Admin get a DM; recording a reading resolves it |
| Pass 08:00 and 12:00 | Two digests |
| Enter quiet hours | The DM waits until the window opens |
| Archive the channel, share it externally, remove the bot | The digest stops |
| Revoke a role, revoke the token, uninstall | Sends stop and old buttons stop working |
| Use App Home, messages and buttons by keyboard and screen reader | Every control is reachable and named |

Save no tokens or customer data as evidence.

**A second provider** must prove: installation-to-brewery isolation, explicit linking, destination privacy checks, minimized shared output, occurrence and callback dedupe, quiet hours, rejection of stale or unauthorized actions, message update or a safe fallback, shutdown of queued sends on disconnect, form fallback to MGR, and redacted audit output.

## 23. Later stages

| Stage | Scope | Gate |
| --- | --- | --- |
| 4 | Fermentation reading form | §14 and §15 |
| 5 | Clean-order confirmation | Separate risk review |
| 6 | More Today reasons, one at a time | Measured demand; check mute and snooze rates by reason before each |
| 7 | A second provider, chosen by customer demand | Its own OAuth, scope, rate-limit, rendering and threat review, plus §22's list |

## 25. Non-goals

- Customer or portal chat notifications.
- A chat activity or audit feed.
- Slash commands.
- User-token impersonation.
- A routing policy for duplicate providers before a second provider is approved.
