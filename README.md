# Dreaming maintenance

2026-12-22 · `33c876f9d55d980d918a632dcf086c221f3db074` · all rules

Inspected 20 targets. Last full audit: 687/899 files, 604/732 high risk.
Confirmed / adjudicated: 8/8. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 9 | 7 | 6 | 2 | 0 | 0 |
| P3 | 20 | 19 | 19 | 1 | 0 | 0 |
| P4 | 0 | 0 | 0 | 0 | 0 | 0 |

Full reviews with read receipts: 679/899 current files. Older inspection counts include self-reports.

Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.

Private triage pending: P2 · run 50980347507-1.

## Findings by severity

- P2 C3 REL-001 · draft-edit-release-identity · verified · last seen 2026-12-22
- P2 C3 REL-001 · staff-draft-edit-release-attribution · verified · last seen 2026-12-22
- P2 C2 CON-002 · replenishment-suggested-quantity · observed · last seen 2026-12-22
- P2 C3 DOC-001 · one-way-keg-fee-draft-repricing · verified · last seen 2026-12-22
- P2 C3 CON-008 · default-taproom-sale-channel · verified · last seen 2026-12-22
- P2 C3 CON-005 · destination-state-validation · verified · last seen 2026-12-22
- P2 C3 CON-008 · brew-day-whirlpool-rest-target · verified · last seen 2026-12-22
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 CON-005 · new-order-duplicate-sku · verified · last seen 2026-12-22
- P3 C3 CON-002 · taproom-par-gap-precision · verified · last seen 2026-12-22
- P3 C3 CON-002 · shortfall-total-precision · verified · last seen 2026-12-22
- P3 C3 CON-002 · staged-put-back-precision · verified · last seen 2026-12-22
- P3 C3 CON-005 · order-line-unique-sku · verified · last seen 2026-12-22
- P3 C3 CON-002 · shortfall-quantity-sum · verified · last seen 2026-12-22
- P3 C3 CON-005 · movement-destination-state · verified · last seen 2026-12-22
- P3 C3 DUP-005 · typed-exponent-notation-check · verified · last seen 2026-12-22
- P3 C3 DUP-002 · hand-entered-movement-types · verified · last seen 2026-12-22
- P3 C3 DUP-005 · decimal-notation-validation · verified · last seen 2026-12-22
- P3 C3 CON-005 · brew-pull-amount-notation · verified · last seen 2026-12-22
- P3 C3 CON-002 · brew-knockout-barrel-scale · verified · last seen 2026-12-22
- P3 C3 CON-005 · brewery-license-kind · verified · last seen 2026-12-22
- P3 C3 CON-002 · brew-knockout-barrel-precision · verified · last seen 2026-12-22
- P3 C3 CON-005 · brew-process-reading-validation · verified · last seen 2026-12-22
- P3 C3 CON-008 · state-license-kind-display · verified · last seen 2026-12-22
- P3 C3 CON-002 · short-pick-missing-quantity · verified · last seen 2026-12-22
- P3 C3 REL-001 · sheet-close-during-command · verified · last seen 2026-12-22
- P3 C3 CON-005 · bin-move-finished-goods-precision · verified · last seen 2026-12-22

Blind agreement (public): 26 unique; both in the same group 2, A only 12, B only 12, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 2 at 1/3, 0 at 2/3, 0 at 3/3.

Issue rules: DUP-002
