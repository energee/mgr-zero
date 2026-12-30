# Dreaming maintenance

2026-12-30 · `430bf58e1cdb8da3067871213aa9857e1e248410` · all rules

Inspected 20 targets. Last full audit: 283/940 files, 228/799 high risk.
Confirmed / adjudicated: 17/17. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 5 | 3 | 4 | 1 | 0 | 0 |
| P3 | 21 | 8 | 18 | 3 | 0 | 0 |
| P4 | 1 | 1 | 1 | 0 | 0 | 0 |

Full reviews with read receipts: 283/940 current files. Older inspection counts include self-reports.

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
- P2 C3 CON-005 · cellar-addition-stage · verified · last seen 2026-12-30
- P2 C3 CON-005 · post-knockout-addition-stage · verified · last seen 2026-12-30
- P2 C3 CON-005 · taproom-transfer-route-stop · verified · last seen 2026-12-30
- P2 C3 CON-005 · pallet-keg-layer-validation · verified · last seen 2026-12-30
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-005 · shipment-return-line-input · verified · last seen 2026-12-30
- P3 C3 DUP-005 · portal-order-header-input · verified · last seen 2026-12-30
- P3 C3 CON-002 · packaging-unit-total-float · verified · last seen 2026-12-30
- P3 C3 CON-003 · work-queue-due-order · verified · last seen 2026-12-30
- P3 C3 DUP-005 · reattribution-bbl-validation · verified · last seen 2026-12-30
- P3 C3 CON-002 · lot-trace-quantity-sum · verified · last seen 2026-12-30
- P3 C3 DUP-002 · beer-return-reason-list · verified · last seen 2026-12-30
- P3 C3 DUP-003 · purchase-receipt-line-mapping · verified · last seen 2026-12-30
- P3 C3 DUP-004 · keg-customer-balance-read · verified · last seen 2026-12-30
- P3 C3 CON-008 · credit-memo-search-label · verified · last seen 2026-12-30
- P3 C3 CON-002 · cellar-addition-quantity-precision · verified · last seen 2026-12-30
- P3 C3 DUP-002 · vessel-kind-list · verified · last seen 2026-12-30
- P3 C3 DUP-002 · return-reason-list · verified · last seen 2026-12-30
- P3 C3 DUP-005 · format-component-input · verified · last seen 2026-12-30
- P3 C3 CON-005 · order-line-whole-quantity · verified · last seen 2026-12-30
- P3 C3 CON-002 · taproom-par-zero-rounding · verified · last seen 2026-12-30
- P3 C3 CON-005 · edit-draft-whole-unit-quantity · verified · last seen 2026-12-30
- P3 C3 CON-005 · order-line-edit-whole-unit-quantity · verified · last seen 2026-12-30
- P4 C3 ARC-008 · work-kind-transfers-leftover · verified · last seen 2026-12-30

Blind agreement (public): 23 unique; both in the same group 6, A only 7, B only 10, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 4 at 1/3, 0 at 2/3, 0 at 3/3.

Issue rules: DUP-002
