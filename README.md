# Dreaming maintenance

2026-12-31 · `c571fa6e153e71d0d639d6180e6414979dfd74d6` · all rules

Inspected 20 targets. Last full audit: 219/944 files, 169/787 high risk.
Confirmed / adjudicated: 17/17. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 3 | 2 | 1 | 1 | 0 | 0 |
| P3 | 17 | 8 | 15 | 0 | 0 | 0 |
| P4 | 0 | 0 | 0 | 0 | 0 | 0 |

Full reviews with read receipts: 219/944 current files. Older inspection counts include self-reports.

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
- P2 C2 CON-009 · taproom-period-variance-population · observed · last seen 2026-12-31
- P2 C3 CON-002 · barrel-figure-table-sort · verified · last seen 2026-12-31
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-005 · credit-return-line-input · verified · last seen 2026-12-31
- P3 C3 CON-002 · packaging-unit-count-sum · verified · last seen 2026-12-31
- P3 C3 CON-002 · lot-trace-unit-balance-precision · verified · last seen 2026-12-31
- P3 C3 CON-002 · receipt-correction-open-quantity · verified · last seen 2026-12-31
- P3 C3 CON-002 · taproom-par-rounds-to-zero · verified · last seen 2026-12-31
- P3 C3 DUP-004 · brewery-keg-customer-balances-read · verified · last seen 2026-12-31
- P3 C3 DUP-002 · invoice-local-paid-sum · verified · last seen 2026-12-31
- P3 C3 CON-002 · standing-allocation-rounds-to-zero · verified · last seen 2026-12-31
- P3 C3 DUP-002 · tap-keg-opening-fill-levels · verified · last seen 2026-12-31
- P3 C3 CON-002 · receipt-preview-decimal-arithmetic · verified · last seen 2026-12-31
- P3 C3 DUP-002 · invoice-local-paid-total · verified · last seen 2026-12-31
- P3 C3 DUP-002 · return-reason-list · verified · last seen 2026-12-31
- P3 C0 CON-005 · edit-draft-whole-quantity · observed · last seen 2026-12-31
- P3 C0 CON-005 · order-line-edit-whole-quantity · observed · last seen 2026-12-31
- P3 C3 CON-008 · transfer-stop-keg-size · verified · last seen 2026-12-31
- P3 C3 CON-008 · transfer-stop-material-unit · verified · last seen 2026-12-31
- P3 C3 DUP-002 · tap-keg-closing-fill-levels · verified · last seen 2026-12-31

Blind agreement (public): 17 unique; both in the same group 2, A only 7, B only 8, different groups only 0. Conflicting assessments across all reviews: 0. Evidence-only matches: 2 (no filing credit). Repeatability: no comparable history. Persistence (consecutive blind confirmations): 0 at 1/3, 0 at 2/3, 0 at 3/3.

Issue rules: DUP-002
