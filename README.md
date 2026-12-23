# Dreaming maintenance

2026-12-23 · `a96c7d94add8a8e0a8c11828cbab6ad8c16c520b` · all rules

Inspected 20 targets. Last full audit: 649/906 files, 20/20 high risk.
Confirmed / adjudicated: 15/15. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 1 | 1 | 1 | 0 | 1 | 0 |
| P3 | 12 | 4 | 12 | 0 | 0 | 0 |
| P4 | 10 | 7 | 10 | 0 | 0 | 0 |

Full reviews with read receipts: 644/906 current files. Older inspection counts include self-reports.

Private triage pending: P3 · run 51269837136-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-008 · pos-format-price-display · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-005 · sku-upc-omission · resolved · verified 2026-12-23 via #2332 · last seen 2026-12-22
- P2 C3 CON-008 · square-sale-mapping-label · resolved · verified 2026-12-23 via #2343 · last seen 2026-12-23
- P2 C3 CON-009 · contract-material-options · resolved · verified 2026-12-23 via #2349 · last seen 2026-12-23
- P2 C3 CON-004 · invoice-mixed-closure-paid-state · verified · last seen 2026-12-23
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-005 · location-name-validation · verified · last seen 2026-12-23
- P3 C3 DUP-002 · location-uses-list · verified · last seen 2026-12-23
- P3 C3 CON-002 · pick-sheet-quantity-totals · verified · last seen 2026-12-23
- P3 C3 CON-008 · pos-source-revision-line-identity · verified · last seen 2026-12-23
- P3 C3 CON-005 · brewery-license-kind-options · verified · last seen 2026-12-23
- P3 C3 CON-008 · state-license-kind-display · verified · last seen 2026-12-23
- P3 C3 CON-005 · location-name-validation · verified · last seen 2026-12-23
- P3 C3 CON-005 · ship-to-label-validation · verified · last seen 2026-12-23
- P3 C3 CON-002 · pos-expected-consumption-precision · verified · last seen 2026-12-23
- P3 C3 CON-002 · contract-quantity-scale · verified · last seen 2026-12-23
- P3 C3 CON-005 · credit-memo-push-eligibility · verified · last seen 2026-12-23
- P3 C3 CON-003 · past-requested-ship-date-warning · verified · last seen 2026-12-23
- P4 C3 DUP-003 · count-noun-pluralization · verified · last seen 2026-12-23
- P4 C3 DUP-003 · keg-count-pluralization · verified · last seen 2026-12-23
- P4 C3 ARC-008 · qbo-paid-status-flag · verified · last seen 2026-12-23
- P4 C3 DUP-008 · pick-sheet-sample-date-chips · verified · last seen 2026-12-23
- P4 C3 ARC-008 · new-order-snapshot-adapter · verified · last seen 2026-12-23
- P4 C3 DUP-008 · materials-inert-action-fallbacks · verified · last seen 2026-12-23
- P4 C3 DUP-008 · driver-route-inert-return-fallback · verified · last seen 2026-12-23
- P4 C3 ARC-008 · qbo-paid-status-shown-flag · verified · last seen 2026-12-23
- P4 C3 DUP-008 · new-order-snapshot-adapter · verified · last seen 2026-12-23
- P4 C3 REG-001 · global-error-font-variables · verified · last seen 2026-12-23

Blind agreement (public): 23 unique; both in the same group 0, A only 10, B only 13, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 0 at 1/3, 0 at 2/3, 0 at 3/3.

Shadow mode — no issue creation
