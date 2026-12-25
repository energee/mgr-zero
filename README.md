# Dreaming maintenance

2026-12-25 · `61e765841e672a62a855d62ae8ae2faa4d758b25` · all rules

Inspected 20 targets. Last full audit: 420/916 files, 362/760 high risk.
Confirmed / adjudicated: 17/17. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 7 | 4 | 4 | 3 | 0 | 0 |
| P3 | 16 | 12 | 13 | 2 | 0 | 0 |
| P4 | 0 | 0 | 0 | 0 | 0 | 0 |

Full reviews with read receipts: 418/916 current files. Older inspection counts include self-reports.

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
- P2 C3 CON-008 · planned-batch-page-title · verified · last seen 2026-12-25
- P2 C3 CON-008 · planned-batch-heading-brand · verified · last seen 2026-12-25
- P2 C3 CON-009 · exact-lot-code-search · verified · last seen 2026-12-25
- P2 C3 CON-005 · pallet-keg-layer-validation · verified · last seen 2026-12-25
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-005 · return-credit-line-input · verified · last seen 2026-12-25
- P3 C3 CON-002 · lot-trace-unit-balance-precision · verified · last seen 2026-12-25
- P3 C3 CON-002 · batch-knockout-turn-total · verified · last seen 2026-12-25
- P3 C3 CON-002 · purchase-quantity-precision · verified · last seen 2026-12-25
- P3 C3 PER-001 · shortfall-read-scope · verified · last seen 2026-12-25
- P3 C3 CON-002 · receipt-correction-open-quantity · verified · last seen 2026-12-25
- P3 C3 CON-002 · recorded-knockout-total · verified · last seen 2026-12-25
- P3 C3 DUP-002 · shipment-return-reasons · verified · last seen 2026-12-25
- P3 C3 DUP-001 · receipt-count-line-payload · verified · last seen 2026-12-25
- P3 C3 CON-002 · taproom-quantity-zero-rounding · verified · last seen 2026-12-25
- P3 C3 CON-002 · standing-allocation-quantity-scale · verified · last seen 2026-12-25
- P3 C3 CON-002 · taproom-par-quantity-scale · verified · last seen 2026-12-25
- P3 C3 CON-005 · formula-approval-number · verified · last seen 2026-12-25
- P3 C2 DUP-005 · square-location-id-validation · observed · last seen 2026-12-25

Blind agreement (public): 16 unique; both in the same group 5, A only 3, B only 8, different groups only 0. Conflicting assessments across all reviews: 0. Evidence-only matches: 2 (no filing credit). Repeatability: no comparable history. Persistence (consecutive blind confirmations): 1 at 1/3, 0 at 2/3, 0 at 3/3.

Issue rules: DUP-002
