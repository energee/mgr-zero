# Dreaming maintenance

2026-12-22 · `cb7d91c7cbebe28ab6eb0cfc0620583e95ac10e9` · all rules

Inspected 20 targets. Last full audit: 680/899 files, 20/20 high risk.
Confirmed / adjudicated: 12/12. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 3 | 3 | 1 | 0 | 4 | 0 |
| P3 | 21 | 14 | 18 | 3 | 0 | 0 |
| P4 | 2 | 2 | 2 | 0 | 0 | 0 |

Full reviews with read receipts: 674/899 current files. Older inspection counts include self-reports.

Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.

Private triage pending: P2 · run 50980347507-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-008 · pos-format-price-display · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C2 CON-005 · location-name-normalization · observed · last seen 2026-12-22
- P2 C3 CON-005 · sku-upc-omission · verified · last seen 2026-12-22
- P2 C2 CON-004 · quickbooks-credit-balance-detail · observed · last seen 2026-12-22
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-005 · format-component-input · verified · last seen 2026-12-22
- P3 C3 DUP-005 · whole-cents-validator · verified · last seen 2026-12-22
- P3 C3 CON-005 · personal-notification-reasons · verified · last seen 2026-12-22
- P3 C3 DUP-002 · location-use-list · verified · last seen 2026-12-22
- P3 C3 CON-005 · ship-to-label-nonblank · verified · last seen 2026-12-22
- P3 C3 DUP-002 · location-use-values · verified · last seen 2026-12-22
- P3 C3 DUP-002 · package-type-values · verified · last seen 2026-12-22
- P3 C3 CON-008 · route-awaiting-check-in-quantity · verified · last seen 2026-12-22
- P3 C3 CON-002 · pick-sheet-quantity-totals · verified · last seen 2026-12-22
- P3 C3 CON-002 · pos-expected-consumption-volume · verified · last seen 2026-12-22
- P3 C3 CON-008 · pos-sale-item-identity · verified · last seen 2026-12-22
- P3 C3 CON-005 · contract-quantity-minimum · verified · last seen 2026-12-22
- P3 C3 CON-002 · pos-expected-consumption-precision · verified · last seen 2026-12-22
- P3 C3 CON-008 · pos-source-revision-line-identity · verified · last seen 2026-12-22
- P3 C3 CON-002 · material-contract-quantity-precision · verified · last seen 2026-12-22
- P3 C3 CON-005 · credit-memo-qbo-push-eligibility · verified · last seen 2026-12-22
- P3 C3 CON-005 · brewery-license-kind-options · verified · last seen 2026-12-22
- P3 C3 CON-008 · state-license-kind-display · verified · last seen 2026-12-22
- P4 C3 ARC-008 · new-order-fixture-adapter · verified · last seen 2026-12-22
- P4 C3 ARC-001 · keg-count-wording · verified · last seen 2026-12-22

Blind agreement (public): 23 unique; both in the same group 4, A only 9, B only 10, different groups only 0. Conflicting assessments across all reviews: 1. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 1 at 1/3, 0 at 2/3, 0 at 3/3.

Shadow mode — no issue creation
