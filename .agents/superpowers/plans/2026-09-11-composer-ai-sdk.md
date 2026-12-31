# Ask MGR: complete application chat (AI SDK)

**Status:** partly built. Staff chat, streaming, server history and one previewed write (`record_movement`) shipped in #315, #320 and #400. The open work is below. The contract is `.agents/superpowers/specs/2026-09-07-mgr-ai-chat-design.md`.

**Target:** a person can ask, find records, settle an ambiguity, review a change, confirm it, and carry on from the real result, for every eligible operation in MGR. One working slice is a checkpoint, not completion.

## Owner decisions

- Use AI SDK Core and Vercel AI Gateway. `ai` and `@ai-sdk/react` are approved. Do not add a direct Anthropic or OpenAI adapter.
- Ship one conversational path. The keyword router and the no-model command picker are deleted; do not revive them as a fallback.

## Open work

1. **Coverage map.** Trace every shipped screen action, dialogs and corrections included, to its registered operation and role. Mark each as ready, needs a preview, needs backend work, or UI-only with a reason. Derive roles and schemas from the registry, not a hand-kept copy. "Every operation" does not mean "every operation a model can see today".
2. **More previewed writes, batch by batch** (next section).
3. **Resume after commit.** The model does not see the committed result, so a follow-up starts without it. Feed it the server-recorded outcome. Never replay the original request as a new instruction.
4. **Save proposals, tool outcomes and choices** through registered operations. Today a reload loses an uncommitted proposal. Keep old text conversations readable. Do not use localStorage or process memory as the record.
5. **History (shipped).** Recent chats reopens the signed-in person’s earlier conversations in this brewery as text only.
6. **One active turn per conversation**, in order. The server does not enforce this today.
7. **Shared per-brewery rate and spend admission.** Reserve budget atomically before generation and settle usage after. Counters inside one process do not count. The spend part waits until a second brewery uses Ask MGR (owner, 2026-12-26).
8. **Provider data handling.** Make Ask MGR use only providers that keep none of its data, before staff can use it (owner, 2026-12-26). The code does not ask for this yet.
9. **Ambiguity evaluation.** Test the design's six golden phrases through the real prompt and tools. Add a complete, unambiguous counterpart for each, so needless questions fail too. Putting a phrase in a unit test's name is not a model evaluation.
10. **Customer portal chat** (below).

## Coverage batches

| Batch | Coverage |
| --- | --- |
| Daily work | Today, record search, current work and linked destinations |
| Commercial | Customers, ship-tos, pricing, orders, confirmation, invoices, buyer questions |
| Warehouse | Inventory, bins, allocations, picks, shipping, transfers, receiving, purchasing |
| Production | Recipes, batches, brew day, cellar, readings, packaging, materials, planning |
| Taproom and fleet | Counts, taps, keg events, balances, supported corrections |
| Administration and compliance | Catalog, locations, settings, reports, filing, integrations |

For each batch:

- Review which reads may leave MGR through Gateway. Filter credentials and integration state.
- Give each write its own registry-owned preview and transactional recheck, then widen `preview_command` beyond movements.
- Keep a compound action in its existing atomic command. Use the declared correction flow.
- Reuse the shared review card. **Open as form** carries the known fields; a field it cannot carry must be named, not dropped.
- Update the guide in the same change.

A link to an ordinary form is a recovery path or a named UI-only boundary. It does not count as a finished chat write.

## Portal chat

- History belongs to the exact customer account. Never reuse staff scope or brewery-wide customer access. Today a conversation is keyed only by author and brewery. A buyer who switches customer accounts in one brewery would otherwise reopen the previous account's prices.
- Only `portal_*` operations are allowed: shopping and catalog, draft editing, submission, orders, invoices, questions and account workflows.
- Prove that staff-only quantities, costs, tank and recipe data, other customers and staff conversations cannot reach portal tools, history or output.

## Experience rules

- Current page context is a hint. It is never authorization and never replaces reading the record.
- When several records match, offer the real choices. Do not walk a person through fields their message already gave.
- Keep the assistant's explanation separate from the confirmed data. Name the actual verb on the button. An edit needs a new preview.
- Stop ends generation. It never reverses a submitted command, and an interrupted answer never reads as complete.
- After a commit, show the receipt and the next useful actions, and refresh the page's data. Today only the receipt shows.
- Suggested prompts fit the person's role and current area. Today everyone gets the same three.
- Follow new output only while the person is near the bottom.
- When chat is unavailable, say so and link to the ordinary screens.

## Done when

- A follow-up keeps its context and reads current data. No invented units or records.
- Text or tool approval alone never writes. A stale, edited or dismissed proposal cannot commit. A double click commits once.
- A connection lost during commit recovers its outcome under the same request.
- Changing person, brewery, role or customer clears old output and refuses late responses.
- A missing, failing or over-budget Gateway gives a plain recovery state.
- Every eligible operation works in chat, and every UI-only exception is named and reviewed.

## Rollout

- CI makes no real model calls.
- Before enabling real data, run a bounded Gateway evaluation with synthetic brewery data. It needs the owner's explicit approval. Record task completion, useful questions, wrong proposals, latency and cost.
- Staff inventory first, then the batches, then the portal. A rollback turns AI off and deletes no history.
- Before a paid evaluation or enabling this, the owner has to choose the model and the monthly budget on the Vercel account.

**Out of scope:** voice, Slack chat execution, autonomous background agents and unsolicited actions.
