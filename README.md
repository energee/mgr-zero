# Dreaming maintenance

2026-12-24 · `444ceca5489f2c529dc60fcf4785386a821a5396` · all rules

Inspected 20 targets. Last full audit: 520/906 files, 20/20 high risk.
Confirmed / adjudicated: 17/17. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 1 | 0 | 0 | 1 | 1 | 0 |
| P3 | 3 | 2 | 2 | 1 | 0 | 0 |
| P4 | 4 | 3 | 4 | 0 | 0 | 0 |

Full reviews with read receipts: 516/906 current files. Older inspection counts include self-reports.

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
- P2 C3 CON-004 · purged-paid-invoice-status · resolved · verified 2026-12-23 via #2352 · last seen 2026-12-23
- P2 C3 CON-004 · invoice-mixed-closure-paid-state · resolved · verified 2026-12-24 via #2356 · last seen 2026-12-23
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 CON-005 · format-volume-minimum · verified · last seen 2026-12-24
- P3 C3 CON-005 · credit-memo-qbo-push-eligibility · verified · last seen 2026-12-24
- P4 C3 DUP-003 · keg-count-pluralization · verified · last seen 2026-12-24
- P4 C3 DUP-003 · keg-count-plural-label · verified · last seen 2026-12-24
- P4 C3 ARC-008 · materials-on-hand-unused-header-slot · verified · last seen 2026-12-24
- P4 C3 CON-008 · material-quantity-unit-word · verified · last seen 2026-12-24

Blind agreement (public): 5 unique; both in the same group 1, A only 2, B only 2, different groups only 0. Conflicting assessments across all reviews: 0. Evidence-only matches: 1 (no filing credit). Repeatability: no comparable history. Persistence (consecutive blind confirmations): 0 at 1/3, 0 at 2/3, 0 at 3/3.

Shadow mode — no issue creation
