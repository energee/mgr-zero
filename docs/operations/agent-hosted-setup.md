# Turn on outside agents on hosted

Outside agents sign in through Supabase's OAuth server. It is off in a new project
until these steps are done. Do them in order. Plan: `docs/plans/agent-access.md`, R4.

The MGR code and migrations reach hosted on every merge to `main`. These steps are
dashboard settings. They are not in the repo, so nothing applies them for you.

## State on Production

All three are in use, but no confirmation of the hook or the sign-in check is
recorded on [#1766](https://github.com/energee/mgr-zero/issues/1766).

- **Signing key.** ES256, checked 2026-11-06 (#1766).
- **OAuth server.** The metadata URL below answered `200` on 2026-12-25 and lists a
  `registration_endpoint`, so dynamic client registration is on. On 2026-11-12 it was
  still refused.
- **Token hook.** It cannot be read from outside. It is on by inference: MGR refuses an
  agent token with no `agent_session_id`, only the hook adds that claim, and hosted
  `/api/mcp` calls answered `200` on 2026-12-15 (#2081). Confirm it in the dashboard:
  with the OAuth server on and the hook off, an agent could take over the person's
  account.

## Before you start

Confirm the endpoint is live. A call with no token should answer `401`:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$MGR_URL/api/mcp"
```

## Steps

1. **Signing keys.** In Project Settings, open JWT Keys. The current key must be
   ECC P-256, not Legacy HS256. The OAuth server needs an asymmetric key.
2. **Token hook.** In Authentication, open Hooks, then Customize Access Token.
   Enable the Postgres hook on schema `private`, function
   `agent_access_token_hook`. The hook stops agent tokens reaching Supabase Auth.
3. **Check sign-in at once.** In a private window, sign in to MGR with a normal
   account. A failing hook breaks every sign-in. If it fails, disable the hook,
   which restores sign-in, and do not continue.
4. **OAuth server.** In Authentication, open OAuth Server. Enable it. Set the
   authorization path to `/oauth/consent`. Allow dynamic client registration. The
   Site URL must be the MGR production address.

Local settings for steps 2 and 4 are in `supabase/config.toml`, under
`[auth.hook.custom_access_token]` and `[auth.oauth_server]`.

## Check it worked

The sign-in server should publish its metadata, with `200`, not
`OAuth server is disabled`:

```bash
curl -s "$SUPABASE_URL/.well-known/oauth-authorization-server/auth/v1"
```

Then turn on **Allow outside agents** for one brewery, in
**Settings → AI and agents**, and connect one client to `$MGR_URL/api/mcp`.

## Undo

Turn off **Allow outside agents** to stop every agent at a brewery at once.
Disable the OAuth server to stop new connections everywhere. Disable the hook
only with the OAuth server off: the hook is what keeps an agent token away from
Supabase Auth, where it could change the person's password.
