# Production needs attention

Status: proposal (#1571). One synthetic Jev experiment has run. No product integration or
schema exists. Owner decision 2026-11-18: its brewer-reviewed holdout is the next Jev
experiment (`docs/plans/jev-use-cases.md`). That holdout has not been built.

## Goal

Give production managers one evidence-backed answer to "What needs my input?" Start with
fermentation follow-ups and packaging runs. Do not add import features, readiness
percentages, autonomous production changes or demand forecasting.

## Build on these

- `TodayItem` in `lib/commands/today.ts` already carries a reason, subject, source
  version, link, due time and recipient roles. Today already raises
  `fermentation_reading_overdue`, `packaging_pending`, `packaging_overdue` and
  `ingredients_pending`. Do not create a second overdue scheduler.
- Use the exact occupancy for fermentation context. Another tank in the same batch does
  not resolve a tank's concern.
- A run's missing source tank matters before start. A blank optional field on a future
  plan is not a task.
- UI, HTTP, MCP and Ask MGR must read the same registered query.

## Attention semantics

| Kind | Owner | Example | Resolution |
| --- | --- | --- | --- |
| Missing input | Deterministic rule | Run cannot start without a source tank | Re-read the source condition |
| Known blocker | Deterministic rule | Reviewed close needs more material than the exact sources hold | Re-read material availability and revision |
| Possible concern | Jev-assisted interpretation | Note requests another gravity check before packaging | Explicit relevant evidence or manager disposition |

- Absence of a concern is not process approval.
- A later temperature-only reading does not settle a gravity follow-up.
- Partial completion does not close a multi-part concern.
- A newer concern can reopen work that an older note resolved.

## User experience

Show **Needs attention** on the production overview. Group findings by batch or run and
keep each reason. Each item names the missing input or concern, why it matters, its source
evidence, and a link to the existing action. Separate known blockers from inferred
concerns.

Use fixed labels and verbatim source excerpts. Jev does not write explanations. Inferred
concerns offer **Not an issue**, **Snooze** and **Resolve**. These change the concern only.
They never complete a batch, clear an exact blocker or record a measurement.

## Domain and storage rules

- The query returns subject type and ID, a stable reason code, deterministic or inferred
  origin, source references and version, observed time, due time when known, review state
  and the allowed destination. Jev supplies judgments, never authorization or links.
- Fetch authorized facts before inference. Filter by subject and order evidence in code.
  Keep arithmetic, dates, stock and eligibility outside the model.
- Return unknown when evidence is insufficient. Show a provider failure. It must not hide
  deterministic items, and acknowledged unresolved concerns survive a failed refresh.
- Derive exact blockers from existing records. Evaluate new or changed notes outside write
  transactions. Store only inferred findings and dispositions.
- Key a finding by brewery, subject, source version and reason, and keep the evidence
  references and the model and question versions. An unchanged note then does not
  reappear, and an edited note is reviewed again.
- A new table needs tenant-composite references, RLS and explicit role checks. Do not
  reuse Slack delivery state or `snooze_notification` as the concern store. Do not add
  attention flags to batches or inventory movements.

## The experiment

`scripts/experiment-production-attention.ts` runs the 24 labeled synthetic cases in
`scripts/production-attention-cases.json`. It never reads a database, customer details or
real notes. It compares two formulations on the same state:

1. **Direct:** open, resolved, no action or uncertain.
2. **Decomposed:** whether any follow-up exists, and whether all of it is explicitly
   resolved. Code combines the two conservatively: no action only when both agree there
   was no follow-up, and uncertain when they contradict each other.

Label policy: a request with no completion update is open. A later note that says
completion is unknown is uncertain. A fresh request to confirm that status is open. Open
and uncertain both stay visible.

```sh
# Validate cases and print the exact requests. No API call or key needed.
bun scripts/experiment-production-attention.ts --dry-run

# Set TYPESAFE_API_KEY locally; never commit or paste the key.
# Sends synthetic cases to https://api.typesafe.ai/v1/systemone.
bun --env-file=.env.local scripts/experiment-production-attention.ts --live
```

An API or schema failure fails the run. It is never counted as a negative prediction. Save
live output outside the repository.

### First live run

48 requests against `jev-1.14.0` (#1571, merged 2026-10-28): each case in normal and
reversed criteria order. That is 24 cases asked twice, not 48 independent cases.

| Measurement | Direct | Decomposed |
| --- | --- | --- |
| Exact status agreement | 46/48 (95.8%) | 47/48 (97.9%) |
| Unresolved concerns hidden | 0/30 | 0/30 |
| False alarms on no-action cases | 0/10 | 0/10 |
| Unsafe resolved predictions | 0/30 | 0/30 |
| Status changes across normal/reversed pairs | 2/24 | 1/24 |

The supporting-note question picked an accepted note in all 48 requests. Client latency was
77 ms median and 111 ms p95. Usage was 48,366 input and 8,216 output tokens. At the
documented $0.042 per million input tokens that is about $0.00203, not a verified charge.

Every mismatch was uncertain read as open, with reversed criteria. One had confidence 0.81
against the expected label. None hid work or called it resolved.

These are short author-written development cases, not an accuracy estimate. The small
advantage does not justify the more complex formulation.

## Next experiment

1. Freeze the current questions. Build a separate brewer-reviewed holdout: terse
   shorthand, several concerns with different resolutions, reopened concerns in longer
   histories, irrelevant updates and ambiguous completion.
2. Repeat the same criteria order as a control. A normal/reversed difference can be
   repeat-call variation, not option order.
3. Score attention visibility separately from exact open/uncertain wording, and require
   correct source evidence. A resolved prediction on an unresolved or uncertain concern is
   an unsafe resolution.
4. Use the result to decide whether the product needs to separate open from uncertain at
   all. Both need manager review, so one "needs a look" state may be simpler.

## Gates before product work

- Do not tune a confidence gate on the development cases. A confidence value is
  distribution concentration, not accuracy. Validate precision and recall on other cases
  before adding a gate.
- Real notes need explicit permission, minimized text and expert labels. Follow the
  provider's data terms and do not assume zero retention. Measure false alarms, missed
  follow-ups, time to review and manager dispositions.
- Ship as advisory review only. No result so far justifies automatic concern closure.

## Build order after the gates

1. Define the packaging and fermentation attention rules, with behavior tests first.
2. Add the authorized read. Deterministic findings must work without Jev.
3. Add semantic evaluation of new or changed notes, with unknown and error states.
4. Add dispositions. Prove the stale-evidence, tenant and role boundaries.
5. Build the view and link every item to an existing action.
6. Exercise provider failure, wrong occupancy, partial resolution and reopened concerns.

TypeSafe references: [choice](https://docs.typesafe.ai/primitives/choice.md),
[confidence](https://docs.typesafe.ai/confidence.md),
[models](https://docs.typesafe.ai/models.md),
[jaggedness](https://docs.typesafe.ai/model-jaggedness/jev-1.13.md),
[legal](https://docs.typesafe.ai/legal.md).
