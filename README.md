# Dreaming maintenance

2026-12-28 · `da025f9158b70207a5c2fcc398895173aa2a5832` · all rules

Inspected 20 targets. Last full audit: 340/929 files, 288/802 high risk.
Confirmed / adjudicated: 17/17. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 5 | 4 | 3 | 1 | 0 | 0 |
| P3 | 12 | 4 | 5 | 7 | 0 | 0 |
| P4 | 3 | 3 | 2 | 0 | 0 | 0 |

Full reviews with read receipts: 340/929 current files. Older inspection counts include self-reports.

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
- P2 C2 REL-001 · release-batch-sku-name-read · observed · last seen 2026-12-28
- P2 C3 CON-005 · import-state-code-validation · verified · last seen 2026-12-28
- P2 C3 CON-005 · us-zip-validation · verified · last seen 2026-12-28
- P2 C3 CON-005 · import-state-country-validation · verified · last seen 2026-12-28
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 CON-002 · batch-knockout-total · verified · last seen 2026-12-28
- P3 C3 REL-001 · import-row-ordering · verified · last seen 2026-12-28
- P3 C3 REL-001 · import-ship-to-label-ordering · verified · last seen 2026-12-28
- P3 C3 ARC-003 · brew-record-submit-reason · verified · last seen 2026-12-28
- P3 C3 CON-005 · brew-turn-eligibility · verified · last seen 2026-12-28
- P4 C0 DUP-003 · staff-roles-label · observed · last seen 2026-12-28
- P4 C3 DUP-003 · chat-queue-count-label · verified · last seen 2026-12-28
- P4 C3 DUP-008 · import-row-edit-revalidation · verified · last seen 2026-12-28

Blind agreement (public): 12 unique; both in the same group 3, A only 5, B only 4, different groups only 0. Conflicting assessments across all reviews: 1. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 1 at 1/3, 0 at 2/3, 0 at 3/3.

Issue rules: DUP-002
