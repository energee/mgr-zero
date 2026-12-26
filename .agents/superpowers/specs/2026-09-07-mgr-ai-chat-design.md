# MGR — AI chat design (Ask MGR)

**Goal:** a person can read and write anything MGR does through chat, and nothing the model says changes state until a person clicks the verb.

**Status:** staff chat is built, with one previewed write: `record_movement`. Only MGR super admins can use it since 2026-11-21 (#1912). Hosted verification is open: #329 and `docs/operations/ask-mgr-hosted-verification.md`. Unbuilt work: `.agents/superpowers/plans/2026-09-11-composer-ai-sdk.md`. What people see: `content/docs/staff-guide.mdx#ask-mgr`.

## 1. One rule

**The language layer is a client of the command registry, not a privilege tier.** It holds the caller's `Ctx`, sees only operations the caller's role can run, and emits a command name and input. The server previews. The person commits.

What follows:

- There is no chat-only shortcut. Coverage grows by registering commands, never by widening the model's access.
- A customer context sees only `portal_*` operations.
- `lib/agent/operations.ts` decides what a model can discover, for Ask MGR and MCP alike. A definition opts out with `agentHidden`: CSV import, invitations, role changes, integration connections, link proofs, and other steps that only the screen can call correctly.
- Forms stay first-class. A model outage, a rate limit or a timeout never blocks the write path.

## 2. Registry contract

`defineCommand` carries these fields (`lib/commands/registry.ts`). `defineCommand` fills most defaults, so an omitted field is not an error. `compensation` is the exception: `tests/command-undo.test.ts` requires it.

| Field | Meaning |
| --- | --- |
| `risk` | How serious the write is. It sets review color, never permission. |
| `requiresConfirmation` | True for every write Ask MGR may propose. A `preview` without it throws. MCP proposals do not need it, because a person always approves them. |
| `preview` | Server-computed effects and warnings. Without one, Ask MGR cannot propose the write. A preview never invents a document number; it reads "assigned on commit". |
| `compensation` | One sentence on how the write is undone. There is no generic Undo. |
| `idempotency` | `dedupe` or `online_only`. |
| `offlineReplay` | True only when a repeat is safe (see Program 15 below). It throws without `dedupe`. |
| `atomicity` | `single_row`, one `rpc`, or a named exception. |

**Offline outbox (Program 15).** A write may wait in the browser only when it has durable request dedupe *and* is safe without re-reading stale state. `record_fermentation_reading` qualifies. `record_pick` and `record_movement` do not, because stock may have changed. `lib/composer/offline-policy.ts` holds the list. Chat messages are never queued.

## 3. Preview → commit

- `preview_command` is internal. It validates input, checks the role and runs the target's `preview` hook. It never calls the handler. Models cannot call it.
- The preview token is a row in `private.command_previews`. It lasts ten minutes and is bound to the person, brewery, conversation, command and exact input.
- Commit recomputes the proposal under the ledger lock and compares facts, effects and warnings. Any difference returns 409 "preview changed; preview again" and writes nothing.
- A chat commit without a token is refused. Only forms may commit unpreviewed.
- An uncertain commit keeps its request id for an exact retry. Never rebuild a pending commit from model text.
- **The card renders only the server's preview.** Model text is conversation, never the thing being confirmed. This is the prompt-injection defense: customer notes, PO text and chat messages reach the model, and the worst it can do is propose something a person then reads in canonical form and declines.
- Replies never load images and show links as plain text. A link or image could carry brewery data out in its URL.

## 4. The loop

- Queries run inside the loop under the caller's `Ctx`, with capped results, so the model cannot pull a ledger. A truncated result says so and must never be summed as a total.
- Each write stops as one proposal with one verb click. No batch approval, no auto-commit setting, no "do the rest", and no generic "run any command" tool.
- The model never fills a risky blank. The server derives sign, delta and units.
- `app/api/chat/route.ts` and `lib/chat/agent.ts` never hold a service-role client.

**Ambiguity asks a short question and produces no proposal.** These six phrases are the golden set:

- "Blew a half of Hazy": resolve the exact product, package and taproom. "Half" may mean a half-barrel keg, half a keg, or 0.5 bbl.
- "We're out of Pils": a counted zero, or subtract one keg?
- "Return a keg": beer return and credit, empty keg return, or deposit refund?
- "Received 40 bags of 2-row": resolve PO or vendor, purchase-unit factor, counted quantity and required lot.
- "Gravity 1.012 FV3": resolve the open occupancy and show SG and °Plato.
- "Ship it" and "same as last week": re-check order identity, ship-to, price, active SKU, permission and current order state.

No test covers them yet. See the plan.

## 5. Attribution and history

- Every chat commit records `origin = 'chat'` and the conversation id in `private.command_requests`, so a write is always attributable to the person who clicked.
- Conversations are server-owned because the loop's context is the history. `private.chat_conversations` and `private.chat_messages` are reached only through functions that check the author.
- History holds text and committed results. An uncommitted proposal is not saved, so a reload loses it.

## 6. Operating limits

- Transport is the AI SDK through Vercel AI Gateway. The owner chose it over a direct Anthropic or OpenAI client.
- How the model is chosen: `docs/operations/ask-mgr-hosted-verification.md`.
- `app/api/chat/route.ts` and `lib/chat/agent.ts` hold the token, step, body, row and character limits. Retries are off, so a credit or access denial is shown and not repeated.
- Admission is per person, shared with `/api/command`. There is no per-brewery rate or spend cap. Before staff can use Ask MGR, set one monthly budget on the Vercel account that pays for it (owner, 2026-12-26; the amount is not chosen). Add a per-brewery cap when a second brewery uses it.
- Never log prompts, results or tenant data.
- Ask MGR must use only AI providers that keep none of its data (owner, 2026-12-26). Nothing in the code asks for that yet, and an Admin can pick any Gateway model. Build it before staff can use Ask MGR.

## 7. Surfaces

- **Staff:** a panel opened from the header or ⌘K. An unconfigured model explains itself and leaves forms usable. Do not bring back the keyword router.
- **Portal:** not built. It needs history scoped to the exact customer account.
- **Portal schedule (ai-chat plan Task 10):** built. `portal_schedule` shows buyers planned batches as brand and expected week, and nothing else: no volume, recipe, tank or lot. It lists only upcoming batches, and marks whether each brand is on the buyer's list. It is a view over upcoming batches, not a customer policy on `batches`.
- **Slack:** the #mgr channel bot is a separate assistant (`docs/plans/agent-access.md`). It submits proposals that a person approves in MGR. Slack users cannot approve.
- **Voice:** deferred.
