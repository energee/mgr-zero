# Dreaming maintenance

2027-01-02 · `e8de5a7856b41969076d5f30a00b41615431d9ac` · all rules

Inspected 20 targets. Last full audit: 196/951 files, 148/793 high risk.
Confirmed / adjudicated: 150/150. Rules suspended: none.

| Severity | This run | First seen | Verified | Restricted | Newly resolved | Outstanding issues |
|---|---:|---:|---:|---:|---:|---:|
| P0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1 | 0 | 0 | 0 | 0 | 0 | 0 |
| P2 | 2 | 1 | 1 | 0 | 15 | 0 |
| P3 | 15 | 8 | 13 | 2 | 102 | 0 |
| P4 | 1 | 1 | 1 | 0 | 16 | 0 |

Full reviews with read receipts: 196/951 current files. Older inspection counts include self-reports.

Restricted counts include unconfirmed reports. Only unambiguous, independently verified P3 duplicate pairs count once. Details are withheld.

Private triage pending: P2 · run 51545723084-1.

## Findings by severity

- P2 C3 CON-005 · composed-format-volume-lock · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 DOC-001 · one-way-keg-fee-draft-repricing · resolved · verified 2027-01-02 via #2359 · last seen 2026-12-22
- P2 C3 CON-008 · default-taproom-sale-channel · resolved · verified 2027-01-02 via #2355 · last seen 2026-12-22
- P2 C3 CON-005 · destination-state-validation · resolved · verified 2027-01-02 via #2355 · last seen 2026-12-22
- P2 C3 CON-008 · brew-day-whirlpool-rest-target · resolved · verified 2027-01-02 via #2355 · last seen 2026-12-22
- P2 C3 CON-008 · pos-format-price-display · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 ARC-007 · pos-menu-item-location-fallback · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-004 · zero-total-invoice-buyer-status · resolved · verified 2026-12-22 via #2325 · last seen 2026-12-22
- P2 C3 CON-005 · sku-upc-omission · resolved · verified 2026-12-23 via #2332 · last seen 2026-12-22
- P2 C3 CON-008 · square-sale-mapping-label · resolved · verified 2026-12-23 via #2343 · last seen 2026-12-23
- P2 C3 CON-009 · contract-material-options · resolved · verified 2026-12-23 via #2349 · last seen 2026-12-23
- P2 C3 REL-001 · slack-proposal-with-replies-off · resolved · verified 2027-01-02 via #2359 · last seen 2026-12-23
- P2 C3 CON-004 · purged-paid-invoice-status · resolved · verified 2026-12-23 via #2352 · last seen 2026-12-23
- P2 C3 CON-004 · invoice-mixed-closure-paid-state · resolved · verified 2026-12-24 via #2356 · last seen 2026-12-23
- P2 C3 CON-009 · material-lot-list-completeness · resolved · verified 2027-01-02 via #2392 · last seen 2026-12-23
- P2 C3 REL-001 · material-lot-picker-completeness · resolved · verified 2027-01-02 via #2392 · last seen 2026-12-23
- P2 C3 REL-001 · compliance-registry-completeness · resolved · verified 2027-01-02 via #2392 · last seen 2026-12-23
- P2 C3 CON-002 · packaging-count-precision · resolved · verified 2027-01-02 via #2404 · last seen 2026-12-23
- P2 C3 DUP-005 · packaging-lot-code · resolved · verified 2027-01-02 via #2404 · last seen 2026-12-23
- P2 C3 CON-009 · compliance-registry-completeness · resolved · verified 2027-01-02 via #2392 · last seen 2026-12-24
- P2 C3 CON-005 · brewery-details-omitted-fields · resolved · verified 2027-01-02 via #2861 · last seen 2026-12-27
- P2 C2 REL-001 · release-batch-sku-name-read · observed · last seen 2027-01-02
- P2 C3 CON-005 · import-state-code-validation · resolved · verified 2027-01-02 via #2645 · last seen 2026-12-28
- P2 C3 CON-005 · us-zip-validation · resolved · verified 2027-01-02 via #2645 · last seen 2026-12-28
- P2 C3 CON-005 · import-state-country-validation · resolved · verified 2027-01-02 via #2645 · last seen 2026-12-28
- P2 C3 CON-005 · compliance-lot-search-length · verified · last seen 2027-01-02
- P3 C3 CON-005 · order-line-quantity-scale · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-17
- P3 C3 DUP-004 · brewery-cola-permit-read · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P3 C3 DUP-002 · keg-sizes · resolved #2166 · verified 2026-12-22 via #2266 · last seen 2026-12-18
- P3 C3 DUP-002 · sale-channel-tax-treatments · resolved #2167 · verified 2026-12-22 via #2269 · last seen 2026-12-19
- P3 C3 DUP-002 · notification-reason-list · resolved #2165 · verified 2026-12-22 via #2265 · last seen 2026-12-19
- P3 C3 DUP-001 · keg-size-and-tax-treatment-enums · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-002 · keg-size-and-tax-treatment-lists · resolved · verified 2026-12-22 via #2266, #2269 · last seen 2026-12-17
- P3 C3 DUP-003 · cola-registry-permit-lookup · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-17
- P3 C3 DUP-002 · location-uses · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-17
- P3 C3 DUP-002 · location-uses · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-17
- P3 C3 DUP-004 · brand-price-group-lookup · resolved · verified 2026-12-22 via #2293 · last seen 2026-12-17
- P3 C3 DUP-002 · material-unit-list · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P3 C3 CON-005 · order-quantity-two-decimals · resolved · verified 2026-12-22 via #2310 · last seen 2026-12-18
- P3 C3 DUP-002 · staff-roles · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-18
- P3 C3 DUP-003 · required-env-reader · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-18
- P3 C3 REL-001 · chat-proposal-pending-latch · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-19
- P3 C3 DUP-003 · tap-board-closed-keg-fact · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-19
- P3 C3 DUP-005 · exponent-notation-check · resolved · verified 2027-01-02 via #2380 · last seen 2026-12-19
- P3 C3 DUP-005 · exponent-notation-check · resolved · verified 2027-01-02 via #2380 · last seen 2026-12-19
- P3 C3 DUP-003 · brand-prefix-package-name · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-19
- P3 C3 DUP-003 · invoice-balance-owner · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-21
- P3 C3 DUP-005 · location-name-validation · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-23
- P3 C3 CON-005 · pour-ounces-bounds · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-22
- P3 C3 DUP-002 · location-use-list · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P3 C3 DUP-002 · package-type-list · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P3 C3 CON-002 · pick-sheet-sku-total · resolved · verified 2027-01-02 via #2364 · last seen 2026-12-22
- P3 C3 DUP-006 · count-sheet-default-bin · resolved · verified 2027-01-02 via #2382 · last seen 2026-12-22
- P3 C3 CON-005 · past-requested-ship-date-warning · resolved · verified 2027-01-02 via #2366 · last seen 2026-12-22
- P3 C3 CON-005 · new-order-duplicate-sku · resolved · verified 2027-01-02 via #2366 · last seen 2026-12-22
- P3 C3 CON-002 · taproom-par-gap-precision · resolved · verified 2027-01-02 via #2364 · last seen 2026-12-22
- P3 C3 CON-002 · staged-put-back-precision · resolved · verified 2027-01-02 via #2364 · last seen 2026-12-22
- P3 C3 CON-002 · shortfall-quantity-sum · resolved · verified 2027-01-02 via #2364 · last seen 2026-12-22
- P3 C3 CON-005 · movement-destination-state · resolved · verified 2027-01-02 via #2355 · last seen 2026-12-22
- P3 C3 DUP-005 · typed-exponent-notation-check · resolved · verified 2027-01-02 via #2380 · last seen 2026-12-22
- P3 C3 DUP-002 · hand-entered-movement-types · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-22
- P3 C3 DUP-005 · decimal-notation-validation · resolved · verified 2027-01-02 via #2380 · last seen 2026-12-22
- P3 C3 CON-005 · brew-pull-amount-notation · resolved · verified 2027-01-02 via #2380 · last seen 2026-12-22
- P3 C3 CON-002 · brew-knockout-barrel-precision · resolved · verified 2027-01-02 via #2380 · last seen 2026-12-22
- P3 C3 CON-005 · brew-process-reading-validation · resolved · verified 2027-01-02 via #2351 · last seen 2026-12-22
- P3 C3 CON-008 · state-license-kind-display · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-22
- P3 C3 CON-002 · short-pick-missing-quantity · resolved · verified 2027-01-02 via #2364 · last seen 2026-12-22
- P3 C3 REL-001 · sheet-close-during-command · resolved · verified 2027-01-02 via #2382 · last seen 2026-12-22
- P3 C3 CON-005 · bin-move-finished-goods-precision · resolved · verified 2027-01-02 via #2364 · last seen 2026-12-22
- P3 C3 DUP-005 · int-cents-validator · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-22
- P3 C3 CON-008 · square-sale-revision-line-identity · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-22
- P3 C3 CON-002 · square-expected-consumption-display · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-22
- P3 C3 CON-008 · driver-route-refused-checkin-count · resolved · verified 2027-01-02 via #2344 · last seen 2026-12-22
- P3 C3 CON-008 · contract-inactive-material-edit · resolved · verified 2027-01-02 via #2349 · last seen 2026-12-22
- P3 C3 CON-002 · contract-quantity-storage-minimum · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-22
- P3 C3 DUP-002 · location-use-list · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-22
- P3 C3 CON-005 · ship-to-label-required · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-23
- P3 C3 DUP-002 · location-uses-list · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P3 C3 CON-008 · refused-beer-awaiting-check-in · resolved · verified 2027-01-02 via #2347 · last seen 2026-12-23
- P3 C3 CON-002 · pick-sheet-total-precision · resolved · verified 2027-01-02 via #2364 · last seen 2026-12-23
- P3 C3 CON-002 · pos-expected-consumption-volume · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-22
- P3 C3 CON-008 · pos-sale-item-identity · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-22
- P3 C3 CON-005 · material-contract-quantity-minimum · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-23
- P3 C3 CON-002 · pos-sale-expected-barrels-display · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-23
- P3 C3 CON-008 · square-sale-revision-identity · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-23
- P3 C3 CON-005 · credit-memo-qbo-push-eligibility · resolved · verified 2027-01-02 via #2366 · last seen 2026-12-22
- P3 C3 CON-008 · state-license-kind-display · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-23
- P3 C3 CON-005 · location-name-validation · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-23
- P3 C3 CON-005 · contract-quantity-minimum · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-22
- P3 C3 DUP-002 · location-use-list · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-22
- P3 C3 CON-002 · sku-batch-share-rounds-to-zero · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-22
- P3 C3 DUP-005 · whole-cents-validator · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P3 C3 CON-005 · qbo-credit-push-eligibility · resolved · verified 2027-01-02 via #2366 · last seen 2026-12-23
- P3 C3 CON-005 · credit-memo-push-eligibility · resolved · verified 2027-01-02 via #2366 · last seen 2026-12-23
- P3 C3 CON-002 · pos-expected-consumption-format · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-23
- P3 C3 CON-005 · pour-serving-size-bounds · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-23
- P3 C3 CON-005 · location-name-normalization · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-23
- P3 C3 CON-002 · pos-sale-expected-volume-display · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-23
- P3 C3 CON-008 · route-stop-awaiting-check-in · resolved · verified 2027-01-02 via #2347 · last seen 2026-12-23
- P3 C3 CON-002 · pos-sale-serving-ounces-display · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-23
- P3 C3 CON-005 · material-quantity-minimum · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-23
- P3 C3 CON-005 · past-requested-ship-date-warning · resolved · verified 2027-01-02 via #2366 · last seen 2026-12-23
- P3 C3 CON-008 · refused-beer-awaiting-check-in · resolved · verified 2027-01-02 via #2344 · last seen 2026-12-23
- P3 C3 CON-002 · square-sale-expected-volume-format · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-23
- P3 C3 CON-005 · bin-name-validation · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-23
- P3 C3 CON-005 · ship-to-label-validation · resolved · verified 2027-01-02 via #2365 · last seen 2026-12-23
- P3 C3 CON-008 · pos-sale-revision-line-identity · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-23
- P3 C3 CON-002 · pick-sheet-sku-totals · resolved · verified 2027-01-02 via #2364 · last seen 2026-12-23
- P3 C3 CON-008 · contract-inactive-material-display · resolved · verified 2027-01-02 via #2349 · last seen 2026-12-23
- P3 C3 CON-002 · shortfall-stock-totals · resolved · verified 2027-01-02 via #2364 · last seen 2026-12-23
- P3 C3 CON-002 · staged-restock-quantity · resolved · verified 2027-01-02 via #2364 · last seen 2026-12-23
- P3 C3 CON-002 · refused-return-outstanding-total · resolved · verified 2027-01-02 via #2380 · last seen 2026-12-23
- P3 C3 CON-005 · replenishment-transfer-quantity-decimals · resolved · verified 2027-01-02 via #2364 · last seen 2026-12-23
- P3 C3 DUP-004 · pos-sale-fact-projection · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-23
- P3 C3 DUP-002 · refused-return-command-by-billing · resolved · verified 2027-01-02 via #2350 · last seen 2026-12-23
- P3 C3 CON-002 · staged-restock-quantity · resolved · verified 2027-01-02 via #2364 · last seen 2026-12-23
- P3 C3 CON-002 · refused-return-outstanding-total · resolved · verified 2027-01-02 via #2380 · last seen 2026-12-23
- P3 C3 DUP-005 · int-cents-validator · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P3 C3 CON-002 · pos-expected-consumption-volume-display · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-23
- P3 C3 CON-002 · delivery-stop-outstanding-quantity-total · resolved · verified 2027-01-02 via #2380 · last seen 2026-12-23
- P3 C3 CON-002 · refused-outstanding-quantity · resolved · verified 2027-01-02 via #2380 · last seen 2026-12-23
- P3 C3 CON-002 · pos-expected-consumption-precision · resolved · verified 2027-01-02 via #2363 · last seen 2026-12-23
- P3 C3 CON-005 · qbo-credit-memo-push-eligibility · resolved · verified 2027-01-02 via #2366 · last seen 2026-12-23
- P3 C3 CON-003 · past-requested-ship-date-warning · resolved · verified 2027-01-02 via #2366 · last seen 2026-12-23
- P3 C3 CON-002 · batch-knockout-total · resolved · verified 2027-01-02 via #2644 · last seen 2026-12-28
- P3 C3 CON-005 · loss-reattribution-destination-state · resolved · verified 2027-01-02 via #2355 · last seen 2026-12-23
- P3 C3 CON-002 · batch-knockout-volume · resolved · verified 2027-01-02 via #2644 · last seen 2026-12-29
- P3 C3 CON-002 · refused-quantity-total-precision · resolved · verified 2027-01-02 via #2380 · last seen 2026-12-23
- P3 C3 CON-008 · transfer-stop-keg-line-identity · resolved · verified 2027-01-02 via #2908 · last seen 2026-12-24
- P3 C3 CON-002 · batch-knockout-turn-total · resolved · verified 2027-01-02 via #2644 · last seen 2026-12-25
- P3 C3 CON-002 · recorded-knockout-total · resolved · verified 2027-01-02 via #2644 · last seen 2026-12-25
- P3 C3 CON-002 · batch-knockout-total-precision · resolved · verified 2027-01-02 via #2644 · last seen 2026-12-26
- P3 C3 DUP-004 · customer-keg-deposit-balance-read · verified · last seen 2027-01-02
- P3 C3 DUP-004 · customer-keg-balance-read · verified · last seen 2027-01-02
- P3 C3 ARC-008 · qbo-customer-write-client · resolved · verified 2027-01-02 via #2548 · last seen 2026-12-26
- P3 C3 ARC-003 · brew-record-submit-reason · resolved · verified 2027-01-02 via #2663 · last seen 2026-12-28
- P3 C3 CON-002 · knockout-turn-total · resolved · verified 2027-01-02 via #2644 · last seen 2026-12-29
- P3 C3 DUP-002 · route-next-action · verified · last seen 2027-01-02
- P3 C3 DUP-002 · tap-opening-fill-values · verified · last seen 2027-01-02
- P3 C3 CON-008 · transfer-stop-keg-size · resolved · verified 2027-01-02 via #2908 · last seen 2026-12-31
- P3 C3 DUP-002 · tap-closing-fill-values · verified · last seen 2027-01-02
- P3 C3 DUP-005 · return-lines-input-schema · verified · last seen 2027-01-02
- P3 C3 DUP-002 · vessel-kind-list · verified · last seen 2027-01-02
- P3 C3 DUP-002 · shipment-return-reason-list · verified · last seen 2027-01-02
- P3 C3 CON-002 · packaging-unit-total-precision · verified · last seen 2027-01-02
- P3 C3 CON-005 · order-one-line-per-sku · verified · last seen 2027-01-02
- P3 C3 CON-008 · movement-source-reference · verified · last seen 2027-01-02
- P3 C3 CON-002 · standing-allocation-quantity-precision · verified · last seen 2027-01-02
- P3 C3 CON-008 · delivery-stop-material-unit · verified · last seen 2027-01-02
- P4 C3 DUP-005 · cents-input-validator · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-22
- P4 C3 DUP-003 · count-noun-pluralization · resolved · verified 2027-01-02 via #2386 · last seen 2026-12-24
- P4 C3 ARC-008 · new-order-snapshot-adapter · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-22
- P4 C3 ARC-008 · new-order-fixture-adapter · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-22
- P4 C3 ARC-001 · count-noun-pluralization · resolved · verified 2027-01-02 via #2386 · last seen 2026-12-24
- P4 C3 DUP-003 · count-noun-pluralization · resolved · verified 2027-01-02 via #2386 · last seen 2026-12-23
- P4 C3 DUP-008 · new-order-inventory-adapter · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P4 C3 DUP-003 · keg-count-pluralization · resolved · verified 2027-01-02 via #2386 · last seen 2026-12-23
- P4 C3 ARC-001 · keg-count-wording · resolved · verified 2027-01-02 via #2386 · last seen 2026-12-23
- P4 C3 ARC-008 · new-order-inventory-adapter · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P4 C3 ARC-008 · new-order-snapshot-adapter · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P4 C3 ARC-008 · new-order-inventory-adapter · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P4 C3 ARC-008 · new-order-snapshot-adapter · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P4 C3 DUP-008 · new-order-snapshot-adapter · resolved · verified 2027-01-02 via #2381 · last seen 2026-12-23
- P4 C3 DUP-003 · keg-count-plural-label · resolved · verified 2027-01-02 via #2386 · last seen 2026-12-24
- P4 C3 ARC-008 · recipe-default-price-group · resolved · verified 2027-01-02 via #2548 · last seen 2026-12-24
- P4 C3 ARC-008 · work-queue-transfer-kind · verified · last seen 2027-01-02

Blind agreement (public): 16 unique; both in the same group 1, A only 6, B only 9, different groups only 0. Conflicting assessments across all reviews: 1. Repeatability: no comparable history. Persistence (consecutive blind confirmations): 0 at 1/3, 0 at 2/3, 0 at 3/3.

Issue rules: DUP-002
