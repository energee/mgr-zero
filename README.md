# Dreaming maintenance

2026-12-23 · `4a16365aa7cd3e37b4f61b8cc1d15d9720b170f2` · all rules

Inspected 20 targets. Last full audit: 662/907 files, 579/736 high risk.
Confirmed / adjudicated: 15/15. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 9 | 8 | 8 | 1 | 0 | 0 |
| P3 | 21 | 17 | 19 | 2 | 0 | 0 |
| P4 | 0 | 0 | 0 | 0 | 0 | 0 |

Full reviews with read receipts: 657/907 current files. Older inspection counts include self-reports.

Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.

Private triage pending: P2 · run 51286641190-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-008 · pos-format-price-display · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-005 · sku-upc-omission · resolved · verified 2026-12-23 via #2332 · last seen 2026-12-22
- P2 C3 CON-008 · square-sale-mapping-label · resolved · verified 2026-12-23 via #2343 · last seen 2026-12-23
- P2 C3 CON-009 · contract-material-options · resolved · verified 2026-12-23 via #2349 · last seen 2026-12-23
- P2 C3 CON-009 · material-lot-list-completeness · verified · last seen 2026-12-23
- P2 C3 CON-009 · compliance-registry-completeness · verified · last seen 2026-12-23
- P2 C3 REL-001 · material-lot-picker-completeness · verified · last seen 2026-12-23
- P2 C3 REL-001 · compliance-registry-completeness · verified · last seen 2026-12-23
- P2 C3 CON-002 · packaging-count-precision · verified · last seen 2026-12-23
- P2 C3 CON-003 · work-queue-due-order · verified · last seen 2026-12-23
- P2 C3 DUP-005 · packaging-lot-code · verified · last seen 2026-12-23
- P2 C3 REL-001 · chat-delivery-outcome-recording · verified · last seen 2026-12-23
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-004 · brewery-cola-permit-read · verified · last seen 2026-12-23
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 DUP-002 · material-unit-list · verified · last seen 2026-12-23
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 CON-002 · purchase-order-quantity-precision · verified · last seen 2026-12-23
- P3 C3 DUP-005 · portal-new-order-input · verified · last seen 2026-12-23
- P3 C3 CON-002 · material-order-quantity-precision · verified · last seen 2026-12-23
- P3 C3 CON-002 · packaging-unit-count-sum · verified · last seen 2026-12-23
- P3 C3 CON-002 · brew-turn-volume-sum · verified · last seen 2026-12-23
- P3 C3 CON-005 · add-brew-turn-availability · verified · last seen 2026-12-23
- P3 C3 CON-005 · knockout-barrels-precision · verified · last seen 2026-12-23
- P3 C3 CON-005 · loss-reattribution-destination-state · verified · last seen 2026-12-23
- P3 C3 DUP-002 · compliance-package-class-labels · verified · last seen 2026-12-23
- P3 C3 ARC-008 · customer-view-inventory-fallbacks · verified · last seen 2026-12-23
- P3 C3 DUP-003 · route-title · verified · last seen 2026-12-23
- P3 C3 DUP-005 · loss-bbl-amount-validation · verified · last seen 2026-12-23
- P3 C3 CON-002 · batch-confirmed-knockout-volume · verified · last seen 2026-12-23
- P3 C3 CON-002 · portal-order-fractional-quantities · verified · last seen 2026-12-23
- P3 C3 CON-004 · portal-invoice-status-tone · verified · last seen 2026-12-23
- P3 C3 DOC-001 · api-error-catalog · verified · last seen 2026-12-23
- P3 C3 DOC-001 · api-error-catalogue · verified · last seen 2026-12-23

P3: 3 private reports grouped into 2 findings. Alerts are counted separately.

Blind agreement (public): 27 unique; both in the same group 8, A only 11, B only 8, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 6 at 1/3, 0 at 2/3, 0 at 3/3.

Issue rules: DUP-002
