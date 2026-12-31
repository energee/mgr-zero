# Architecture map

Where requests go. Checked against the code on 2026-12-25; nothing regenerates
it. Why and ownership rules live in `.agents/ARCHITECTURE.md`. The table map is
`data.md` beside this file.

## Request flow

```
browser ──proxy.ts (session refresh, customer→/portal)──┐
                                                       ▼
 app/(app) staff pages ─┐   server read: lib/mgr/page-query.ts → runCommand(query)
 app/(portal) portal  ──┤   client write: lib/commands/client.ts command()
                        ▼
              POST /api/command  (cookie | Bearer token)
                        │ requireAdmission + buildContext → runCommand
                        ▼
        lib/commands/registry.ts  (defineCommand/defineQuery, role check)
                        │
         lib/commands/<area>.ts handler
            read: ctx.db (RLS-bound) │ write: security-definer RPC + requestId
                        ▼
        Postgres: public tables (read-only to app roles), private.* helpers and ledgers
```

## HTTP routes other than `/api/command`

Job routes take a Bearer job secret (`lib/jobs/auth.ts`).

| Route | Goes to |
| --- | --- |
| `POST /api/chat` | Ask MGR: `lib/chat/agent.ts` tools over the AI Gateway. Platform super admins only |
| `/api/mcp`, `/api/slack/mcp` | `lib/agent/mcp-tools.ts`; the Slack one adds `lib/agent/slack-routine-tools.ts` |
| `/.well-known/oauth-protected-resource/api/{mcp,slack/mcp}` | `lib/agent/mcp-resource.ts` |
| `POST /api/webhooks/slack` | `lib/chat/slack-adapter.ts`: notification events, App Home, actions |
| `POST /api/webhooks/slack/mgr` | `lib/chat/mgr-bot.ts`: the MGR channel bot |
| `GET /api/chat/slack/oauth` | `lib/chat/oauth.ts`: notification app install callback |
| `POST /api/chat/jobs/slack-agent` | `lib/agent/slack-worker.ts` |
| `POST /api/chat/jobs/{scan,deliver,cleanup}` | `lib/chat/jobs.ts`; no scheduler wired |
| `POST /api/email/jobs/{deliver,digest}` | `lib/email/jobs.ts` → Resend |
| `POST /api/retention/jobs/prune`, `POST /api/agents/jobs/friction` | `lib/retention/jobs.ts`, `lib/agent/friction.ts` |
| `GET /api/integrations/{qbo,square}/oauth` | `lib/qbo.ts`, `lib/pos.ts` |
| `GET /api/public/menus/[publicId]` | `lib/supabase/public-menu.ts`: the website menu |
| `GET /auth/confirm` | Emailed sign-in, invitation and reset links |
| `POST /portal/invoices/[id]/pay` | Portal payment broker |
| `GET /api/search` | Docs search (`lib/source.ts`) |

`.github/workflows/hosted-jobs.yml` calls the email, slack-agent, prune and friction
jobs on a schedule.

## Page pattern

```
page.tsx (server) → getActiveBrewery + buildContext
                  → requirePagePermission / runPageQuery (lib/mgr/page-query.ts)
                  → client form → components/mgr/views/<screen>.tsx
mutation: E controls → command-form.tsx (Sheet phone / Dialog desk)
          → lib/commands/client.ts command() → POST /api/command
          → emits COMMAND_DATA_CHANGED → lib/commands/query-cache.ts invalidates
```

Route groups: `(app)` staff, `(portal)` customers, `(auth)` sign-in and invitations,
`(docs)` Fumadocs over `content/docs/`.

## Client state

- Server data: `components/mgr/query-provider.tsx`, `lib/commands/query-cache.ts`
- Portal cart: `lib/portal-cart.ts` (localStorage draft, 7 days)
- Ask MGR composer: `lib/composer/{state,outbox,offline-policy}.ts`; the outbox is in
  localStorage

## External services

`.env.example` lists every variable. `lib/env/` parses most of them; the Slack channel bot, Claude
routine and GitHub values are read from `process.env` in `lib/agent/` and `lib/chat/mgr-bot.ts`.

| Service | Use | Code | Env |
| --- | --- | --- | --- |
| Supabase | Postgres, Auth, RLS | `lib/supabase/`, `proxy.ts` | `NEXT_PUBLIC_SUPABASE_*`, `SUPABASE_SECRET_KEY` |
| Vercel | Hosting (`iad1`) | `vercel.json`, `scripts/vercel-build.sh` | `VERCEL_ENV` |
| Vercel AI Gateway | Ask MGR model calls | `lib/chat/models.ts` | `AI_GATEWAY_*` |
| Slack notifications | Deliveries, App Home, linking | `lib/chat/` | `SLACK_CLIENT_*`, `SLACK_SIGNING_SECRET`, `CHAT_*` |
| Slack channel bot | Runs a Claude routine that reads MGR and proposes changes | `lib/agent/slack-*.ts`, `lib/chat/mgr-bot.ts` | `SLACK_BOT_TOKEN`, `SLACK_MGR_*`, `SLACK_AGENT_*`, `CLAUDE_ROUTINE_*`, `ANTHROPIC_API_KEY` |
| TypeSafe | Jev suggestions | `lib/suggest-material-category.ts` | Key saved per brewery |
| GitHub | Feature requests filed as issues | `lib/agent/feature-requests.ts` | `GITHUB_FEATURE_TOKEN` |
| QuickBooks Online | Invoices, payments, customers, receipt bills | `lib/qbo.ts` | `QBO_*` |
| Square | POS catalog publish, sales | `lib/pos.ts` | `SQUARE_*` |
| Resend | Order confirmations and the release digest | `lib/email/transport.ts` | `RESEND_API_KEY`, `ORDER_EMAIL_FROM` |
| TTB COLA registry | Label approval search (public, no key) | `lib/ttb/colas.ts` | — |
