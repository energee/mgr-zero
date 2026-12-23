# Dreaming maintenance

2026-12-23 · `00ba7bdfacdf767e29226c3cffc5a0d79a1cd718` · all rules

Inspected 20 targets. Last full audit: 661/907 files, 20/20 high risk.
Confirmed / adjudicated: 16/16. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 0 | 0 | 0 | 0 | 1 | 0 |
| P3 | 13 | 3 | 13 | 0 | 0 | 0 |
| P4 | 6 | 2 | 6 | 0 | 0 | 0 |

Full reviews with read receipts: 656/907 current files. Older inspection counts include self-reports.

Private triage pending: P2 · run 51286641190-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-008 · pos-format-price-display · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-005 · sku-upc-omission · resolved · verified 2026-12-23 via #2332 · last seen 2026-12-22
- P2 C3 CON-008 · square-sale-mapping-label · resolved · verified 2026-12-23 via #2343 · last seen 2026-12-23
- P2 C3 CON-009 · contract-material-options · resolved · verified 2026-12-23 via #2349 · last seen 2026-12-23
- P2 C3 CON-004 · purged-paid-invoice-status · resolved · verified 2026-12-23 via #2352 · last seen 2026-12-23
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-005 · location-name-validation · verified · last seen 2026-12-23
- P3 C3 CON-005 · ship-to-label-required · verified · last seen 2026-12-23
- P3 C3 CON-002 · pick-sheet-total-precision · verified · last seen 2026-12-23
- P3 C3 CON-008 · square-sale-revision-identity · verified · last seen 2026-12-23
- P3 C3 CON-005 · state-license-kind · verified · last seen 2026-12-23
- P3 C3 CON-008 · state-license-kind-display · verified · last seen 2026-12-23
- P3 C3 CON-002 · contract-quantity-storage-precision · verified · last seen 2026-12-23
- P3 C3 CON-005 · credit-memo-push-eligibility · verified · last seen 2026-12-23
- P3 C3 CON-005 · pour-serving-size-bounds · verified · last seen 2026-12-23
- P3 C3 CON-005 · qbo-credit-memo-push-eligibility · verified · last seen 2026-12-23
- P3 C3 CON-005 · contract-quantity-precision · verified · last seen 2026-12-23
- P3 C3 CON-004 · pos-sale-expected-consumption-status · verified · last seen 2026-12-23
- P3 C3 CON-002 · refused-quantity-total-precision · verified · last seen 2026-12-23
- P4 C3 DUP-003 · count-noun-pluralization · verified · last seen 2026-12-23
- P4 C3 DUP-003 · keg-count-pluralization · verified · last seen 2026-12-23
- P4 C3 ARC-008 · new-order-snapshot-adapter · verified · last seen 2026-12-23
- P4 C3 ARC-008 · new-order-inventory-adapter · verified · last seen 2026-12-23
- P4 C3 ARC-008 · pick-sheet-fixture-date-chips · verified · last seen 2026-12-23
- P4 C3 ARC-008 · materials-on-hand-header-slot · verified · last seen 2026-12-23

Blind agreement (public): 19 unique; both in the same group 2, A only 9, B only 8, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability vs last comparable run: 7 repeated, 12 added, 16 missing; 7 unchanged assessments, 0 changed. Persistence (consecutive blind confirmations): 1 at 1/3, 0 at 2/3, 0 at 3/3.

Shadow mode — no issue creation
