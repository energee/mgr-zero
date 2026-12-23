# Dreaming maintenance

2026-12-23 · `4223be3701720e94ee2c33d269ba0f2ff410614b` · all rules

Inspected 20 targets. Last full audit: 658/900 files, 20/20 high risk.
Confirmed / adjudicated: 14/14. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 2 | 1 | 1 | 1 | 1 | 0 |
| P3 | 15 | 5 | 14 | 0 | 0 | 0 |
| P4 | 4 | 1 | 2 | 0 | 0 | 0 |

Full reviews with read receipts: 653/900 current files. Older inspection counts include self-reports.

Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.

Private triage pending: P2 · run 50980347507-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-008 · pos-format-price-display · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-005 · sku-upc-omission · resolved · verified 2026-12-23 via #2332 · last seen 2026-12-22
- P2 C3 CON-008 · square-sale-mapping-label · resolved · verified 2026-12-23 via #2343 · last seen 2026-12-23
- P2 C3 CON-009 · contract-material-options · verified · last seen 2026-12-23
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-005 · location-name-validation · verified · last seen 2026-12-23
- P3 C3 CON-002 · pick-sheet-sku-total-precision · verified · last seen 2026-12-23
- P3 C3 CON-008 · square-sale-revision-line-identity · verified · last seen 2026-12-23
- P3 C3 CON-005 · brewery-license-kind · verified · last seen 2026-12-23
- P3 C3 CON-005 · location-name-validation · verified · last seen 2026-12-23
- P3 C3 CON-005 · qbo-credit-push-eligibility · verified · last seen 2026-12-23
- P3 C3 CON-005 · credit-memo-qbo-push-eligibility · verified · last seen 2026-12-23
- P3 C3 CON-008 · refused-beer-awaiting-check-in · verified · last seen 2026-12-23
- P3 C3 CON-002 · square-sale-expected-volume-format · verified · last seen 2026-12-23
- P3 C3 CON-005 · bin-name-validation · verified · last seen 2026-12-23
- P3 C3 CON-005 · ship-to-label-validation · verified · last seen 2026-12-23
- P3 C3 CON-008 · pos-sale-revision-line-identity · verified · last seen 2026-12-23
- P3 C3 CON-002 · pick-sheet-sku-totals · verified · last seen 2026-12-23
- P3 C2 ARC-008 · new-order-view-model · observed · last seen 2026-12-23
- P3 C3 CON-008 · contract-inactive-material-display · verified · last seen 2026-12-23
- P4 C0 CON-005 · customer-delete-eligibility · observed · last seen 2026-12-23
- P4 C3 DUP-003 · keg-count-pluralization · verified · last seen 2026-12-23
- P4 C3 ARC-001 · count-noun-pluralization · verified · last seen 2026-12-23
- P4 C0 CON-005 · customer-delete-eligibility · observed · last seen 2026-12-23

Blind agreement (public): 20 unique; both in the same group 2, A only 10, B only 8, different groups only 0. Conflicting assessments across all reviews: 1. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 0 at 1/3, 0 at 2/3, 0 at 3/3.

Shadow mode — no issue creation
