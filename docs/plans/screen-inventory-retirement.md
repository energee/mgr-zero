# Retire the screen inventory

The signed-in application is the UI specification. The plan below records the pre-cutover audit, phase boundaries and rollback requirements. For current development instructions see `AGENTS.md`; for a local walkthrough see `README.md`.

## Cutover measurements

| Surface | Before | After |
| --- | ---: | ---: |
| Simulated MGR screens | 243 | 0 |
| External frames | 17 | 0 |
| Route mapping records | 243 | 0 |
| Inventory-specific TypeScript files | 65 | 0 |
| Direct test importers of those files | 106 | 0 |
| Interactive guide embeds | 146 | 0 |
| Product pages | 110 | 110 |
| Product view files | 191 | 191 |
| Domain `*-view.ts` files | 128 | 128 |
| API operation headings and role rows | 345 each | 345 each |

The removed TypeScript boundary contained 9,243 lines. Tests still need inputs: 40 test-only modules contain 2,820 lines, including purchasing control spies. These are not published or selectable screens. Two cropped images illustrate receiving and wholesale ordering. These counts are not a net line-saving estimate.

Previously, changing the options in the PO material picker meant keeping a sample draft, its adapter and the live form in agreement. Now `new-po-form.tsx` supplies the actual ordered materials and `new-po.tsx` renders them. A label change needs only the view and relevant behavioral assertions or customer guidance. It does not need a second interaction path.

Legacy index, explorer and numeric frame URLs redirect temporarily to `/docs`. No frame number is interpreted as a product record. Integration anchors remain on `/docs/integrations`.

## Checkout evidence

Baseline: `599ca250238ce745728be75bbde2efa40f7a3d36`, clean `energee/rebuild`, level with `origin/main`. Static source audit, not a browser run, database proof or assertion that every mapped view renders identically.

| Measure | Previous | This checkout |
| --- | ---: | ---: |
| MGR records | 243 | 243 |
| External frames | 17 | 17 |
| Live page files | 110 | 110 (91 staff, 11 auth, 8 portal) |
| Mapping rows | 243 | 243 distinct names; 110 distinct page paths |
| Inventory candidate files | 65 | 65 under the boundary below |
| Lines in those files | ~9,122 | 9,243 |
| Shared presentation files | 187 | 187 of 191 view TSX files |
| Shared view-model files | 127 | 127 of 128 `*-view.ts` files |
| Guide embeds | 146 | 131 staff + 15 portal |
| Direct test importers | 106 | 106 test files plus two parity helper fixtures |
| Registered operations | 345 | 345 distinct names, 345 matching headings, 345 matrix rows |
| Designed operations published | 0 | 0 |

How to repeat and interpret the counts:

- Expand `SCREENS` in `components/mgr/screens.tsx`: 253 ordinary records plus two invoice factories producing three and four records. Separate `venue` records. Compare `SCREEN_ROUTES` names and its `file` and `additionalFiles` paths with `page.tsx` under the three product route groups. Dialog owners are not extra pages. Never renumber records while published.
- Follow local relative and `@/` imports and re-exports, including type edges, from the three product trees and root layout versus `screens`, `screen-explorer`, `screen-index`, `screen-embed`, `frame-persona` and `screen-routes`. Count common files, not JSX instances or exported symbols. All 191 view files and 128 model files are reachable on the product side. No product edge to the registry of screens or `lib/mgr/fixtures` surfaced. Reachability alone does not authorize deletion.
- Count newline characters in 48 `lib/mgr/fixtures` files, `components/mgr/fixtures/batch-completion.tsx`, 12 TSX files in `components/mgr/` (`screens`, five `screen-*` files, `frame-persona`, `fixture-adapters`, `demo-screens`, `composer-demo`, `replenishment-demo`, `venue`), and four `lib/mgr/` modules (`demo-personas`, `screen-explorer`, `screen-links`, `screen-routes`). This includes test-only `fixtures/pars.ts` and the type dependency from `brand-icons.tsx` to `venue.tsx`. It excludes CSS, assets, the frame page and shared controls. The old line total was not reproduced. This is a measurement boundary, not a deletion list or a savings estimate.
- Count direct local imports from `tests/**/*.test.{ts,tsx}` into that set, not source reads or URL strings. Separately search for file reads, `SCREENS`, frame URLs, MDX components, CSS and workflow paths. Count `<Screen` as a whole tag name in both guides.
- Compare literal registrations reachable from `lib/commands/all.ts`, including pre-tenant definitions, with operation headings in `content/docs/api/`. Cross-check the role block and generated backlog. Applying the current annotation exclusions leaves `get_chat_operations_digest` as an unmatched integration name, already excluded by `INTEGRATION`. Zero published backlog does **not** mean every design note shipped. Preserve unresolved decisions separately from the API.

## Domain decisions retained at cutover

These were design ideas, not promises to customers:

- Taproom variance has no brand-by-period projection for a recurring trend.
- The invoice query does not report email delivery. Sending is not proof of delivery.
- Purchase orders do not supply recent material lots. Read the actual package when receiving.
- Roll counts have no automatic conversion. Count in base units.
- Fermentation-reading corrections must preserve request replay and version checks. Do not infer a correction contract from an editable field.

## Delivery and proof

Use a separate reviewable change per phase, smaller domain changes for Phase 4. Base each PR on current main after its prerequisites land; no stacked branches. Keep the app and remaining inventory usable at every boundary. Record the before/after counts, changed behavior, tests and visual evidence in each PR. Revert the affected change as a unit, in reverse dependency order if necessary. No hosted changes, deployments, new dependencies, migration edits, database redesign or moving SQL rules into TypeScript.

Keep the existing engineering gates until their owners change in Phase 5. Start behavioral changes with a failing Vitest case. Use the installed Next.js guides before framework changes. Run affected tests and callers, `bunx tsc --noEmit` and `bun run lint`; retain the repository screen-only suite for screen-only changes and full `bun run test` proof for changes requiring it. Run database tests on the locked local test stack (`scripts/test-db.sh`, `:54352`), never dev. Verify the target before any seed or reset. Use the branch-scoped `agent-browser` procedure in the browse skill against the actual dev server, close the session, and compare phone and desktop at the same data, permission and state. Keep simplify/review, MDX safety, CI tests and `bun run build` gates. No visual redesign. Stop on lost behavior, unexplained output changes or missing proof.

## 1. API documentation only

Keep `POST /api/command`, `lib/commands/**`, schemas, role checks, agent visibility, integration handlers and SQL untouched. Keep screen annotations intact: `screen-routes.ts` still uses them to decide which records are gated.

| Owner | Proposed change |
| --- | --- |
| `lib/mgr/api-operations.ts` | Keep registration via `all`, `listTools()` and `getCommandDefinition()`. Remove `SCREENS`, `screenOperations`, annotation parsing, integration exclusions, `ApiStatus`, `status`, `screens` and the second merge/sort. Use registered fields only. Preserve area precedence, alphabetical order, `any`, customer, role arrays and authenticated pre-tenant semantics. Fail on a missing definition rather than documenting an empty schema. |
| `lib/mgr/api-reference.ts` | Render each area directly from registered operations. Remove the planned table, status filtering, `BACKLOG_PATH` and `renderBacklog`. Keep headings, anchors, MDX escaping, field tables, validated samples, write request IDs, pre-tenant envelope, matrix and error rendering. |
| `lib/mgr/api-errors.ts`, `content/docs/api/index.mdx` | Remove the designed-operation sentence from the `404 unknown_command` remedy at its source. Rewrite availability, matrix introduction and operations introduction, retaining `#availability` and other anchors. Regenerate the error block; no change to status, code, meaning or authorization. |
| `scripts/write-api-docs.ts`, `scripts/land-pr.sh` | Generate only marked MDX blocks. Remove backlog writing, logging and staging. Keep marker validation, migration lock, docs staging, proof and landing gates. Delete only the generated `.agents/superpowers/plans/2026-09-06-api-operations-backlog.md`; older design plans are historical, not generation inputs. |
| `.github/workflows/http-api-agent.yml` | Restrict tools and staged changes to API MDX. Reject out-of-scope edits before running trusted code. Remove screen validation, backlog staging, line-7 count extraction and roadmap PR text. Preserve no-op, trusted regeneration, non-evaluating MDX checks, diff checks, patch transfer, three-way publication, branch, permissions, schedule and `API: none`. Reject symlinks before the generator reads or writes paths. |
| `scripts/validate-api-agent-screens.ts` | Remove only when **all** screen edits are rejected, including previously valid literal edits. No replacement TS parser. |
| `.agents/agents/http-api.md`, `.agents/ARCHITECTURE.md` | Replace screen classification, alias editing and designed-count instructions with registry coverage and prose verification. In CI report implementation discrepancies, never edit TypeScript. Keep interactive and CI authority distinct. `.pi/prompts/http-api.md` already delegates. |
| `tests/api-docs.test.ts` | Compare exact sorted registry and documented names, kinds, areas and role coverage, not just membership or a fixed count. Preserve schema, examples, pre-tenant, nullability, idempotency, error, links, canonical operation and refusal checks. Replace designed/backlog checks and screen-edit success fixtures with allowed prose regeneration, forbidden source edits before execution, no-op and patch publication cases. Retain adversarial cases at the narrower boundary. |
| `tests/api-backlog-empty.test.ts`, `vitest.config.mts` | Retire the newline-only backlog test and its explicit suite entry. Keep API and documentation workflow tests runnable. |

**Accept:** capture generated blocks before editing. Run `bun run docs:api` twice; second output identical, all 13 area blocks and the matrix byte-identical to baseline, only the specified error remedy changed inside generated blocks. Compare against the current registry, not a permanent 345 constant. No generator path to React inventory, no live backlog consumer or recreated file. Run `bunx vitest run tests/api-docs.test.ts tests/documentation-agent-workflow.test.ts tests/docs.test.ts tests/registry.test.ts tests/api-command.test.ts` with the appropriate local test environment, plus `bunx vitest run --config vitest.mdx.config.mts tests/mdx-safety.test.ts`. Parse-check workflow YAML. Verify disallowed source, symlink and active MDX changes cannot publish. Inspect `/docs/api`, a sample area and anchors. **Rollback:** revert generator, prose, tests, workflow, validator, landing changes and backlog together; regenerate with the restored version.

## 2. Real local demonstrations

`scripts/seed-dev.ts` provisions Demo Brewing, one Auth user and admin membership, not a working brewery. Reuse `assertLocalSeedUrl`, `findUserByEmail`, the existing setup instructions and domain setup patterns in `tests/helpers.ts`. Do not import the test harness into the app. Confirm local dev `:54342` and its matching API URL, separate from test. Preserve loopback refusal before privileged client creation. Refuse ambiguous ownership or role mismatches rather than overwriting an existing developer's account.

Extend the existing seed with deterministic fictional data and separate admin, sales, warehouse, brewer, taproom and customer-only logins. Use real memberships and ordinary authorized operations for workflows; reserve privileged setup for local bootstrap. Build locations/bins, materials, vendors, contracts, draft/sent/part-received POs, tracked lots, recipes, active vessels, packaged stock, priced customer offers, orders, delivery stops, invoices and traceable compliance periods. Use stable identities and request IDs for replay. Never dispatch real email, provider writes or hosted jobs. Keep disconnected integrations honest; exercise provider-specific recovery in the existing integration harness.

**Accept:** run seed twice and after interruption with no duplicate memberships, documents or ledger effects. Run `tests/seed-dev-{early,url,user}.test.ts` and relevant tenancy/portal tests. Sign in through real staff and portal entry points. Walk each domain from list to detail and verify allowed and denied actions, cross-account isolation and nonempty data. Document local credentials and reproducible starting states in README. **Rollback:** revert seed changes; do not delete shared dev rows or reset a developer's stack. Use a disposable local dataset for repeatable proof.

## 3. Customer guides without simulated frames

Review each embed in context. Keep task instructions, existing heading IDs, useful examples, integration guidance and recovery details. Replace only high-value spatial explanations with cropped, accessible screenshots from Phase 2, free of secrets and real identities. Remove explorer walkthroughs in both guides. Use ordinary Markdown images; no new rendering system. Keep `/docs/integrations` as a useful prose guide, transferring venue guidance before removing its index in Phase 5.

Remove `Screen` from `components/mdx.tsx` and MDX safety permissions once the last guide embed is gone. Separate the inventory-only `ScreenIndex` and `ScreenExplorer` registration and generated TOCs from the guide render path while their pages still exist. Do not remove shared `ScreenIframe` or reorder `SCREENS`. Update `.agents/agents/documentation-maintainer.md` and its tests so automation cannot reintroduce embeds. Preserve the bounded guide publication allowlist; screenshots are reviewed assets, not new agent write authority.

**Accept:** zero guide embeds, explorer links or required registry imports. Check `tests/docs.test.ts`, `guide-anchors`, `design-docs`, `documentation-agent`, publication workflow and MDX safety tests. Verify links, search, sidebar, images, mobile readability, integration instructions and still-published frame URLs. **Rollback:** restore guide text, registration and safety rules as one change while the full inventory still exists.

## 4. Behavioral tests, purchasing first

For each assertion record its disposition in the domain PR: preserve visible output/interactions, preserve business correctness, replace convenient fixture inputs with minimal local typed data or real DB setup, or isolate inventory-only enforcement for Phase 5. Never drop a mixed file by name. Keep parity gates running until cutover. Do not move the fixture library wholesale into tests.

- Start with `tests/purchasing-view.test.ts`: retain disabled prompts, verbs, units, decimal costs, correction and closure forms, draft behavior and Bill states. Separate inventory identity checks. Keep `purchasing`, `purchase-order-closure`, `receipt-correction` and `qbo-push` database/integration coverage. Establish the Phase 6 regression cases now.
- Continue with production and compliance, inventory and packaging, sales and delivery, invoicing and integrations, then portal, roles, auth and shared controls. `mgr-screens.test.ts` includes recipe calculations and visible labels. `app-screen-parity.test.ts` includes in-place order editing and repack opening. `screen-view-composition.test.ts` checks mounted wrappers and slots. Preserve the outcomes, not the requirement for two trees.
- Migrate live checks from `tests-e2e/{mobile-command-surface,ask-mgr-navigation,search-pick-accessibility,register-layout,accessibility-followups,palette-smoke,chat-previews}.ts`. Four import the registry; all seven reference retired URLs. Exercise actual keyboard navigation, overlay reachability, layout, search, chat and recovery. Keep real provider-free settings previews separate from Slack replicas.

**Accept:** each domain's old behavioral cases have equivalent direct proof, including negatives. No behavior suite needs inventory data or URLs; only explicitly classified simulation/parity checks remain. Run each migrated suite and live browser flow before removing its old input. **Rollback:** revert one domain's test migration, not unrelated coverage.

## 5. One coordinated cutover

Prerequisites: Phases 1–4 green, no live dependency unaccounted for, historical frame order intact. Carry forward the four `SCHEMA-GATE` notes (brand-period trend, invoice delivery state, recent material lots, roll conversion) in the relevant product decision records, not as promised capabilities. Preserve other unique domain notes before deleting their only copy.

- Remove the registry, generated factories, inventory adapters and fixtures, persona overrides, simulated taps/navigation, route map, explorer, frame and width controls, venue replicas/CSS and parity-only tests/helpers together. Audit `E.*` simulated targets, app-shell and `MeSheet` slots. `brand-icons.tsx` uses `Venue` for `VENUE_MARKS`; keep actual provider marks. `E.face`, Team, Me and `UserAvatar` share initials/photo behavior; remove synthetic defaults and unused mock assets only after confirming live callers. Keep real chat previews and business inventory movements.
- Remove the frame page, inventory MDX pages, custom TOCs and full-width branches in `app/(docs)/docs/[[...slug]]/page.tsx`, remaining MDX registrations/permissions, metadata, sidebar and search references. Retain `/docs/integrations` with prose and meaningful anchors. Use explicit temporary redirects in `next.config.ts` for `/docs/screens` and `/docs/screens-explore` to `/docs`. Retire numeric `/screens/frame/:s` bookmarks to the same neutral destination, never another record or tenant URL. Hashes cannot be resolved server-side. Check old hashes, first/last/out-of-range indices, malformed paths and existing guide redirects. Remove obsolete `proxy.ts` exemptions only where unused; keep CSP, nonces, auth and framing protections.
- Replace the inventory-first sections of the agent guide and `.agents/ARCHITECTURE.md`, retire `screen-parity`, and update code-review and issue-resolution skills, README, docs automation, Vitest lists, CI selectors and proof commands that name retired files. Keep unrelated review, security, lint, migration, docs and landing rules. Do not rewrite historical logs.

**Replacement instruction:** Start at the live route or trigger. Follow its authorized query and command through the actual form and reusable view. Use `E` controls first. Keep filters in queries, domain invariants in their current owners and missing facts absent. Record unresolved product decisions explicitly. Prove visible behavior and permissions with focused tests and seeded phone/desktop walkthroughs. Update customer instructions when behavior changes. No duplicate rendering or parity artifact is required.

**Accept:** no active registry, simulated navigation, venue renderer, mapping, parity gate, inventory import or broken automation reference. Check source reads and URLs as well as imports. Build docs and app, run CI, test redirects signed in and out, compare seeded live screenshots and rerun role and portal journeys. **Rollback:** revert the whole cutover including redirects, assets and tooling; restore the exact original array order, never a partial registry.

## 6. Purchasing as the first production simplification

Keep `app/(app)/purchase-orders/` pages thin. Keep `new-po-form.tsx` and `[id]/po-actions.tsx` responsible for live state, command execution, navigation and recovery. Review `components/mgr/views/{new-po,receive-po,purchase-orders,receipt}.tsx` with their four `lib/mgr/*-view.ts` models. Remove manufactured single-option lists, selection by fixture key, formatted snapshot-only inputs, fake links and optional controls proven unnecessary. Retain genuine mode and permission differences, including no Bill action. Trace vendor-detail `PurchaseOrderRows`, planning drafts, material links and receipt deep links. Do not merge components by file count.

**Regression gate before edits:** add missing direct tests for the following outcomes, particularly the two-step save failure and live form interactions. Run the Phase 4 purchasing suites and exercise the real forms on phone and desktop.

- Vendor-first material ordering, zero/one/multiple active contracts, cost defaults and overrides, brewery-local lead-time dates, decimal quantities/cents and tracked versus untracked lots.
- Create and edit drafts including a saved inactive vendor. Save and mark sent uses the saved ID. Save failure never sends. Send failure exposes the existing draft and prevents a second save. Verify the resulting rows, not just text.
- Partial and final receipt, location/bin selection, actual costs, immutable correction history and stock compensation. Cancellation versus close-short, required reasons, sibling form submission and refused transitions.
- Bill eligibility and confirmation, denied roles, rejected, pending/unknown and posted states. Retry the exact request without duplicate posting. Keep existing concurrency, idempotency and tenant isolation proofs. No external posting during demonstration.

**Accept:** same appearance, command payloads, authorization, navigation and recovery with no fixture-only purchasing branches. **Rollback:** revert the production simplification and retain the independent regression tests.

## 7. Incremental adoption and measurement

Document the resulting live route → form → reusable view pattern briefly in the ownership guide. Apply it elsewhere only when that domain changes. Repeat the baseline measurements on the final revision. Report actual removed and retained files/lines separately from tests and screenshots, remaining direct importers and URLs, operation and route coverage, and the files needed for a representative purchasing change. Compare against an equivalent historical edit rather than promising a percentage. **Accept:** ordinary UI edits need no registry, route map, persona, tap rule or simulated counterpart. **Rollback:** revert individual domain changes independently; do not reinstate a second application.
