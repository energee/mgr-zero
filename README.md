# Dreaming maintenance

2026-12-24 · `2084b6984ea5b01f8d3171d19c32a33d2e3d858b` · all rules

Inspected 20 targets. Last full audit: 493/907 files, 424/732 high risk.
Confirmed / adjudicated: 17/17. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 5 | 2 | 3 | 2 | 0 | 0 |
| P3 | 13 | 8 | 8 | 5 | 0 | 0 |
| P4 | 7 | 7 | 7 | 0 | 0 | 0 |

Full reviews with read receipts: 489/907 current files. Older inspection counts include self-reports.

Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.

Private triage pending: P2 · run 51545723084-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-008 · pos-format-price-display · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-005 · sku-upc-omission · resolved · verified 2026-12-23 via #2332 · last seen 2026-12-22
- P2 C3 CON-008 · square-sale-mapping-label · resolved · verified 2026-12-23 via #2343 · last seen 2026-12-23
- P2 C3 CON-009 · contract-material-options · resolved · verified 2026-12-23 via #2349 · last seen 2026-12-23
- P2 C3 CON-004 · purged-paid-invoice-status · resolved · verified 2026-12-23 via #2352 · last seen 2026-12-23
- P2 C3 CON-004 · invoice-mixed-closure-paid-state · resolved · verified 2026-12-24 via #2356 · last seen 2026-12-23
- P2 C3 CON-009 · compliance-registry-completeness · verified · last seen 2026-12-24
- P2 C3 CON-002 · taproom-quantity-zero-rounding · verified · last seen 2026-12-24
- P2 C3 CON-009 · recipe-actuals-summary-batch-count · verified · last seen 2026-12-24
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 CON-002 · lot-trace-quantity-balance · verified · last seen 2026-12-24
- P3 C3 CON-002 · purchase-correction-open-quantity-precision · verified · last seen 2026-12-24
- P3 C3 CON-002 · taproom-par-zero-removal · verified · last seen 2026-12-24
- P3 C3 CON-002 · standing-allocation-zero-release · verified · last seen 2026-12-24
- P3 C3 CON-008 · transfer-stop-keg-line-identity · verified · last seen 2026-12-24
- P3 C3 CON-002 · delivery-accepted-quantity · verified · last seen 2026-12-24
- P3 C3 DUP-005 · line-completeness-need · verified · last seen 2026-12-24
- P3 C3 DUP-007 · link-tab-bar · verified · last seen 2026-12-24
- P4 C3 ARC-001 · count-noun-pluralization · verified · last seen 2026-12-24
- P4 C3 CON-008 · subpage-tab-titles · verified · last seen 2026-12-24
- P4 C3 ARC-008 · planned-navigation-entries · verified · last seen 2026-12-24
- P4 C3 ARC-008 · recipe-default-price-group · verified · last seen 2026-12-24
- P4 C3 ARC-003 · pos-select-placeholder-casing · verified · last seen 2026-12-24
- P4 C3 ARC-008 · pos-sale-row-openable-flag · verified · last seen 2026-12-24
- P4 C3 ARC-008 · pos-item-price-prop · verified · last seen 2026-12-24

P3: 6 private reports grouped into 5 findings. Alerts are counted separately.

Blind agreement (public): 18 unique; both in the same group 4, A only 5, B only 9, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 1 at 1/3, 0 at 2/3, 0 at 3/3.

Issue rules: DUP-002
