# Drift

Unresolved contradictions or omissions in artifacts the dreaming agent cannot
edit. Remove an item when the owning artifact is corrected.

- [ ] Taproom loss attribution (samples, taproom pours, and destroyed beer as distinct TTB removal types tied to a batch/lot, per `.agents/superpowers/specs/brewing-domain.md`) is still incomplete on the Taproom variance screens (originally PR #50). "Variance by brand" explains a POS-vs-count gap by named cause but posts no removal type. A count shortage can be classified Sold or Destroyed (PR #840), and line cleaning is marked Destroyed, but samples, comps and staff drinks still book as sold depletion.
- [ ] Known gap from PR #868: the filed-period correction guards on historical writes still compare `period_end >= date`, so pre-books history cannot be corrected once a later period is filed (`supabase/migrations/20261014100300_history_without_tanks.sql` and later). No decision yet.
- [ ] Proposed `AGENTS.md` Negative (owner to decide): "Don't state behavior in a guide, runbook or README without reading the code that enforces it, and update every doc that states a rule you change." Role, recovery and stale-runbook findings recurred (#2270, #2301, #2314, #2317, #2318, #2319, #2339, #2342, #2346, #2352, #2448, #2538, #2552, #2579, #2593).
- [ ] Proposed `AGENTS.md` Negative (owner to decide): "Don't ship state that outlives a send without testing a refused save, an unanswered save and a reload." Unrelated records were locked and kept entries were lost or mislabelled (#2413, #2420, #2435, #2440, #2448, #2538, #2552, #2556, #2573).
- [ ] `docs/plans/square-taproom-stock.md` Status says phases 1a and 1b are approved and does not say they shipped (PRs #2538, #2577). The owner should update the status line.
- [ ] Enter in a typed box can still submit a permanent action on forms including Receive purchase order, Record brew day, Return shipment and Record movement; only `app/(app)/orders/[id]/ship-form.tsx` ignores it. PR #2542 lists the forms, from reading the code.
