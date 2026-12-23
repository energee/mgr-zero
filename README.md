# Dreaming maintenance

2026-12-23 · `e49d6901b449a9d718745267851c31df54812394` · all rules

Inspected 20 targets. Last full audit: 664/900 files, 20/20 high risk.
Confirmed / adjudicated: 13/13. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 1 | 1 | 1 | 0 | 1 | 0 |
| P3 | 13 | 6 | 12 | 1 | 0 | 0 |
| P4 | 6 | 5 | 5 | 0 | 0 | 0 |

Full reviews with read receipts: 659/900 current files. Older inspection counts include self-reports.

Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.

Private triage pending: P2 · run 50980347507-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-008 · pos-format-price-display · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-005 · sku-upc-omission · resolved · verified 2026-12-23 via #2332 · last seen 2026-12-22
- P2 C3 CON-008 · pos-sale-mapping-label · verified · last seen 2026-12-23
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 CON-005 · ship-to-label-nonblank · verified · last seen 2026-12-23
- P3 C3 CON-008 · route-refused-beer-awaiting-check-in · verified · last seen 2026-12-23
- P3 C3 CON-002 · pick-sheet-quantity-totals · verified · last seen 2026-12-23
- P3 C3 CON-005 · material-contract-quantity-minimum · verified · last seen 2026-12-23
- P3 C3 CON-005 · slack-personal-notification-reasons · verified · last seen 2026-12-23
- P3 C3 CON-002 · pos-expected-consumption-format · verified · last seen 2026-12-23
- P3 C3 CON-005 · pour-serving-size-bounds · verified · last seen 2026-12-23
- P3 C3 CON-005 · location-name-normalization · verified · last seen 2026-12-23
- P3 C3 CON-002 · pos-sale-expected-volume-display · verified · last seen 2026-12-23
- P3 C3 CON-008 · route-stop-awaiting-check-in · verified · last seen 2026-12-23
- P3 C3 DUP-002 · quickbooks-zero-balance-settlement · verified · last seen 2026-12-23
- P3 C3 CON-005 · credit-memo-push-eligibility · verified · last seen 2026-12-23
- P4 C3 ARC-008 · pick-sheet-fixture-date-chips · verified · last seen 2026-12-23
- P4 C0 CON-005 · customer-delete-eligibility · observed · last seen 2026-12-23
- P4 C3 ARC-008 · new-order-inventory-adapter · verified · last seen 2026-12-23
- P4 C3 DUP-008 · new-order-inventory-adapter · verified · last seen 2026-12-23
- P4 C3 DUP-003 · keg-count-pluralization · verified · last seen 2026-12-23
- P4 C3 ARC-001 · keg-count-pluralization · verified · last seen 2026-12-23

Blind agreement (public): 19 unique; both in the same group 4, A only 6, B only 9, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 2 at 1/3, 0 at 2/3, 0 at 3/3.

Shadow mode — no issue creation
