<!-- Owner runbook and evidence record for the hosted Ask MGR composer gate (#329). -->
# Ask MGR hosted verification

Status: **open, owner action required**. Owner: Ted. Tracks
[#329](https://github.com/energee/mgr-zero/issues/329); the release index is
[#311](https://github.com/energee/mgr-zero/issues/311).

**Deferred past the pilot** by the owner: 2026-10-11 on #311, kept on 2026-10-16 and
2026-10-26 on #329. Run it when Ask MGR is brought into scope, not before.

**Before staff can use it** (owner, 2026-12-26), both must be in place:

- MGR sends chats only to AI providers that keep none of the data. The code does not ask for this yet.
- The Vercel account that pays for the AI has a monthly budget. The owner sets the amount. Whether one is set has not been checked.

Ask MGR answers only super admins: a platform-wide flag in the user's auth
`app_metadata`, which only the service role can write (brewery admins cannot
grant it). `/api/chat` refuses everyone else with 403, and the header hides the
button. Grant it with SQL on the target database, then sign out and back in
so the session carries it:

```sql
update auth.users set raw_app_meta_data = raw_app_meta_data || '{"superadmin":true}'
where email = '<operator email>';
```

Every hosted step below is the owner's: AI Gateway billing, model choice,
environment variables, and deployments. An agent may only read the result
afterwards. Never paste keys, tokens, or full request headers into the issue.

On 2026-10-26 every prompt on Production (`f212bc3`) still failed with the
provider-access message (#1294). The model it called was not recorded. The last known
provider error is from 2026-09-20: `Free tier users do not have access to this model`
for `anthropic/claude-sonnet-4.5`. Re-check credits, model and deployed SHA before
acting on either. Credits alone, or an HTTP 200 stream, do not close #329.

## How the model is chosen (code)

`get_brewery_ai_model` in `lib/commands/settings.ts` resolves the model per brewery:

1. The brewery's saved model, `breweries.settings.ai_model`.
   An admin sets it in **Settings → AI and agents** (`set_brewery_ai_model`).
2. The `AI_GATEWAY_MODEL` environment variable.
3. `DEFAULT_CHAT_MODEL` in `lib/chat/models.ts`. Read its value at the deployed SHA.

Gateway access is a separate check. `isChatConfigured` in
`lib/env/server-parser.ts` accepts `AI_GATEWAY_API_KEY`, `VERCEL_OIDC_TOKEN`,
or `VERCEL=1`. On Vercel it passes through OIDC with no key.
It proves configuration, not that the team may call the model.

## Step 1: owner chooses one access path

**A. Add AI Gateway credits.**
In the Vercel dashboard, open the team that owns the MGR project, then
**AI Gateway → Credits**. Add credits. Keep the effective model selected by
the order above; confirm that the team can call it.

**B. Pick a model the team can already call.**
Check the model's availability on the Vercel AI Gateway models page first.
Sign in to the hosted app as an admin of the test brewery.
Open **More → Settings → AI and agents**, search, and choose a model.
It saves at once and shows **AI model updated**. This writes only that brewery's setting.

**C. Change the environment default.**
Set `AI_GATEWAY_MODEL` for the target Vercel environment, then redeploy.
A brewery with a saved model (path B) ignores this value.

Do not change Preview and Production together.
A `vercel env rm` on a shared record deletes both
(see [hosted config](hosted-config.md#runtime-and-auth-settings)).

## Step 2: name the target

| Field | How to read it |
| --- | --- |
| Environment | Production is Supabase `uogrvqmrbmolvtftotsf`. The Preview project `ugzhwxzictzvrzlacjmv` no longer exists (#1616) |
| URL | The deployment URL opened in the browser |
| Deployed SHA | Vercel dashboard → Deployments → the deployment's commit, or `vercel inspect <url>` |
| Model | The effective model, resolved by the order above at the deployed SHA. The chat header does not show it |
| Account | A synthetic staff user and its role; never a real customer |
| Brewery | A synthetic test brewery with at least one SKU, location and on-hand stock |

## Step 3: the verification journey

Run every row in order. Take a screenshot at each **Evidence** cell.

| # | Action | Expected | Evidence |
| --- | --- | --- | --- |
| J1 | Sign in, open any staff page, select **Ask MGR** in the header (or ⌘K / Ctrl+K) | The chat panel opens over the right side on desktop, or fills the screen on a phone. Its conversation header shows **Retry setup** while setup loads, then **Recent chats** and **New chat**; no model name appears | Open panel and header |
| J2 | If the composer stays disabled, select **Retry setup** once | Setup finishes and the message box enables. If setup takes over 15 seconds, the panel shows "Ask MGR could not start. Check your connection, then try again." with **Try again**; selecting it once opens the same conversation, not a new one. Record how many retries it took and whether the timeout appeared | Enabled box, or the timeout error |
| J3 | Send `What inventory is available?` | Text streams in. It names real SKUs from the test brewery, with an observation time. **Stop response** shows while streaming | Finished answer |
| J4 | Note the SKU's on-hand, then send `Record an adjustment of +1 <a real SKU> at <a real location>, bin <a real bin>` | MGR asks one focused question if a field is missing. Then a **Composer proposal** card shows the server preview, with **Open as form**, **Dismiss**, and **Commit movement** | Proposal card |
| J5 | Before committing, check the SKU's on-hand in another tab. Then select **Dismiss** | On-hand is unchanged: a proposal records nothing. The card closes; if it stays open, record that as a finding | On-hand, and the card after Dismiss |
| J6 | Ask again, then select **Commit movement** once on the new proposal | A status line reads `Recorded · <id>`. On-hand rises by exactly 1, and the movement appears once in inventory history | Receipt and history row |
| J7 | Type an unsent draft, select **Back to page** (or **Ask MGR** / Escape), reopen **Ask MGR**, then reload and reopen it | Closing preserves the conversation and unsent draft. Reloading restores saved conversation history; on-hand has not changed again | Restored panel |
| J8 | Select **New chat**, then choose the earlier conversation by start time in **Recent chats** | Its recent questions and answers return as text. No old preview can be committed. | Reopened chat |

J4 to J6 use `record_movement`, the only command Ask MGR can preview.
Only `admin` and `warehouse` roles may run it, so use one of those accounts.
Chat never commits by itself: only **Commit movement** records the preview.
J6 writes one real +1 adjustment. Use the test brewery only.

## Step 4: expected failure if access is missing

If credits or model access are missing, the run fails at J3.
Per the current source (not yet re-observed on hosted):

| Where | Expected |
| --- | --- |
| Chat panel | `Ask MGR cannot access its AI provider or model. Ask your administrator to check provider access and credits; ordinary MGR forms are still available.` No **Try again** is offered for `provider_access` |
| Vercel function logs for `/api/chat` | `chat stream failed { code: "provider_access" }`, or `chat request failed { code: "provider_access" }` if the request failed before streaming |
| Message box | Disabled for a provider-access failure; the app's ordinary forms still work |

The messages and retry decisions come from `CHAT_FAILURES` in
`lib/chat/failure.ts`. Only the classified code is logged or sent to the browser, to
avoid exposing request data or secrets. Do not expect the provider's own text.

`provider_access` does not prove missing credits. A wrong model ID (400 or 404) and a
refused key (401 or 403) show the same message (`lib/chat/provider-failure.ts`). Check
the AI Gateway dashboard to tell them apart.

`Ask MGR is not configured. Contact your administrator; ordinary MGR forms are still available.`
means the configuration guard failed (`not_configured`). On Vercel this should
not happen since #412; record it as a new finding. If any error shows raw JSON such
as `{"error":"…"}`, record that as a finding too.

## Record the result

Post one #329 comment. Give the date with its timezone, the operator, the access path
(A, B or C), and every Step 2 field with the full deployed SHA and the model's source
(brewery, env or deployed default). Then one row each for J1 to J7, plus F1 for any
failure message and its log code: pass or fail, what you observed, the screenshot.
End with a verdict and any follow-up issues. Crop keys, tokens, emails and customer
data out of screenshots, and remove secrets from any function-log line.

#329 closes only when J1 to J7 pass on a named environment and SHA.
A failure gets its own issue, linked from #329.
