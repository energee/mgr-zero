// tests/reschedule-confirmation.test.ts — a rescheduled batch or packaging run
// says so, and a planned batch's page shows the new date without a reload. The
// Prep and Brew day forms hold what was typed in state, which kept the old
// Planned line on screen under a Reschedule that had already saved.
import { createElement, type ReactElement } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ held: undefined as unknown, onReschedule: undefined as undefined | ((date: string) => void), toast: vi.fn(), ran: [] as unknown[][] }));
// `held` stands in for state a form set on an earlier render, before the page refreshed.
vi.mock("react", async original => ({ ...await original<typeof ReactModule>(), useState: (initial: unknown) => [seen.held ?? initial, () => {}] }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {} }) }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/components/mgr/views/plan-actions", () => ({ PlanActions: (props: { onReschedule: (date: string) => void }) => { seen.onReschedule = props.onReschedule; return null; } }));
vi.mock("@/lib/commands/use-command-form", () => ({
  // A successful run: the command's own success callback fires.
  useCommandAction: () => ({ busy: false, error: null, run: (name: string, input: unknown, onSuccess?: (data: unknown) => void) => { seen.ran.push([name, input]); onSuccess?.({}); return Promise.resolve(true); } }),
}));
import { ChangePlan } from "@/app/(app)/plan-actions";
import { PrepForm } from "@/app/(app)/batches/[id]/prep-form";
import { RecordBrewTimelineForm } from "@/app/(app)/batches/[id]/record-brew-day-form";

beforeEach(() => { seen.held = undefined; seen.ran = []; vi.clearAllMocks(); });

describe("Reschedule", () => {
  it.each([
    ["batch", "reschedule_batch", "batchId"],
    ["packaging_run", "reschedule_packaging_run", "runId"],
  ] as const)("toasts the new date once a %s is rescheduled", (kind, command, idKey) => {
    renderToStaticMarkup(createElement(ChangePlan, { kind, id: "p1", plannedOn: "2026-12-15" }));
    expect(seen.toast).not.toHaveBeenCalled();
    seen.onReschedule?.("2026-12-22");
    expect(seen.ran).toEqual([[command, { [idKey]: "p1", plannedOn: "2026-12-22" }]]);
    expect(seen.toast).toHaveBeenCalledWith("Rescheduled to Dec 22, 2026");
  });
});

describe("a planned batch's page after its date changes", () => {
  const typed = { title: "BAT-1", planned: "10 bbl · Dec 15, 2026", vesselId: "typed-tank", vessels: [], ingredients: [], later: [] };
  const fresh = { ...typed, planned: "10 bbl · Dec 22, 2026", vesselId: "saved-tank" };
  const tabHrefs = { Prep: "/p", "Brew day": "/b" };
  const shown = (element: unknown) => (element as ReactElement<{ model: typeof typed }>).props.model;

  it("Prep shows the new Planned line and keeps what was typed", () => {
    seen.held = typed;
    expect(shown(PrepForm({ batchId: "b1", model: fresh, tabHrefs }))).toMatchObject({ planned: "10 bbl · Dec 22, 2026", vesselId: "typed-tank" });
  });

  it("Brew day shows the new Planned line and keeps what was typed", () => {
    seen.held = typed;
    expect(shown(RecordBrewTimelineForm({ batchId: "b1", model: fresh as never, tabHrefs }))).toMatchObject({ planned: "10 bbl · Dec 22, 2026", vesselId: "typed-tank" });
  });
});
