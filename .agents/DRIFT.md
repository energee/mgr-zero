# Drift

Unresolved contradictions or omissions in artifacts the dreaming agent cannot
edit. Remove an item when the owning artifact is corrected.

- [ ] Taproom loss attribution (samples, taproom pours, and destroyed beer as distinct TTB removal types tied to a batch/lot, per `.agents/superpowers/specs/brewing-domain.md`) is still incomplete on the Taproom variance screens (originally PR #50). "Variance by brand" explains a POS-vs-count gap by named cause but posts no removal type. A count shortage can be classified Sold or Destroyed (PR #840), and line cleaning is marked Destroyed, but samples, comps and staff drinks still book as sold depletion.
- [ ] Known gap from PR #868: the filed-period correction guards on historical writes still compare `period_end >= date`, so pre-books history cannot be corrected once a later period is filed (`supabase/migrations/20261014100300_history_without_tanks.sql` and later). No decision yet.
- [ ] Proposed `AGENTS.md` Negative (owner to decide): "Don't state behavior in a guide, runbook or README without reading the code that enforces it, and update every doc that states a rule you change." Role, recovery and stale-runbook findings recurred (#2270, #2301, #2314, #2317, #2318, #2319, #2339, #2342, #2346, #2352, #2448, #2538).
- [ ] Proposed `AGENTS.md` Negative (owner to decide): "Don't ship state that outlives a send without testing a refused save, an unanswered save and a reload." Unrelated records were locked and kept entries were lost or mislabelled (#2413, #2420, #2435, #2440, #2448, #2538).
- [ ] `app/(app)/locations/location-form.tsx` runs `update_location` without a `target`, so one unanswered save blocks editing every other location (noted in PR #2538).
- [ ] `app/(app)/settings/settings-form.tsx` sends the stored reading hours with **Save brewery** because `update_brewery` requires them, so a stale tab can undo a change made on Production defaults. Fixing it needs a migration (PR #2431).
- [ ] `docs/plans/square-taproom-stock.md` Status lists phases 1a and 1b as approved and does not say 1a shipped in PR #2538. The owner should update the status line.
- [ ] `.github/workflows/dreaming.yml` takes the accepted base from the newest `dream:` commit on dev, not from the dev head that dream read, so PRs merged while a dream PR is open are never dreamed. #2322 missed #2323–#2332. #2358 was opened 2026-12-23 09:07Z and merged 2026-12-24 07:18Z; #2368–#2385 and #2387 merged in between and have no `PROGRESS.md` or `MEMORY.md` review.
