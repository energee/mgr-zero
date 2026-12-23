# Dreaming maintenance

2026-12-23 · `480406deb46a196d990fd5881799f7d053566cea` · all rules

Inspected 20 targets. Last full audit: 660/900 files, 20/20 high risk.
Confirmed / adjudicated: 13/13. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 3 | 0 | 1 | 1 | 0 | 0 |
| P3 | 16 | 6 | 15 | 1 | 0 | 0 |
| P4 | 2 | 0 | 2 | 0 | 0 | 0 |

Full reviews with read receipts: 655/900 current files. Older inspection counts include self-reports.

Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.

Private triage pending: P2 · run 50980347507-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-008 · pos-format-price-display · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-005 · sku-upc-omission · resolved · verified 2026-12-23 via #2332 · last seen 2026-12-22
- P2 C2 CON-004 · invoice-credit-balance-label · observed · last seen 2026-12-23
- P2 C3 CON-008 · square-sale-mapping-label · verified · last seen 2026-12-23
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-005 · location-name-validation · verified · last seen 2026-12-23
- P3 C3 CON-005 · ship-to-label-validation · verified · last seen 2026-12-23
- P3 C3 CON-008 · refused-beer-awaiting-check-in · verified · last seen 2026-12-23
- P3 C3 CON-002 · pick-sheet-total-precision · verified · last seen 2026-12-23
- P3 C3 CON-002 · square-expected-consumption-precision · verified · last seen 2026-12-23
- P3 C3 CON-008 · square-source-revision-identity · verified · last seen 2026-12-23
- P3 C3 CON-002 · material-quantity-storage-scale · verified · last seen 2026-12-23
- P3 C3 CON-005 · credit-memo-push-eligibility · verified · last seen 2026-12-23
- P3 C3 CON-005 · pour-serving-size-bounds · verified · last seen 2026-12-23
- P3 C3 CON-005 · bin-name-validation · verified · last seen 2026-12-23
- P3 C3 CON-002 · sku-batch-share-storage-precision · verified · last seen 2026-12-23
- P3 C3 CON-002 · pos-sale-serving-ounce-display · verified · last seen 2026-12-23
- P3 C3 CON-005 · material-quantity-minimum · verified · last seen 2026-12-23
- P3 C3 CON-005 · past-requested-ship-date-warning · verified · last seen 2026-12-23
- P3 C3 CON-008 · driver-route-awaiting-check-in-count · verified · last seen 2026-12-23
- P4 C3 DUP-003 · count-noun-pluralization · verified · last seen 2026-12-23
- P4 C3 ARC-008 · new-order-inventory-adapter · verified · last seen 2026-12-23

Blind agreement (public): 19 unique; both in the same group 2, A only 11, B only 6, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 0 at 1/3, 0 at 2/3, 0 at 3/3.

Shadow mode — no issue creation
