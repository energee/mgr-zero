# Dreaming maintenance

2026-12-22 · `33c876f9d55d980d918a632dcf086c221f3db074` · all rules

Inspected 20 targets. Last full audit: 687/899 files, 20/20 high risk.
Confirmed / adjudicated: 8/8. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 5 | 5 | 5 | 0 | 0 | 0 |
| P3 | 23 | 18 | 20 | 2 | 0 | 0 |
| P4 | 4 | 3 | 4 | 0 | 0 | 0 |

Full reviews with read receipts: 679/899 current files. Older inspection counts include self-reports.

Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.

Private triage pending: P2 · run 50980347507-1.

## Findings by severity

- P2 C3 CON-008 · pos-format-price-display · verified · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · verified · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location · verified · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-status · verified · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · verified · last seen 2026-12-22
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-005 · location-name-validation · verified · last seen 2026-12-22
- P3 C3 DUP-002 · location-use-list · verified · last seen 2026-12-22
- P3 C3 CON-005 · qbo-credit-memo-push-eligibility · verified · last seen 2026-12-22
- P3 C3 CON-002 · format-component-quantity-scale · verified · last seen 2026-12-22
- P3 C3 CON-002 · format-bom-quantity-scale · verified · last seen 2026-12-22
- P3 C3 DUP-005 · keg-fee-cents-validation · verified · last seen 2026-12-22
- P3 C3 CON-004 · square-sale-expected-consumption · verified · last seen 2026-12-22
- P3 C3 CON-008 · square-revision-line-identity · verified · last seen 2026-12-22
- P3 C3 CON-008 · square-sale-revision-line-identity · verified · last seen 2026-12-22
- P3 C3 CON-002 · square-expected-consumption-display · verified · last seen 2026-12-22
- P3 C2 CON-005 · location-name-validation · observed · last seen 2026-12-22
- P3 C3 CON-002 · format-row-quantity-precision · verified · last seen 2026-12-22
- P3 C3 DUP-005 · slack-channel-id-validator · verified · last seen 2026-12-22
- P3 C3 CON-008 · driver-route-refused-checkin-count · verified · last seen 2026-12-22
- P3 C3 CON-005 · personal-notification-reasons · verified · last seen 2026-12-22
- P3 C3 CON-008 · refused-beer-awaiting-check-in · verified · last seen 2026-12-22
- P3 C3 DUP-002 · personal-notification-reasons · verified · last seen 2026-12-22
- P3 C3 CON-005 · credit-memo-push-after-local-sale-payment · verified · last seen 2026-12-22
- P3 C3 CON-008 · contract-inactive-material-edit · verified · last seen 2026-12-22
- P3 C3 CON-002 · contract-quantity-storage-minimum · verified · last seen 2026-12-22
- P3 C3 CON-008 · inactive-material-contract-display · verified · last seen 2026-12-22
- P4 C3 DUP-003 · keg-count-pluralization · verified · last seen 2026-12-22
- P4 C3 ARC-008 · pick-sheet-fixture-chips · verified · last seen 2026-12-22
- P4 C3 CON-008 · material-on-hand-unit-plural · verified · last seen 2026-12-22
- P4 C3 ARC-008 · new-order-snapshot-adapter · verified · last seen 2026-12-22

Blind agreement (public): 30 unique; both in the same group 2, A only 15, B only 13, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability vs last comparable run: 4 repeated, 26 added, 28 missing; 4 unchanged assessments, 0 changed. Persistence (consecutive blind confirmations): 2 at 1/3, 0 at 2/3, 0 at 3/3.

Shadow mode — no issue creation
