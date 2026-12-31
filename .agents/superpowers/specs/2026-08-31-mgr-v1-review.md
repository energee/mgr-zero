# MGR v1 (`~/Repos/mgr`) — what to keep, what to leave

Reviewed with Ted 2026-08-31. Everything adopted below has shipped.

v1 ran January to August 2026: 832 commits, about 123k lines in `src/`, 276
migrations, 281 SQL functions. It ended **single-tenant** (migration 00002 removed
`brewery_id`), so its schema, RLS and UI framework do not transplant. Its lessons
and its domain knowledge do.

## 1. Lessons adopted

| # | Lesson | What happened in v1 | Where it lives now |
|---|---|---|---|
| 1 | **A multi-write command is one Postgres function** | supabase-js cannot span a transaction. Writes sequenced by the client lost real data: a half-saved recipe, lost units on a Square refund, a Square double allocation, and overwritten QuickBooks tokens. v1 spent July and August retrofitting RPCs (DECISIONS.md 2026-07-15) | `.agents/ARCHITECTURE.md` rule 5 |
| 2 | **External side effects carry a durable request identity** | A QuickBooks POST and the local write cannot share a transaction. Save the payload and a fixed `requestid` before sending, then retry with the same id | `lib/qbo.ts` |
| 3 | **Tax rules cost months to correct** | Taproom sales are taxpaid removals, not samples; which month a removal belongs to; loss thresholds | `brewing-domain.md` |
| 4 | **Prose rules drift; database checks do not** | Each check followed an advisor finding or a bug: security invoker, search path, definer functions, permissive RLS, write atomicity | `tests/schema-rules.test.ts`, `tests/write-atomicity.test.ts` |
| 5 | **Document numbers come from a trigger**, not from callers | Races and gaps | `private.set_doc_no()` |
| 6 | **AI proposes; a second step re-validates and commits** | v1 used two endpoints | `2026-09-07-mgr-ai-chat-design.md` |
| 7 | **Destructive DDL aborts if data exists** | v1 migrations 00294 and 00297 | `2026-08-31-mgr-schema-decisions.md` |

v1's mapping from movement types to TTB report lines is in
`~/Repos/mgr/docs/spec/workflows.md`, lines 167–235. Its entity rules are in
`~/Repos/mgr/docs/knowledge/entity-model.md`.

## 2. Left behind: do not bring these back

| Item | What it cost in v1 | MGR's answer |
|---|---|---|
| Generic entity DSL (`types/entity.ts`, `entity-detail-unified.tsx`, `entity-data-table.tsx`) | 34 `component:` escape hatches and 187 bespoke components. Only 14 of 71 list pages stayed generic. Re-cut three times | Primitives, then small composed components. UI may repeat until the rule of three |
| Writes from the browser, with RLS as the only server rule | Validation ran only in the browser | Command registry with server validation and a role check |
| Tenancy flip-flop (multi, then single, then a settings singleton, then `system_settings`) | Migrations 00001, 00002, 00043, 00247 | `brewery_id` and RLS everywhere, in both deployment modes |
| Editing and renumbering migrations | 7 renumberings, 6 migrations capturing drift from live, and one bug hidden for 200 migrations | Committed migrations are never edited (`AGENTS.md`, Authority) |
| Vessel status machine (`dirty → caustic_cleaned → ready → in_use`) | Defined in v1's `workflows.md` | No status column that will not be kept accurate |
| Enums stored three ways (`enum_values` table, PG enums, TypeScript) | Four fix-up migrations | PG enums and generated types |
| React Query with a 777-line `query-keys.ts` | Used in 142 files, plus a lint rule to police it | Server Components first. TanStack Query caches a few reads (#381, `lib/commands/query-cache.ts`); it is not the data layer |
| `entity_revisions`: a full-row audit on every change | Later used to reconstruct TTB figures | Append-only ledgers are the audit. Add revisions only for a non-ledger entity that needs history |
| Agent-harness sprawl | 16 CI workflows, 10 of them scheduled agents. A code-graph tool merge-looped on its own metadata. "quality-regrade ran 10 times producing nothing" | One line per item in `PROGRESS.md`, and worktrees only under `.agents/worktrees/`. The goals of one CI workflow and a 60-line `AGENTS.md` did not hold |
| Instruction files rewritten often (`CLAUDE.md` edited 42 times) | `AGENTS.md` grew back to 280 lines | Enforce with lint and tests, not prose |
| Integrations before users (MongoDB sync, Slack, Square, notifications, 25 AI tools) | 281 SQL functions | Build an integration in its own slice |
| Component tests against a mocked Supabase | They tested the mock's shape | Tests hit a real database |
| Dependencies with one consumer | 14 `overrides` pins; knip found 134 unused exports | A new dependency is ask-first |
