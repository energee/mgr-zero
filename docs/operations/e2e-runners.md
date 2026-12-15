# E2E runners

Start the local seeded app as described in README. Set `LOCAL_ORIGIN` to the URL printed by Next. These scripts open real routes as the local admin. They do not start a server, create users, submit brewery changes or connect providers.

```bash
bun tests-e2e/search-pick-accessibility.ts "$LOCAL_ORIGIN"
bun tests-e2e/palette-smoke.ts "$LOCAL_ORIGIN"
bun tests-e2e/chat-previews.ts "$LOCAL_ORIGIN"
```

For `bun tests-e2e/mobile-command-surface.ts "$LOCAL_ORIGIN"`, export these values from the local seed output:

| Variable | Seed field |
| --- | --- |
| `MGR_E2E_OCCUPANCY_ID` | `occupancyId` |
| `MGR_E2E_STARTED_RUN_ID` | `startedRunId` |
| `MGR_E2E_CLOSED_RUN_ID` | `correctionRunId` |

The 390×500 viewport approximates a short phone screen, not a real soft keyboard. Set `MGR_E2E_SCREENSHOTS` to a local output directory for captures.

`ask-mgr-navigation.ts`, `register-layout.ts` and `accessibility-followups.ts` take the same origin. Their restricted steps require an already authorized local account via `MGR_E2E_SUPERADMIN_EMAIL` and `MGR_E2E_SUPERADMIN_PASSWORD`. The seed grants no such access. For the connected chat gallery, supply an already connected local staff login in `MGR_E2E_STAFF_EMAIL` and `MGR_E2E_STAFF_PASSWORD` and append `--connected`. Default chat coverage checks the disconnected state.

`bun run test:e2e` drives the browser with `agent-browser` (Vercel's browser
automation CLI) instead of Playwright. It runs agent-browser's bundled Chrome
by default; `E2E_ENGINES=lightpanda,chrome` re-enables the engine-fallback
chain (each engine gets freshly seeded data; the script prints which engine
passed). Lightpanda renders the app but is currently blocked by
engine/adapter gaps: Lightpanda currently cannot drive React controlled inputs (checked 2026-08-31); retest after
`brew upgrade lightpanda` or an agent-browser release. The script starts its own `next dev` on port
3100 (not 3000, so it never collides with another worktree's dev server on
the same repo), reusing one already running there, and stops what it
started on both success and failure. It needs `bunx supabase start` and a
`.env.local` in place, same as the vitest suite. See `tests-e2e/portal-smoke.ts`.
