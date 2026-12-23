# Dreaming maintenance

2026-12-23 · `ad1c10b827ea708d6e4e833565169e7191b76bb8` · all rules

Inspected 13 targets. Last full audit: 649/906 files, 13/13 high risk.
Confirmed / adjudicated: 14/14. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 3 | 1 | 1 | 1 | 0 | 0 |
| P3 | 14 | 11 | 10 | 3 | 0 | 0 |
| P4 | 0 | 0 | 0 | 0 | 0 | 0 |

Full reviews with read receipts: 644/906 current files. Older inspection counts include self-reports.

Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.

Private triage pending: P3 · run 51263158886-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C2 CON-002 · replenishment-suggested-quantity · observed · last seen 2026-12-23
- P2 C3 CON-008 · pos-format-price-display · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-005 · sku-upc-omission · resolved · verified 2026-12-23 via #2332 · last seen 2026-12-22
- P2 C3 CON-008 · square-sale-mapping-label · resolved · verified 2026-12-23 via #2343 · last seen 2026-12-23
- P2 C3 REL-001 · slack-proposal-with-replies-off · verified · last seen 2026-12-23
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 CON-002 · shortfall-stock-totals · verified · last seen 2026-12-23
- P3 C3 CON-002 · staged-restock-quantity · verified · last seen 2026-12-23
- P3 C3 CON-002 · refused-return-outstanding-total · verified · last seen 2026-12-23
- P3 C3 CON-005 · replenishment-transfer-quantity-decimals · verified · last seen 2026-12-23
- P3 C3 DUP-005 · invoice-return-lines-input · verified · last seen 2026-12-23
- P3 C3 DUP-004 · pos-sale-fact-projection · verified · last seen 2026-12-23
- P3 C3 DUP-002 · refused-return-command-by-billing · verified · last seen 2026-12-23
- P3 C3 DUP-003 · slack-reply-slot-wait · verified · last seen 2026-12-23
- P3 C2 DUP-001 · square-publication-attempt-flags · observed · last seen 2026-12-23
- P3 C3 CON-002 · staged-restock-quantity · verified · last seen 2026-12-23
- P3 C3 CON-002 · refused-return-outstanding-total · verified · last seen 2026-12-23

Blind agreement (public): 13 unique; both in the same group 5, A only 3, B only 5, different groups only 0. Conflicting assessments across all reviews: 2. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 1 at 1/3, 0 at 2/3, 0 at 3/3.

Issue rules: DUP-002
