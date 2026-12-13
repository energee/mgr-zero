# MGR channel bot

Use a **separate Slack app** from the notification app below. Its bot token belongs
to MGR, never to a staff member. One deployment binds the app to one brewery and
workspace. Do not reuse the app across deployments.

```yaml
display_information:
  name: MGR
features:
  bot_user:
    display_name: MGR
    always_online: false
oauth_config:
  scopes:
    bot:
      - chat:write
      - channels:history
      - groups:history
      - reactions:write
      - users:read
settings:
  event_subscriptions:
    request_url: https://YOUR-MGR-HOST/api/webhooks/slack/mgr
    bot_events:
      - message.channels
      - message.groups
  org_deploy_enabled: false
  socket_mode_enabled: false
```

1. At [Slack apps](https://api.slack.com/apps), create from the manifest. Omit
   `event_subscriptions` until the endpoint is ready. Install to the team's
   workspace and invite MGR **only** to `#mgr`. No user scopes or interactivity.
2. In server secrets set `SLACK_BOT_TOKEN` (Bot User OAuth Token, `xoxb-`),
   `SLACK_SIGNING_SECRET` (Basic Information), `SLACK_MGR_BREWERY_ID` (MGR UUID),
   `SLACK_MGR_TEAM_ID` (Slack workspace ID) and `SLACK_MGR_CHANNEL_ID` (copy
   from channel details). If notifications already use `SLACK_SIGNING_SECRET`,
   leave it alone and set `SLACK_MGR_SIGNING_SECRET` for this app instead.
3. Apply migrations and deploy through the normal release process. Add the
   event subscriptions above using the real public HTTPS origin. Slack must
   verify the URL. Reinstall if prompted.
4. In **Settings → Chat settings**, an Admin connects **MGR channel bot**.
   The channel ID defaults from the environment; the saved choice wins. Enable
   outside agents in **Settings → Agents**. Only agents authorized by an Admin
   can read these messages. Enable replies explicitly to allow thread replies
   and reactions. Disconnect stops access, not Slack's installation; uninstall
   in Slack and revoke its token to remove it entirely.

For manual MCP use, `list_slack_messages` returns newest pending messages.
Use the returned `messageId` for `reply_in_slack_thread`, `react_to_slack_message`
or `mark_slack_message_handled`, and pass it as `slackMessageId` to
`propose_command`. A thread accepts one reply per 30 seconds across agents.
Only the proposing agent's authorizing human can approve, in MGR.

## Automatic Claude worker

1. Complete [outside-agent setup](agent-hosted-setup.md). On a trusted local
   machine set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`
   for that project. Run `bun scripts/connect-slack-agent.ts` and open the URL.
   Sign in as the brewery Admin who will review proposals. Approve **MGR Slack
   worker**. The PKCE callback returns to localhost.
2. Move `SLACK_AGENT_CLIENT_ID` and `SLACK_AGENT_REFRESH_TOKEN` from the
   owner-only `.env.slack-agent.local` into server secrets. Never commit that
   file. Add `ANTHROPIC_API_KEY`, `APP_URL` and a random `SLACK_AGENT_JOB_SECRET`.
   Set the same job secret in GitHub Actions for hourly recovery. The worker
   refreshes its OAuth grant under a database lease. Revoke it in **Me → Agents**
   before replacing it; authorize a fresh grant, not a reused refresh token.
3. Enable **Bot replies and reactions** and **Automatic Claude agent**. Tell the
   team that Claude receives messages, recent thread context and authorized
   query results. Send a test question followed by a correction within 30 seconds.
   Expect one thread reply from MGR. Check a clear change request appears as a
   pending proposal with a Slack link. Do not approve a test change.
4. Turn off **Automatic Claude agent** to cancel queued work and stop further
   automatic tool calls. Turn off replies separately to block manual posts too.
   Neither switch revokes the Slack installation or the OAuth grant.

The signed endpoint stores and queues each human message once. A background
function claims a thread after 30 seconds of quiet. The hosted jobs workflow
checks hourly for a missed wakeup. A claimed run is not retried after an uncertain side
effect. Check the thread and pending proposals before manually handling a failed
run. Database operators can correlate `private.slack_agent_runs` (inputs, tool
events, proposal IDs and usage) with `private.slack_posts` (actor, OAuth client,
text, Slack timestamp) by brewery, channel and thread. A missing post timestamp
means delivery was not confirmed. Disconnect does not erase audit history.

# Slack notifications

How an operator configures the Slack app, its Chat SDK database login, and secret rotation for chat notifications.

Slack setup uses `APP_URL`, `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`,
`SLACK_SIGNING_SECRET`, `CHAT_SDK_ENCRYPTION_KEY`, `CHAT_STATE_DATABASE_URL`,
and `CHAT_JOB_SECRET`. Keep all but `APP_URL` server-only. `APP_URL` is the
public HTTPS origin used for OAuth, events, and interactivity callbacks; use an
owned preview or tunnel origin, not localhost, an IP address, or a reserved
placeholder domain.

Create the Chat SDK login interactively as a database administrator. It is a
login member of only the migration-owned `mgr_chat_sdk` role and defaults to
the private `chat_sdk` schema:

```sql
create role mgr_chat_runtime login;
grant mgr_chat_sdk to mgr_chat_runtime;
alter role mgr_chat_runtime set search_path = chat_sdk;
\password mgr_chat_runtime
```

Set `CHAT_STATE_DATABASE_URL` to that dedicated login, never the database owner.
On the hosted pooler only, also set `CHAT_STATE_DATABASE_CA` to the PEM
certificate from Supabase Database Settings; leave it unset locally.
Its password is entered at the `psql` prompt and is not committed. Generate the
Slack manifest after setting the public origin:

```bash
bun run render:slack-manifest
```

Import `.local/slack-app-manifest.yml` in Slack, then confirm the generated
OAuth redirect, events URL, and interactivity URL use the same tunnel or
preview origin. Rotate Slack client/signing secrets and `CHAT_JOB_SECRET` in
the deployment secret store. To rotate `CHAT_SDK_ENCRYPTION_KEY`, disconnect
installations and finish credential cleanup first, replace the key, then
reauthorize each workspace; old encrypted installation tokens cannot be read
with a new key. The scheduled chat-state cleanup endpoint is
`POST /api/chat/jobs/cleanup`, authenticated with `CHAT_JOB_SECRET`.

The manifest requests `users:read` to show the Slack person's display name,
user id, workspace name, and workspace id before linking. Existing workspaces
need an owner-approved manifest update and administrator reauthorization to
grant it. No hosted permission change is performed by applying the code or
database migration. Until the profile lookup succeeds, Home does not issue
a link proof. Older pending links without a display name must be restarted
from Slack Home.


Measured delivery and scan capacity against the 60 s delivery lease are in
[worker capacity, 2026-10-23](worker-capacity-local-2026-10-23.md).
