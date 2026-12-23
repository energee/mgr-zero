# Drift

Unresolved contradictions or omissions in artifacts the dreaming agent cannot
edit. Remove an item when the owning artifact is corrected.

- [ ] `.agents/superpowers/specs/2026-08-31-mgr-schema-design.md` §16.13 gives a `not_in_inventory` tap interval nominal yield but no beer identity when no brand exists behind it; PR #50 noted it is also absent from §16.16's open list.
- [ ] Taproom loss attribution (samples, taproom pours, and destroyed beer as distinct TTB removal types tied to a batch/lot, per `.agents/superpowers/specs/brewing-domain.md`) is still missing from the taproom variance screens. the live Taproom variance views are now the source of truth (`components/mgr/screens.tsx` and the wireframe file PR #50 cited are retired, PRs #58, #2012) — "Variance by brand" explained a POS-vs-count gap by named cause but never posts or classifies a removal type; still open (originally PR #50). PR #840 (#814) now lets a Taproom count shortage be classified Sold or Destroyed, but samples and split allocations remain unclassified: comps, staff drinks, and line cleaning still book as sold depletion.
- [ ] Known gap from PR #868: the filed-period correction guards on historical writes still compare `period_end >= date`, so pre-books history cannot be corrected once a later period is filed (`supabase/migrations/20261014100300_history_without_tanks.sql` and later). No decision yet.
- [ ] `docs/plans/agent-access.md` mentions the #mgr channel bot's reply rule but never points to `content/docs/slack-assistant.mdx` (#2020, #2028). The owner should add the pointer.
- [ ] `docs/plans/release-pool-and-ceilings.md` Status still reads "Not committed, not merged" on branch `feat/portal-order-summary`; PR #1903 merged to main. The owner should update the status line.
- [ ] Proposed `AGENTS.md` Negative (owner to decide): "Don't state behavior in a guide, runbook or README without reading the code that enforces it, and update every doc that states a rule you change." Role, recovery and stale-runbook findings recurred (#2270, #2301, #2314, #2317, #2318, #2319).
