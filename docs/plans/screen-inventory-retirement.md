# Retire the screen inventory

Status: shipped 2026-12-13 (#2012). The signed-in application is the UI specification. For how to work now, see `AGENTS.md` "Live UI development". For a local walkthrough, see `README.md`.

## Why

MGR kept a simulated copy of its own UI: 243 screens, 17 external frames, a route map and 146 guide embeds. The copy was 65 TypeScript files and 9,243 lines, and 106 test files imported it. Changing the options in one picker meant keeping a sample draft, its adapter and the live form in agreement. An ordinary UI change needs no registry entry, route map, simulated persona or second drawing to compare. Do not bring back a second application.

## Rules that still hold

- Tests need inputs, not screens. `tests/fixtures/` holds typed sample data. Nothing in it is published or selectable.
- When a test is replaced, keep the outcome it proved, refusals included. Do not drop a mixed test file by name.
- Guides use prose and ordinary Markdown images. A screenshot is a reviewed asset. It gives a documentation agent no new write authority.
- Apply the route → form → reusable view pattern to another domain only when that domain changes. Do not merge components to lower the file count.

## Redirects and rollback

- `next.config.ts` sends `/docs/screens`, `/docs/screens-explore` and `/screens/frame/:s` to `/docs`. The redirects are temporary, not permanent.
- A frame number was an array position, not a stable identifier. Never map one to a product record or to another page.
- To roll back, revert the whole cutover: redirects, assets and tooling together. Restore the exact original array order, never a partial registry.

## Drawn once, not promised

The old screens drew these. They are not promises to customers. D9, D11, D12 and D14 are decisions in `.agents/superpowers/specs/2026-09-27-v1-completeness-audit.md`.

- Taproom variance has no brand-by-period projection for a recurring trend (D11).
- The invoice query does not report email delivery. Sending is not proof of delivery (D14).
- Purchase orders do not supply recent material lots. Read the actual package when receiving (D12).
- A material count is recorded in base units. Cycle count and Count sheet also accept the material's pack and convert it (D9, #1936).

The old screens also drew a fermentation reading as an editable field. That is now built another way: `void_fermentation_reading` voids a reading, can record its replacement, and keeps the original in the log. Do not infer a correction contract from an editable field.
