# Dreaming maintenance

2026-12-23 · `bff5bbcb6beed305e9d885cb5d04e32520c70c87` · all rules

Inspected 20 targets. Last full audit: 649/906 files, 20/20 high risk.
Confirmed / adjudicated: 14/14. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 1 | 1 | 1 | 0 | 0 | 0 |
| P3 | 19 | 5 | 19 | 0 | 0 | 0 |
| P4 | 2 | 0 | 2 | 0 | 0 | 0 |

Full reviews with read receipts: 644/906 current files. Older inspection counts include self-reports.

Private triage pending: P3 · run 51263158886-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-008 · pos-format-price-display · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-005 · sku-upc-omission · resolved · verified 2026-12-23 via #2332 · last seen 2026-12-22
- P2 C3 CON-008 · square-sale-mapping-label · resolved · verified 2026-12-23 via #2343 · last seen 2026-12-23
- P2 C3 CON-004 · purged-paid-invoice-status · verified · last seen 2026-12-23
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-005 · location-name-validation · verified · last seen 2026-12-23
- P3 C3 DUP-002 · location-use-list · verified · last seen 2026-12-23
- P3 C3 DUP-002 · package-type-list · verified · last seen 2026-12-23
- P3 C3 DUP-005 · slack-bot-channel-id · verified · last seen 2026-12-23
- P3 C3 CON-002 · pick-sheet-sku-quantity-total · verified · last seen 2026-12-23
- P3 C3 CON-002 · pos-sale-expected-barrels-display · verified · last seen 2026-12-23
- P3 C3 CON-005 · brewery-license-kind-options · verified · last seen 2026-12-23
- P3 C3 CON-002 · material-order-quantity-storage-precision · verified · last seen 2026-12-23
- P3 C3 DUP-005 · whole-cents-validator · verified · last seen 2026-12-23
- P3 C3 CON-005 · pour-serving-size-bounds · verified · last seen 2026-12-23
- P3 C3 DUP-002 · quickbooks-zero-balance-settlement · verified · last seen 2026-12-23
- P3 C3 CON-002 · pos-sale-serving-ounces-display · verified · last seen 2026-12-23
- P3 C3 CON-008 · pos-sale-revision-line-identity · verified · last seen 2026-12-23
- P3 C3 CON-002 · sku-batch-share-precision · verified · last seen 2026-12-23
- P3 C3 DUP-005 · int-cents-validator · verified · last seen 2026-12-23
- P3 C3 CON-002 · pos-expected-consumption-volume-display · verified · last seen 2026-12-23
- P3 C3 CON-002 · delivery-stop-outstanding-quantity-total · verified · last seen 2026-12-23
- P3 C3 CON-005 · contract-quantity-minimum-precision · verified · last seen 2026-12-23
- P3 C3 ARC-008 · new-order-inventory-adapter · verified · last seen 2026-12-23
- P4 C3 ARC-008 · pick-sheet-sample-date-chips · verified · last seen 2026-12-23
- P4 C3 ARC-001 · keg-count-wording · verified · last seen 2026-12-23

Blind agreement (public): 22 unique; both in the same group 2, A only 11, B only 9, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 0 at 1/3, 0 at 2/3, 0 at 3/3.

Shadow mode — no issue creation
