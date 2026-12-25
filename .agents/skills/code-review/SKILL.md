---
name: code-review
description: Review an MGR pull request, commit range, or working-tree diff against MGR's own rules and report every verified defect. Use when asked for a code review, PR review, or review comment, and in CI (claude-code-review.yml). Read-only; does not fix what it finds.
---

# MGR code review

Find and report every verifiable defect this change introduces.

## Scope

- Resolve the target: a PR number, a commit range, or the working tree. With no target, review the current branch's PR, else the branch against `origin/dev`.
- Reviewing is read-only. Do not edit files, commit, push, or rerun workflows.
- Anchor to one head SHA. If the head moves before you post, re-read the diff and recheck every finding.

## Evidence

- The full diff (`gh pr diff <n>` or `git diff <base>...<head>`), the PR body, and the changed files list.
- Surrounding code for every hunk: the whole changed function, its callers, and the tests that cover it.
- For a changed SQL function, the latest earlier definition in `supabase/migrations/`, to see exactly what changed.
- History where intent is unclear: `git log -L` or `git blame` on the changed lines.
- Rules: `AGENTS.md` (Negatives, Authority) and `.agents/ARCHITECTURE.md` (iron rules, gates, conventions).

## What to check

**MGR rules**
1. Reinvented helper, component, query, table, or trigger. Verify: grep `lib/mgr`, `lib/`, `components/mgr/e.tsx`, and `supabase/migrations` for the same job under another name.
2. Swallowed error or silent fallback. Verify: each `catch`, `?? default`, `|| true`, and early return either reaches the caller or carries a comment saying why it is safe.
3. Predicate filtered in the page instead of the query. Verify: a `.filter` on query results in a page or view names a rule the registered query could take as an input.
4. Abstraction with one caller, an option nobody asked for, or work outside the PR's stated scope. Verify: count callers; compare the diff with the PR body.
5. Domain logic outside a registered command (iron rule 1). Verify: route handlers and pages call `defineCommand`/`defineQuery` handlers, not tables.
6. A mutation that is not one idempotent `security definer` RPC with `search_path = ''` and database-derived actor, tenant, and role checks (iron rule 5). Verify: read the RPC body and its grants.
7. A new tenant table without `brewery_id`, RLS, composite tenant FKs, and an index leading with `brewery_id`; a policy calling bare `auth.uid()` or a definer helper per row (iron rule 3, schema conventions). Verify: read the migration.
8. `createAdminClient()` outside its allowed files (iron rule 4). Verify: grep the diff; lint misses relative and dynamic imports.
9. An `UPDATE` or `DELETE` on `inventory_movements`, or a caller-supplied `bbl` (iron rule 2). Verify: grep the diff.

**Migrations**
10. A redefined function that drops later work. Verify: diff the new body against the latest earlier definition, not the first one.

**Concurrency and state**
11. Concurrency: two requests interleave and break an invariant. Verify: name the competing writer and the lock or constraint that orders them.
12. A state transition the guard misses. Verify: list each status the row can have and check the command refuses the ones it must.
13. Authorization: a new command, query, or policy admits only the roles that should see the data. Verify: compare the role list with similar commands.

**Truth of text**
14. Text the code now contradicts, anywhere in the repo. Verify: read every sentence the diff adds or leaves next to changed behavior, and check it against the code path. Then list each label, limit, rule, path, and name the diff changes, and grep the old wording in `content/docs/` (guides and `api/`), `docs/`, `.agents/`, command descriptions, comments, and tests. Report every stale place in one finding.
15. A customer-visible change without an update to `content/docs/staff-guide.mdx` or `content/docs/portal-guide.mdx`. Verify: the diff touches the guide that covers the screen.

**Scripts and CI**
16. A check chained with `git commit` or `git push` in one command (Negative 17). Verify: read each changed shell line.
17. A pipeline whose status comes from `| tail`, `| grep`, or the last command, hiding an earlier failure. Verify: check `set -o pipefail` or per-command exit handling.

**Tests and screens**
18. A logic change without a test that fails without it. Verify: the diff's test exercises the changed branch, through the real code path and not a copy of it.
19. A live form or dialog that bypasses shared controls, fabricates values or loses role restrictions, validation, error recovery or responsive behavior. Verify the mounted route and command contract against AGENTS.md “Live UI development”.

**Plain correctness**
20. Wrong results, broken error paths, null and empty inputs, off-by-one, units (bbl, cents), time zones, and data written by older code. Verify: trace one concrete input through the changed path.

## Verify each candidate

- It is introduced or made reachable by this change, not pre-existing.
- It has a concrete trigger: an input, an interleaving, or a state.
- You traced the path and read the nearby guards, callers, and tests.
- Discard it only if disproven, pre-existing, pure style, or already caught by `tsc` or lint.
- CI already rejects a view without `security_invoker`, an edited or out-of-order migration, and a stale migration lock. Do not check these, but question a PR that loosens the check itself.

## Report

Report every verified finding by severity, each with a confidence from 0 to 100; a low score goes last, never dropped. One entry per finding:

`[P1] Short title — path/to/file.ts:123` (confidence 80)
Trigger: what input or interleaving causes it.
Impact: what goes wrong for whom.

Severity: P0 data loss, security, or tenancy breach; P1 wrong behavior users hit; P2 edge case or misleading text; P3 minor.

## Posting

Post only when the user asks, or in CI mode.

In CI mode:
- Post one inline comment per finding with `mcp__github_inline_comment__create_inline_comment`, with `confirmed: true`.
- Always post exactly one summary with `gh pr comment <n> --body '<text>'`. Use single quotes and no heredoc, `$(...)`, or backticks.
- The summary starts with `## Code review`, names the full 40-character head SHA (`gh pr view <n> --json headRefOid`), and lists the findings or says in one line why there are none.
- Post the summary even when the review fails partway; say what was not reviewed.
