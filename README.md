# Dreaming maintenance

2026-12-29 · `46b12ffc25b2cd7b9acdb4ca38983f9886a42808` · all rules

Inspected 20 targets. Last full audit: 347/929 files, 295/801 high risk.
Confirmed / adjudicated: 17/17. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 3 | 2 | 2 | 1 | 0 | 0 |
| P3 | 27 | 17 | 25 | 2 | 0 | 0 |
| P4 | 1 | 1 | 1 | 0 | 0 | 0 |

Full reviews with read receipts: 347/929 current files. Older inspection counts include self-reports.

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
- P2 C3 CON-003 · work-queue-due-date-order · verified · last seen 2026-12-29
- P2 C3 CON-004 · pending-packaging-run-status · verified · last seen 2026-12-29
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-005 · invoice-return-line-input · verified · last seen 2026-12-29
- P3 C3 DUP-002 · compliance-package-class-labels · verified · last seen 2026-12-29
- P3 C3 DUP-005 · loss-reattribution-bbl-format · verified · last seen 2026-12-29
- P3 C3 CON-002 · batch-knockout-volume · verified · last seen 2026-12-29
- P3 C3 CON-002 · receipt-count-variance · verified · last seen 2026-12-29
- P3 C3 DUP-004 · keg-deposit-balance-read · verified · last seen 2026-12-29
- P3 C3 DUP-004 · keg-customer-balance-read · verified · last seen 2026-12-29
- P3 C3 DOC-001 · movement-volume-source · verified · last seen 2026-12-29
- P3 C3 CON-005 · split-batch-brew-turn · verified · last seen 2026-12-29
- P3 C3 CON-005 · released-batch-brand-pick · verified · last seen 2026-12-29
- P3 C3 CON-002 · knockout-turn-total · verified · last seen 2026-12-29
- P3 C3 DUP-002 · route-next-action · verified · last seen 2026-12-29
- P3 C3 DUP-002 · tap-opening-fill-options · verified · last seen 2026-12-29
- P3 C3 DUP-002 · tap-closing-fill-options · verified · last seen 2026-12-29
- P3 C3 DUP-003 · packaging-actual-output-payload · verified · last seen 2026-12-29
- P3 C3 CON-005 · portal-suggestion-refused-quantity · verified · last seen 2026-12-29
- P3 C3 CON-002 · recipe-pre-boil-volume-scale · verified · last seen 2026-12-29
- P3 C3 DUP-003 · brew-source-option-label · verified · last seen 2026-12-29
- P3 C3 DUP-003 · portal-cart-items-subtotal · verified · last seen 2026-12-29
- P3 C3 CON-005 · portal-line-quantity-cap · verified · last seen 2026-12-29
- P3 C3 DUP-002 · process-temperature-range-message · verified · last seen 2026-12-29
- P3 C3 CON-002 · taproom-projection-barrel-formatting · verified · last seen 2026-12-29
- P3 C3 ARC-003 · irreversible-count-correction-submit · verified · last seen 2026-12-29
- P3 C3 DUP-007 · irreversible-button-treatment · verified · last seen 2026-12-29
- P3 C3 CON-002 · taproom-coverage-bbl-precision · verified · last seen 2026-12-29
- P4 C3 ARC-008 · work-transfers-kind · verified · last seen 2026-12-29

Blind agreement (public): 28 unique; both in the same group 5, A only 11, B only 12, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 4 at 1/3, 0 at 2/3, 0 at 3/3.

Issue rules: DUP-002
