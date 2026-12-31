# Jev use cases in MGR

Status: a ranked list, not a build plan. Use case 20 is built
(`docs/plans/jev-suggestions.md`). Use case 23 was built in plain code, without Jev
(`docs/plans/near-duplicate-names.md`). Nothing else here is built. Each other case needs
its own experiment and owner approval.

Staff write free text that MGR's code cannot read: order notes, cellar notes, receipt
notes, buyer questions. Sometimes that text holds a request or a problem that no field
shows. Jev could point staff at it.

Jev answers only fixed-choice questions: code supplies the options, and Jev returns one
option key with a probability for each. It writes no text. A "quote" is a stored note that
code offered as an option and Jev picked.

## The governing rule

- Code owns facts, missing inputs, blockers, authorization and navigation.
- Jev only flags a *possible* concern, with a fixed label and the source text verbatim.
- Staff dispose of a flag: **Not an issue**, **Snooze** or **Resolve**. That changes the
  flag only, never an order, batch, count or report.
- A disposition attaches to the source version. An unchanged note does not come back, and
  an edited note is reviewed again.
- A failed flag check is shown. It never hides a deterministic item.
- Experiments run offline on synthetic cases first. Real brewery text is sent only with
  explicit permission.

## Flags on stored notes

Jev only flags. It never changes what the **Stays deterministic** column lists. A false
alarm costs one dismissal, and a miss leaves things as they are today, unless the row says
more.

| # | Text Jev reads | User | Flag | Stays deterministic | Value | Risk |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `fermentation_readings.note`, `packaging_runs.note` | Production manager | Open, resolved, no action, uncertain | Blockers, missing inputs, readings, eligibility | H | L |
| 2 | `orders.note` (staff or portal buyer), with the order's line names | Sales, Admin | May ask for something the lines don't show | Lines, quantities, prices, ATP, confirm | H | L |
| 3 | `receipts.note`, `purchase_orders.note` | Purchasing | May report damage, a short or a substitution. A miss leaves a vendor credit unasked. | Received quantities, lots, costs, QuickBooks Bill | M | L |
| 4 | A customer's recent order notes and delivery refusal notes | Sales, Admin | Dropped, see below | | | |
| 5 | `volume_adjustments.note` beside its `reason` | Cellar, Admin | May not match the chosen reason. A miss leaves a wrong category. | Barrels, reason, removal class, tax treatment, TTB report | M | M |
| 6 | `invoice_questions.body` (portal buyer) | Admin, Sales | One topic: pricing, short or missing item, keg deposit, payment, other. A wrong topic still lists the question. | Invoice totals, payments, `resolve_invoice_question` | L–M | L |
| 7 | The refusal note on `confirm_delivery` | Warehouse, Production manager | May describe a quality problem | Refused quantities, reorder draft, stock | M | L |
| 10 | `deliveries.note`, `routes.note` | | May change future deliveries | | M | |
| 11 | `keg_events.note` | | May describe a lost or damaged keg | | M | |
| 12 | `batches.note`, `recipe_versions.note` | | May describe an unrecorded recipe deviation, which affects batch cost | | M | |
| 13 | `material_counts.note`, `material_movements.note` | | May describe an unrecorded write-off | | M | |
| 14 | `stock_transfers.note`, `stock_transfer_lines.note` | | May report a short or damage on arrival | | L–M | |
| 16 | `agent_proposals` command and input (no rationale is stored today) | | Agree, contradict, unclear | | M | |
| 18 | `brand_approvals.note`, `brewery_state_licenses.note` | | May mention a deadline that has no date field. Compliance: defer like 5. | | M | |
| 19 | `report_filings.note` | | May describe an amendment. Compliance: defer like 5. | | M | |
| 26 | Finished-goods movement note and its `type` | | Match, mismatch, unclear. TTB-adjacent: defer like 5. | | M | |

Use case 4 is dropped. Per-customer allocations were never built; ceilings replaced them
(`docs/plans/release-pool-and-ceilings.md`), so there is no allocation screen to annotate.

## Suggested values

Shown as described in "Suggestions in forms" below.

| # | Text Jev reads | Jev picks from | Value | Note |
| --- | --- | --- | --- | --- |
| 8 | A CSV or Lolev name that matched nothing | Existing names | M (onboarding only) | A wrong pick merges two records. Staff confirm each one. |
| 9 | TTB fanciful names when they repeat (`docs/plans/cola-search.md`) | The brewery's COLAs | L | A wrong pick fills the wrong COLA. Staff already pick by hand. |
| 20 | Material name | `MATERIAL_CATEGORIES` | H | Built |
| 21 | Square item and variation name (`list_pos_variations`, `queued`) | The brewery's SKUs, poured formats, Ignore | H | A wrong map skews taproom variance, not TTB; reversible |
| 22 | CSV header and sample cells | The file's headers, No column | M–H | Labels and keys already match regardless of capitalization; preview and validation stay |
| 23 | New customer, vendor, material or brand name | Close existing names | M | Built in code, no Jev |
| 24 | CSV cell for a fixed field ("Net 30 days") | `CUSTOMER_TYPES`, `PAYMENT_TERMS` | M | Terms move due dates; staff confirm every value |
| 25 | New brand style | Existing styles, new style | L–M | |
| 27 | Command palette query | Pages the user's roles already allow | L–M | Jev ranks only destinations code allows |
| 30 | Mash or fermentation step name | Step kinds | L | The kind only changes display text |

## Not in the product

| # | Text Jev reads | Output | Value | Note |
| --- | --- | --- | --- | --- |
| 15 | Agent eval answers | The rubric's labels | H | `applyJudgement` in `lib/mgr/agent-eval-score.ts` is the hook. No Jev call is wired to it. Waits on #329. |
| 17 | `content/docs` paragraph and the operation's description | Agree, contradict, unclear, in CI | L–M | |
| 28 | PR body | Open `TODO.md` items, none, in CI | L | Warns when the `TODO:` line was forgotten |
| 29 | `agent_session_notes.body` (friction) | Operation names, other | L | Lets the public report count by operation without note text |

## Blocked and rejected

| Idea | Why not |
| --- | --- |
| Jev suggests a QuickBooks customer or item mapping | `lib/qbo.ts`: "MGR never matches or preselects by name" (#1515). A suggestion is a preselect, and it is money. The owner would have to reverse that first. |
| Jev reads vendor invoices, customer notes or received email | MGR stores none of them. That needs an ingestion path first. |
| Jev suggests allocation numbers or demand | Numbers must be explainable and reproducible. |
| Jev computes TTB quantities, tax treatment or removal class | Compliance arithmetic and classification are code and staff decisions. |
| Jev prices lines, sums invoices or matches payments | Money is deterministic. |
| Jev auto-closes a concern or completes a task | No unsafe resolves on 24 cases is not permission to close work. |
| Jev drafts and sends a buyer or vendor reply | It would write without staff confirmation. |
| Jev decides who sees an item or where a link goes | Authorization and navigation belong to the registry and roles. |
| Jev replaces Ask MGR's model | Ask MGR is a tool-using agent. Jev only chooses among given options. |
| Jev reads label images | Image input was not trialed. |

## Suggestions in forms (owner decision, 2026-11-18)

- A suggestion is muted placeholder text that Tab accepts. It shows only in an empty
  field, and only when one option clears the threshold set by that case's experiment.
- Typing or choosing another value replaces it. With no suggestion, Tab moves focus as
  usual. Escape is left alone, because it closes the sheet the form sits in.
- The request goes out when the source field loses focus. The form never waits for Jev.
- Screen readers hear the suggestion and the Tab hint through `aria-describedby`.
- On a bulk screen (21 and 22), each row's picker shows its own suggestion.
- A failure shows no suggestion, and the field behaves as it does today.
- Extend the existing controls. Do not add a new one.
- Each case times Jev before any build. Over 1.5 s at p95, stop: the user has already picked.

## Owner decisions (2026-11-18)

1. **Choose the provider first.** Before a new experiment, run the same synthetic cases on
   Jev and on a model behind the AI Gateway, and read TypeSafe's data terms. A second
   vendor needs a measured reason. (The owner skipped the comparison for use case 20.)
2. **Production attention goes first.** Its brewer-reviewed holdout is the next
   experiment. Order notes come second.
3. **Cellar loss notes wait.** Use case 5 is deferred until two other cases pass their
   experiments, because it sits next to TTB data. The order is production follow-ups,
   order notes, receipt and PO notes, release allocation notes (since dropped, see use
   case 4).
4. **Use case 4 reads two kinds of note:** order notes and delivery refusal notes. The use
   case has since been dropped.
5. **Synthetic cases only for now.** No real brewery text goes to any provider until #329
   (model credits) and the provider's data terms are settled. The later exception is
   material names, which a brewery consents to send by turning on its own switch
   (`docs/plans/jev-suggestions.md`).

## Experiments and pass bars

| Case | Experiment | Pass bar | Integration |
| --- | --- | --- | --- |
| 1 Production follow-ups | "Next experiment" in `docs/plans/production-attention.md` | No hidden concern and no unsafe resolve on the holdout. The supporting note is right in every flagged case. | The query proposed there |
| 2 Order notes | 20–30 synthetic notes with line names: requests the lines show, requests they don't, delivery instructions, pleasantries, negations, an injection attempt | No missed "asks for more". At most one false alarm in ten no-concern cases. The quote is verbatim. | One query for an order's current note version. The order and confirm screens show the quote and dispositions. `confirm_order` does not change. |
| 3 Receipt and PO notes | 20 synthetic notes: damaged, short, substituted, routine, negated | As order notes | The flag shows on the receipt and the vendor page. Receiving, costs and the Bill do not change. |
| 5 Cellar loss notes | 20 synthetic adjustment notes, each with its reason; half disagree. A brewer reviews every label. | No missed mismatch. At most one false alarm in ten. | A flag on the adjustment row. Staff correct it through existing commands such as `reattribute_loss`. Jev never proposes the new reason. |

## Shared plumbing

- **Experiment shape:** a script with `--dry-run` and `--live` that asks in both criteria
  orders, as the material-kind experiment did (`jev-suggestions.md`, Results). Compare with
  a plain-code baseline first.
- **Client:** `experimental_decide` from the AI SDK with `resolveDecisionModel`. Do not
  copy the production experiment's `fetch`.
- **Reads:** one `defineQuery` operation serves the UI, `/api/command`, MCP and Ask MGR.
  Chat notifications project Today, so a flag that reaches Today needs no new delivery
  code to reach Slack, but must be added to `today_live_reasons()`,
  `lib/chat/contracts.ts` and the `reason` checks.
- **Flag and disposition store: not built.** `docs/plans/production-attention.md` has its
  rules. Build it once and reuse it for every flag.
- **A visible failure state for flags: not built.** Ask MGR has one
  (`lib/chat/provider-failure.ts`); its fit for flags is unchecked.

## Open questions for the owner

1. Should open and uncertain show as one "needs a look" state? The production-attention
   holdout should inform this.
2. Who pays for live experiment runs, and is that the same decision as the model credits
   in #329? The product path uses each brewery's own key.
