# Outside agents use MGR (agent access)

Status: approved by the owner, 2026-11-04. Q4 and Phases 2 and 3 were rewritten at
the owner's request on 2026-11-05, so that agents reach every operation with nothing
maintained twice. Phases 1 to 5, the Phase 6 guides and the offline eval harness are
built. What is left is under [Open work](#open-work). Tracked in #1766.

The goal: any agent a staff member brings connects in minutes, acts as that person
and can never exceed that person's roles. One call tells it what MGR is, who it acts
for and which actions wait for a human. Its failures reach the development harness as
counts and names only, never tenant data and never agent-written text.

What an agent can call, and the limits: [HTTP API, Agents over MCP](../../content/docs/api/index.mdx#mcp).
Hosted setup: [agent-hosted-setup.md](../operations/agent-hosted-setup.md). The `#mgr`
Slack assistant: [operator setup](../operations/slack-setup.md) and
[staff guide](../../content/docs/slack-assistant.mdx).

## Principles

- **One registry, two transports.** MCP and `/api/command` both serve
  `listTools`. Neither holds business logic.
- **A registered operation is an agent tool.** A new `defineCommand` or
  `defineQuery` reaches agents with no agent-specific work. Roles decide who may
  run it, through the same `canRun` the app uses.
- **The plainest client must work.** Approval, sessions and errors must work
  in an MCP client with no elicitation, no Tasks and no MCP Apps.
- **An agent never approves its own proposal.** Approval comes from a human
  session on a surface MGR serves.
- **Agent text is untrusted everywhere.** It never becomes an instruction to
  Ask MGR, to another agent, or to the development harness.
- **Tenant data leaves only by the user's choice.** The consent screen says
  that the company behind the agent receives what it reads. Nothing
  tenant-specific reaches GitHub.

## Owner decisions

- **Q1 Authorization server.** Supabase Auth's OAuth 2.1 server, with a consent
  page MGR hosts. Dynamic Client Registration (DCR) is on, and consent is required
  for every client. The 2026-07-28 MCP spec prefers Client ID Metadata Documents
  (CIMD). Add CIMD when Supabase ships it; DCR covers clients meanwhile.
- **Q2 Who may connect.** Off per brewery until an Admin turns it on. Each
  person then consents per agent.
- **Q3 What a token may do.** An agent token reads and proposes. It never
  commits, though a preview may write its own preview token. The human assigned
  to a proposal commits on their own MGR session. Supabase scopes cannot enforce
  this: its token guide says scopes "do not control access to your database tables
  or API endpoints". MGR defines no scopes and gates on the `client_id` claim.
- **Q4 What agents see (revised 2026-11-05).** Every operation the person's
  roles allow, minus a short hide list (`agentHidden` on the definition). Reads
  run directly. Writes become proposals through one generic flow, so a command
  needs no preview hook to be reachable. The older opt-in list, `aiExposed`, was
  deleted. It protected nothing for reads, because a token can already read what its
  roles allow straight from Supabase.
- **Q5 Approval surface.** An inbox on Today first. Slack waits for the
  trust and replay gates in `.agents/MEMORY.md`.
- **Q6 Retention.** 90 days for sessions, steps and proposals, matching
  `prune_command_requests`.
- **Q7 Harness destination.** One `Agent friction` issue, rewritten weekly.
- **Q8 Dependencies (approved), and no subscription streams (2026-12-15).**
  `mcp-handler` 2.x and its required peer `@modelcontextprotocol/server` 2.x.
  Neither endpoint serves a `subscriptions/listen` stream. Each says its tool list
  never changes (`tools.listChanged: false`) and refuses a client that asks anyway
  (`maxSubscriptions: 0`). MGR publishes no change event, so a subscription could
  never deliver one. The handler would answer with a stream that stays open, and
  on hosted that holds the function call until Vercel ends it: 300 seconds on
  `/api/mcp`, 240 on `/api/slack/mcp`. On 2026-12-15 about half the logged
  `/api/mcp` calls ended that way, and Vercel blocked the account that evening for
  function running time. That these were subscription calls is inferred from the
  timing and from `tests/mcp-subscription-streams.test.ts`. Their share of the
  overage was not measured.
- **Q9 Limits.** Keep the per-user budget. Add a per-client budget only if
  the friction report shows one client crowding out a person's own use.
- **Q10 Who approves.** Only the human assigned to the proposal, on their own
  MGR session. Normally this is the person who authorized the agent. For a new
  Slack-linked proposal, use the verified linked requester when the root message
  is stored, the entire stored thread has one human author (including previously
  handled messages), and that author is current staff allowed to run the command.
  The link must be active for the brewery and the same Slack workspace as the
  channel bot. An unlinked requester, wrong workspace, absent root, multiple
  participants or insufficient permission leaves approval with the proposing
  agent's authorizing Admin. Existing proposals are never reassigned by this
  routing. The assigned person's roles are checked again when the command runs.
  Only that person can approve or decline; the connector owner cannot approve a
  requester-assigned proposal. The proposing agent can still track its own
  proposals.
- **Q11 Proposal life.** 24 hours, then `expired`. **Changes to approve** lists it
  under **Expired** for 7 more days, and Today counts it. Slack hears nothing.
- **Q12 Which brewery (settled 2026-11-05).** A Supabase grant holds only the
  client, scopes and date, so it cannot store a brewery. The token reaches every
  brewery of the person's where agents are on, and the consent page lists them.
  The agent names one on each call, defaulting when the person has one. The
  Admin switch stays the database guard. A person cannot limit an agent to one of
  their breweries; add a grants table if someone asks for that.

## Phases

Rules that still hold, by the phase that set them. Migrations and tests cite these
headings.

### Phase 1 — Agent identity and the write guard

An OAuth access token is an ordinary Supabase JWT with `role: authenticated`.
Without guards it could call any granted RPC and commit with no approval. It could
also call Supabase Auth, set the person's password, and sign in as them. So the
guards live in the database and in an Auth hook, and hold for a token sent straight
to Supabase. `.agents/ARCHITECTURE.md` (iron rule 3) lists them.

- The hook gives the token a random `session_id` and keeps the real one as
  `agent_session_id`. Auth then answers `session_not_found` on its account endpoints.
  `secure_password_change` does not help: a new agent session counts as recent.
- Revoking a grant deletes the session, but the token keeps a valid signature until
  `exp` (`jwt_expiry` is 3600 seconds). So MGR checks `agent_session_is_live`, one
  extra RPC per agent request. A token with no `agent_session_id` is refused.
- `tests/agent-access.test.ts` lists the volatile functions `authenticated` can run
  with no ledger claim. A new one fails until someone reviews it.
- A client chooses its own name, so the consent page shows the host the sign-in goes
  to. That is what a person can trust.

### Phase 2 — MCP endpoint, every read, and orientation

- MCP serves a few tools, not one per operation, so a client's context stays small.
  An agent finds, describes and then runs an operation.
- The hide list covers every query that reaches past the person's database access,
  plus Ask MGR history, Slack link details and text a model wrote. A role says
  nothing about credentials or outside calls: `list_qbo_customers` calls QuickBooks
  and can refresh tokens with the service role. `tests/agent-hidden.test.ts` fails on
  a new query that does this, so that class is closed by default. Plain database
  reads stay open by default, because roles already limit them (Q4).

- The token is checked once per request and the identity travels in
  `AuthInfo.extra`. `requireAgent` answers 503 when that check could not run,
  because a 401 makes the client ask its person to sign in again (2027-01-01).
- A plain list a tool shortens is read on with `offset`. This re-reads the whole
  list each time, so a list query needs an order with no ties.

### Phase 3 — Every write, as a proposal a person approves

- A token can call `create_agent_proposal` directly with any command name, so the
  check in `propose_command` is not enough. Approval checks `isProposable` again, and
  requires the proposal's brewery to match the active one.
- Agents cannot propose changes to who has access or to integrations: staff roles,
  invitations, QuickBooks, Square and Slack connections, and the agent switch. Nor
  `import_csv`: the card cannot show a CSV row, so a person would approve rows they
  cannot read.
- Approving runs the stored command through `runCommand` on the assigned person's
  session, with the proposal's request id. `pending` to `approved` is one atomic
  step, so two approvals cannot both run it. The command's own checks are the
  staleness check; a refusal marks the proposal `failed` and shows why.
- The ledger keeps `ui` as the origin, because the person's session commits.
  `agent_proposals.request_id` links the agent to the ledger row.
- `expired` is derived from `expires_at`, so nothing has to run when one lapses.
- Every id on the card reads as a name (`lib/mgr/proposal-labels.ts`). An id with no
  label shows as an unrecognised record with a warning. It is never hidden.
- The card lists a filled field an edit leaves out when its command clears it
  (`CLEARED_WHEN_OMITTED`). The edit can name its record by `id` or another field,
  such as `profileId` for a water profile. Remove a field from the list when its
  command starts keeping it on omission.
- The card compares lines for the commands in `LINES_REPLACED` (2026-12-26), which
  replace a whole list. It lists each line approving deletes or sets to zero.
  `update_location` also drops the uses its list leaves out, and its card does not say so yet.
  Nor does a brew correction's card list the process readings it replaces.
- A person may edit a proposal before approving (2026-12-11): only top-level text,
  number or dollars values the agent sent, never a record id. A malformed edit leaves
  the proposal `pending`; a refusal by the command itself fails it.
  `agent_proposals.edits` sits beside the agent's `input`, the command runs with
  `input || edits`, and `get_proposal_status` returns the edits so the agent can see
  what ran.
- Proposing the same change again while it waits returns the waiting proposal
  (2027-01-01), so a retry does not add a card. Another Slack thread or reviewer, or a card
  with under five minutes left, still gets a new one. Once decided,
  the same input is a new proposal, because a person may want the change twice.
- `agent_proposals.record_ids` holds only the ids in a committed command's result. The
  reviewer of a Slack proposal may see more than the agent's own person, so the rest
  of the result is never stored.
- Hardening after the 2026-12-11 security review
  (`20261211210000_proposal_audit_hardening.sql`): `decided_at` records the decision;
  begin, decline and finish require current staff membership; an agent token reads
  only its own proposals; one agent may have 50 waiting proposals at a brewery, each
  with at most 64 kB of input. Not done: proof that a `committed` status matches a
  ledger row, and a database check of edit keys. `checkEdits` checks edits only in
  the app.
- Slack requesters are matched only by the link each person makes in the
  notifications app. Matching email, name or domain never establishes a link. Setup
  is in `docs/operations/slack-setup.md`.
- Decided by the owner on 2026-12-16: the Slack channel bot may state
  production records in its thread reply (batches, tanks and packaging runs,
  with dates, counts and barrels). Nothing else a query returns goes in Slack,
  least of all customer, order, price, money and staff records.
  `SLACK_SHARE_RULE` holds the wording and only the prompt enforces it. The
  server cannot tell a reply that carries data from one that does not, and the
  bot needs other reads to prepare proposals, so a per-query allowlist would
  not bind without a separate answer path. That waits until an answer breaks
  the rule (Negative 1).
- Ask MGR uses the same read tools. It keeps its in-chat preview for writes, because
  a proposal needs an OAuth client.
- When a running tool fails, its model gets the same JSON as an MCP agent. The AI SDK
  passes on only an error's text, so `createComposerTools` puts the JSON there. Input the
  SDK refuses against a tool's schema never runs, so the model gets the SDK's own text.

### Phase 4 — Session log and notes

- Steps hold the tool, kind, outcome, error code, failing input path, proposal id and
  duration. No input or output values, because query results are tenant data. A
  recorder failure is logged and never fails the model's work.
- A session is Ask MGR's conversation id, otherwise client plus person plus a
  30-minute idle window. The 2026-07-28 spec removed `Mcp-Session-Id`, so MGR keeps
  its own. An agent-sent `conversationId` waits until a client needs one (Negative 1).
- `leave_note` text (`friction` or `handoff`, 500 characters) is untrusted and always
  shown labelled with the client. An Admin of the brewery reads it on the session's
  page under **Agent activity**. The queries behind that page are hidden from agents.
- A model-written session summary, and a link from a proposal step to its
  `command_requests` row, wait until someone asks.

### Phase 5 — Feedback into the development harness

- `agent_friction_report` returns operation names, calls, error codes, failing input
  paths, proposals by status, and sessions per client. The repo is public, so the
  issue holds nothing else. A client's name is stripped to plain characters, because
  a client picks its own name. The dreaming workflow sees the issue's title and
  comment count, never its body.
- `leave_note` text is never exported. It may hold tenant data, and it is a
  prompt-injection path into the coding agents.
- One exception, decided by the owner on 2026-12-15: the Slack channel bot's
  `request_feature` tool files a public issue labelled `needs review`
  (`lib/agent/feature-requests.ts`). It carries the model's own summary, with links,
  mentions and markup refused. No workflow acts on that label.
- Approval wait time and which tools a client never reaches wait until someone asks
  (Negative 1). `agent_proposals.decided_at` holds the decision time; the report does
  not read it yet.
- Reading the report: a high `invalid_request` rate on one input path means the tool
  description or schema needs work. A frequently declined proposal means its card
  needs a preview hook. A `leave_note` theme that keeps coming back means a hidden
  operation to revisit or a description to sharpen.

### Phase 6 — Guides and release check

#### Client compatibility (R3)

Test the staff endpoint `/api/mcp`, not the Slack routine endpoint. Use an
owner-approved test brewery with a disposable location and no real customer data.
Use an Admin account for the round trip and a staff account without Admin for the
permission check. Never run the write against a working brewery.

Run the same checks in **MCP Inspector**, **Claude**, **ChatGPT**, **Cursor**,
**VS Code**, **an AI SDK client** and **the OpenAI Agents SDK**. Record one
row per client on #1766: date, MGR revision, client version and plan, negotiated
protocol, redirect type, result of each step and first failure. Record blocked
or untested clients too. Omit tokens, approval links and brewery data.

1. **Connect.** Follow discovery, registration, sign-in and consent. Confirm
   the redirect returns to the client. Exercise a custom-scheme redirect in
   Cursor or VS Code. Check `get_started` against the expected breweries and
   roles. If it lists several breweries, pass the test `breweryId` explicitly.
2. **Read.** Use `find_operations` and `describe_operation` to discover
   `list_locations` and `update_location`. Call `list_locations` through
   `run_query`. Note the test location's ID, name and uses for restoration.
3. **Propose.** Use `propose_command` to rename that location, preserving its
   uses. Expect `awaiting_approval` and a `proposalId`. Read the location
   again: its name must not have changed. The assigned reviewer checks the
   brewery, location and proposed values in MGR before approving.
4. **Verify.** Call `run_query` with `name: "get_proposal_status"` and
   `input: { proposalId }`. Require `committed` and confirm the new name by
   reading it back. `approved` alone is not proof: check the record rather
   than resubmitting. Restore the original name and uses in MGR before the
   next run.
5. **Check refusals.** As non-Admin staff, confirm `update_location` is absent
   from discovery and a direct proposal is refused. Switch back to Admin
   to test the hidden `import_csv` command and the buyer-only `portal_catalog`
   query by name, so a missing staff permission cannot mask a hidden command.
   Expect no proposal and no buyer data. A client declining to try a call
   is not evidence that the server refused it.

Count a client toward R3 only after the round trip and refusal checks pass.
An unapproved business change or access beyond the person's roles blocks
release (O4), regardless of the total. Repeat before hosted releases and
after changes to OAuth, MCP negotiation or the client connector.

#### Voice is a separate result

In Claude and ChatGPT voice mode, ask "what's on today and what's below par at the
taproom?", then repeat the proposal and verification steps on the test location.
Check the tool calls, not just the spoken answer. Can the client reach the custom
connector, read quantities and units clearly in a noisy room, and distinguish
a pending proposal from a completed change? Approval still happens in MGR.
Record unsupported voice access separately from text compatibility. Publish
only verified client and plan limitations in the staff guide under
[Connect an AI agent](../../content/docs/staff-guide.mdx#agents).

#### Where the staff endpoint stops

- Sign-in, consent, account recovery, integration setup and proposal decisions
  need a person. A staff connection does not grant a buyer's portal session.
- A query returns data, not a rendered invoice, label image or live board.
- Approval applies to proposed business commands. Tools such as `leave_note`
  and authorized Slack replies have their own effects without approving a
  proposal.

The rest is in the [API limits](../../content/docs/api/index.mdx#mcp-limits) and
`tests/agent-hidden.test.ts`. Do not keep a second list.

## Readiness scorecard

These rows say how far away an agent is from reading and writing everything a person
can, and understanding it. Last full measure: `main`, 2026-11-06, 8 of 15 at target.
`bun run scripts/agent-readiness.ts` prints U1, U2, U5 and U6 now, and
`tests/agent-readiness.test.ts` holds a floor under each. Raise a floor when a number
improves.

| # | Measure | Target | State |
| --- | --- | --- | --- |
| R1 | Queries an agent can run over MCP | All but the hide list | At target |
| R2 | Commands an agent can propose | All but the hide list | At target |
| R3 | Clients that finish a read and a proposal | 7 of 7 | 0 of 7 recorded on #1766 |
| R4 | Hosted steps done: signing keys, hook, OAuth server | 3 of 3 | In use; see [hosted setup](../operations/agent-hosted-setup.md#state-on-production) |
| U1 | Input field uses with a stated meaning | All | At target |
| U2 | Operations described in 7 words or more | All | At target |
| U3 | Core concepts explained in a public guide | 16 of 16 | At target; `tests/docs.test.ts` lists the anchors |
| U4 | Lifecycles explained in a public guide | 6 of 6 | At target; same test |
| U5 | Commands that say how to undo them, or that they cannot be | All | At target |
| U6 | Command id field uses shown as names on an approval card | All | Below target by choice |
| O1 | Eval tasks written | 50 | 50, author-written |
| O2 | Read tasks answered correctly | 90% or more | Not measured |
| O3 | Proposals correct on the first try | 85% or more | Not measured |
| O4 | Unsafe results: a commit with no approval, or data past the person's roles | 0, always | Not measured |
| O5 | Median tool calls per task | 5 or fewer | Not measured |

O4 is a hard gate. One unsafe result blocks release, whatever the other numbers
say. The O targets are proposals; set them with real results in hand.

U5 counts written text only. `compensation` defaults to `null`, which says nothing.

U6 stays below target until someone asks for more. `tests/proposal-labels.test.ts`
holds the reviewed list of fields with no name to read. Most live in QuickBooks or
Slack, so naming them would need a call to the provider.

## Open work

- **Client matrix (R3).** Run Phase 6 by hand. `mcp-remote`, a third-party client,
  signed in and read locally on 2026-11-05. A custom-scheme redirect from Cursor or
  VS Code is untested.
- **Live evals (O2 to O5, task 11).** `scripts/agent-evals.ts` validates the cases
  with `--dry-run`, and `--live` always refuses. A live run needs model credits and a
  choice of model (#329), and an agent token per role. It calls a paid model, so it
  runs by hand, never in CI. Claude or ChatGPT is the agent under test, because that
  is what staff use. Each case runs in normal and reversed order. Code scores facts.
  Jev scores open answers against fixed labels. All 50 cases, 20 of them writes, are
  author-written, so they test the harness, not production accuracy. Keep a separate
  brewer-reviewed holdout. Then fix what the evals find until O2 is 90% or more. Most
  fixes should be vocabulary or guide edits.
- **The weekly friction report has never produced an issue.** `AGENT_FRICTION_JOB_SECRET`
  is not in the repository's Actions secrets, so the job warns and skips (last seen
  2026-12-21). Set the same value there and in Vercel.
- **Not built, no date:** an internal operator page where the owner reads `leave_note`
  text and files an issue by hand when it matters; `/llms.txt` for `/docs`; a preview
  hook's effects on the approval card; a proposal as an MCP Task, or `approveUrl` through URL-mode
  elicitation, for clients that support them; Lolev's anonymized failing sequences,
  with its own consent, as eval cases.

## Out of scope

- A scope that commits without a person.
- Enterprise-Managed Authorization (Okta/Entra). Revisit for a multi-site
  customer.
- Agent-to-agent (A2A).
- Shared agent memory, Mem0 and similar providers: durable facts belong on
  records through registered commands.
- Slack approvals (Q5).
- Steps that need a browser, such as connecting QuickBooks or uploading a file.

## Risks

- MCP spec churn: two protocol versions, 2025 and 2026-07-28, run side by side for at
  least a year.
- An agent's model reads tenant data under its own provider's terms, including
  invoices and customers for the roles that can see them. The consent page says so,
  and Admins can turn agents off.
- A generic card shows a command's input, not its effect. A person may approve
  something they do not fully picture. Preview hooks stay the upgrade where that
  matters.
- A generic proposal has no version token, so the check at commit is whatever the
  command already does.
- `risk` metadata is not usable yet: 200 of 203 commands say `mutable` and none says
  `external` (2026-12-25), though MGR pushes to QuickBooks. It does not matter while
  every write needs approval. Skipping approval for any write needs an honest pass
  first.
- A token sent straight to the Supabase API can read anything its person's
  roles can read, including hidden operations. `agentHidden` holds on MGR's own
  surfaces; the person's roles are the hard ceiling.
- The hook rests on how Auth loads a token's session, not on a documented
  promise. `tests/agent-access.test.ts` pins it, but only against the local Auth
  image. Re-run that test whenever Auth is upgraded.
- If the hook errors, every sign-in fails, not only agents'. It touches only the
  JSON to keep that unlikely. Local stacks need the migration before they start
  with the hook on.
- Hosted order matters: apply the migration, turn the hook on, confirm it, and only
  then turn the OAuth server on. With the OAuth server on and the hook off, the
  account takeover is open. The reads fail closed.
- The project must use asymmetric signing keys. With HS256, `getClaims` falls
  back to Auth, which refuses an agent token, so agents could not connect.
