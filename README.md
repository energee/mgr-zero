# Dreaming maintenance

2026-12-22 · `abc93c4a52475a5caea02a160c906d3415a4304f` · all rules

Inspected 20 targets. Last full audit: 680/899 files, 20/20 high risk.
Confirmed / adjudicated: 12/12. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 2 | 1 | 2 | 0 | 0 | 0 |
| P3 | 18 | 6 | 15 | 3 | 0 | 0 |
| P4 | 5 | 4 | 4 | 0 | 0 | 0 |

Full reviews with read receipts: 674/899 current files. Older inspection counts include self-reports.

Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.

Private triage pending: P2 · run 50980347507-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-008 · pos-format-price-display · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-005 · sku-upc-omission · verified · last seen 2026-12-22
- P2 C3 CON-005 · qbo-push-after-company-change · verified · last seen 2026-12-22
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-002 · package-type-list · verified · last seen 2026-12-22
- P3 C3 DUP-005 · int-cents-validator · verified · last seen 2026-12-22
- P3 C3 CON-008 · route-refused-beer-outstanding-quantity · verified · last seen 2026-12-22
- P3 C3 CON-008 · pos-source-revision-identity · verified · last seen 2026-12-22
- P3 C3 CON-005 · state-license-kind · verified · last seen 2026-12-22
- P3 C3 CON-008 · state-license-kind-display · verified · last seen 2026-12-22
- P3 C3 CON-005 · location-name-validation · verified · last seen 2026-12-22
- P3 C3 CON-005 · contract-quantity-minimum · verified · last seen 2026-12-22
- P3 C3 DUP-002 · location-use-list · verified · last seen 2026-12-22
- P3 C3 CON-002 · purchase-quantity-rounds-to-zero · verified · last seen 2026-12-22
- P3 C3 CON-002 · sku-batch-share-rounds-to-zero · verified · last seen 2026-12-22
- P3 C3 DUP-005 · sale-channel-keg-fee-cents-validator · verified · last seen 2026-12-22
- P3 C3 CON-005 · personal-notification-reasons · verified · last seen 2026-12-22
- P3 C3 CON-005 · qbo-credit-memo-push-eligibility · verified · last seen 2026-12-22
- P3 C3 CON-005 · credit-memo-push-eligibility · verified · last seen 2026-12-22
- P4 C3 DUP-003 · count-noun-pluralization · verified · last seen 2026-12-22
- P4 C0 CON-002 · format-row-quantity-rounds-to-zero · observed · last seen 2026-12-22
- P4 C3 ARC-008 · new-order-snapshot-adapter · verified · last seen 2026-12-22
- P4 C3 ARC-008 · pick-sheet-sample-date-chips · verified · last seen 2026-12-22
- P4 C3 DUP-003 · count-noun-pluralization · verified · last seen 2026-12-22

Blind agreement (public): 22 unique; both in the same group 2, A only 13, B only 7, different groups only 0. Conflicting assessments across all reviews: 0. Repeatability vs last comparable run: 6 repeated, 16 added, 17 missing; 6 unchanged assessments, 0 changed. Persistence (consecutive blind confirmations): 0 at 1/3, 0 at 2/3, 0 at 3/3.

Shadow mode — no issue creation
