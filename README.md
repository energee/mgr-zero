# Dreaming maintenance

2026-12-22 · `a974953dc4dbfff2670b0003d7520f4bced017da` · all rules

Inspected 20 targets. Last full audit: 667/899 files, 20/20 high risk.
Confirmed / adjudicated: 8/8. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 5 | 4 | 4 | 1 | 0 | 0 |
| P3 | 29 | 23 | 24 | 5 | 8 | 0 |
| P4 | 4 | 4 | 4 | 0 | 0 | 0 |

Full reviews with read receipts: 659/899 current files. Older inspection counts include self-reports.

Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.

Private triage pending: P2 · run 50980347507-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · verified · last seen 2026-12-22
- P2 C3 CON-008 · menu-item-format-price · verified · last seen 2026-12-22
- P2 C3 ARC-007 · menu-item-location-selection · verified · last seen 2026-12-22
- P2 C3 ARC-007 · menu-item-stale-location-fallback · verified · last seen 2026-12-22
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-005 · location-name-validation · verified · last seen 2026-12-22
- P3 C3 CON-005 · slack-personal-notification-reasons · verified · last seen 2026-12-22
- P3 C3 CON-005 · ship-to-label-validation · verified · last seen 2026-12-22
- P3 C3 CON-005 · slack-preference-reasons · verified · last seen 2026-12-22
- P3 C3 CON-002 · contract-quantity-precision · verified · last seen 2026-12-22
- P3 C3 CON-002 · sku-batch-share-precision · verified · last seen 2026-12-22
- P3 C3 CON-005 · pour-ounces-bounds · verified · last seen 2026-12-22
- P3 C3 DUP-002 · location-uses-list · verified · last seen 2026-12-22
- P3 C3 DUP-002 · package-type-list · verified · last seen 2026-12-22
- P3 C3 DUP-005 · format-component-input · verified · last seen 2026-12-22
- P3 C3 CON-002 · square-sale-expected-barrels-display · verified · last seen 2026-12-22
- P3 C3 CON-008 · square-source-revision-line-identity · verified · last seen 2026-12-22
- P3 C3 CON-002 · pick-sheet-sku-total · verified · last seen 2026-12-22
- P3 C3 DOC-001 · pick-sheet-row-opens-order · verified · last seen 2026-12-22
- P3 C3 DUP-006 · count-sheet-default-bin · verified · last seen 2026-12-22
- P3 C3 CON-002 · pos-sale-expected-consumption-precision · verified · last seen 2026-12-22
- P3 C3 CON-008 · pos-sale-revision-line-identity · verified · last seen 2026-12-22
- P3 C3 CON-008 · refused-beer-awaiting-check-in · verified · last seen 2026-12-22
- P3 C3 CON-005 · past-requested-ship-date-warning · verified · last seen 2026-12-22
- P3 C3 CON-005 · state-license-kind · verified · last seen 2026-12-22
- P3 C3 CON-008 · route-awaiting-check-in-quantity · verified · last seen 2026-12-22
- P3 C3 CON-005 · brewery-license-kind-options · verified · last seen 2026-12-22
- P3 C3 CON-005 · qbo-credit-memo-push-eligibility · verified · last seen 2026-12-22
- P3 C3 CON-005 · qbo-credit-memo-push-eligibility · verified · last seen 2026-12-22
- P4 C3 DUP-005 · cents-input-validator · verified · last seen 2026-12-22
- P4 C3 ARC-008 · materials-view-unused-header-override · verified · last seen 2026-12-22
- P4 C3 DUP-003 · count-noun-wording · verified · last seen 2026-12-22
- P4 C3 ARC-008 · new-order-inventory-snapshot-adapter · verified · last seen 2026-12-22

Blind agreement (public): 32 unique; both in the same group 1, A only 14, B only 17, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability vs last comparable run: 0 repeated, 32 added, 0 missing; 0 unchanged assessments, 0 changed. Persistence (consecutive blind confirmations): 1 at 1/3, 0 at 2/3, 0 at 3/3.

Shadow mode — no issue creation
