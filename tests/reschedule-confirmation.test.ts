// A rescheduled plan shows its new date without losing typed pulls or brew readings.
import { createElement } from "react";
import type * as ReactModule from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";

const seen = vi.hoisted(() => ({
  held: undefined as unknown, fresh: undefined as unknown,
  onReschedule: undefined as undefined | ((date: string) => void), toast: vi.fn(), ran: [] as unknown[][],
  busy: false, blocked: false, pending: false, succeeded: null as string | null,
}));
// Only the form keeps its earlier state; its real child views render the model it passes.
vi.mock("react", async original => {
  const react = await original<typeof ReactModule>();
  return { ...react, useState: (initial: unknown) => react.useState(initial === seen.fresh ? seen.held : initial) };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {} }) }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/components/mgr/views/plan-actions", () => ({ PlanActions: (props: { onReschedule: (date: string) => void }) => { seen.onReschedule = props.onReschedule; return null; } }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandAction: () => ({
    busy: seen.busy, blocked: seen.blocked, pending: seen.pending, succeeded: seen.succeeded, error: null,
    run: (name: string, input: unknown, onSuccess?: (data: unknown) => void) => { seen.ran.push([name, input]); onSuccess?.({}); return Promise.resolve(true); },
  }),
}));
import { ChangePlan } from "@/app/(app)/plan-actions";
import { PrepForm } from "@/app/(app)/batches/[id]/prep-form";
import { RecordBrewTimelineForm } from "@/app/(app)/batches/[id]/record-brew-day-form";

beforeEach(() => {
  seen.held = undefined; seen.fresh = undefined; seen.ran = [];
  seen.busy = false; seen.blocked = false; seen.pending = false; seen.succeeded = null;
  vi.clearAllMocks();
});

const typed: BrewTimelineViewModel = {
  title: "BAT-1", planned: "10 bbl · Dec 15, 2026", vesselId: "typed-tank",
  vessels: [
    { id: "typed-tank", name: "FV Typed", kind: "fermenter", capacity_bbl: 20 },
    { id: "saved-tank", name: "FV Saved", kind: "fermenter", capacity_bbl: 20 },
  ],
  ingredients: [{ key: "malt", name: "Malt", materialId: "m", stage: "mash", plan: 10, unit: "lb", packSize: 1,
    source: { materialId: "m", locationId: "l", binId: "b", lotId: null, lot: null, bin: "Brewery / Stock" }, packs: "3", loose: "0", confirmed: true }],
  sources: [{ material_id: "m", material_name: "Malt", unit: "lb", location_id: "l", location_name: "Brewery", bin_id: "b", bin_name: "Stock", lot_id: null, lot_code: null, qty: 100 }],
  later: [], targets: {}, initialBbl: "8.5", brewedOn: "2026-12-20", process: { knockoutTempF: "71" },
};
const tabHrefs = { Prep: "/p", "Brew day": "/b" };

function timelineHtml() {
  return renderToStaticMarkup(createElement(RecordBrewTimelineForm, { batchId: "b1", model: typed, tabHrefs }));
}

function submitButton(html: string) {
  return html.match(/<button\b[^>]*type="submit"[^>]*>[\s\S]*?<\/button>/)?.[0];
}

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
  const fresh: BrewTimelineViewModel = { ...typed, planned: "10 bbl · Dec 22, 2026", vesselId: "saved-tank",
    ingredients: typed.ingredients.map(row => ({ ...row, packs: "9" })),
    initialBbl: "10", brewedOn: "2026-12-22", process: { knockoutTempF: "68" } };

  beforeEach(() => { seen.held = typed; seen.fresh = fresh; });

  it("Prep renders the new Planned line and keeps the typed vessel and pull quantity", () => {
    const html = renderToStaticMarkup(createElement(PrepForm, { batchId: "b1", model: fresh, tabHrefs }));
    expect(html).toContain("10 bbl · Dec 22, 2026");
    expect(html).not.toContain("Dec 15, 2026");
    const vessel = html.match(/<button\b[^>]*aria-label="Vessel"[^>]*>[\s\S]*?<\/button>/)?.[0];
    expect(vessel).toContain("FV Typed");
    expect(vessel).not.toContain("FV Saved");
    expect(html).toContain('value="3"');
    expect(html).not.toContain('value="9"');
  });

  it("Brew day renders the new Planned line and keeps typed knockout, date, process and ingredients", () => {
    const html = renderToStaticMarkup(createElement(RecordBrewTimelineForm, { batchId: "b1", model: fresh, tabHrefs }));
    expect(html).toContain("10 bbl · Dec 22, 2026");
    expect(html).not.toContain("Dec 15, 2026");
    const vessel = html.match(/<button\b[^>]*aria-label="Vessel"[^>]*>[\s\S]*?<\/button>/)?.[0];
    expect(vessel).toContain("FV Typed");
    expect(vessel).not.toContain("FV Saved");
    expect(html).toContain('value="8.5"');
    expect(html).toContain('value="71"');
    expect(html).toContain("Dec 20, 2026");
    expect(html).toContain("3 lb");
    expect(html).not.toContain("9 lb");
  });
});

describe("brew day request locks", () => {
  it("offers Record brew day while idle", () => {
    const button = submitButton(timelineHtml());
    expect(button).toContain("Record brew day");
    expect(button).not.toContain(' disabled=""');
  });

  it("shows Recording only while a request is in flight", () => {
    seen.busy = true;
    const button = submitButton(timelineHtml());
    expect(button).toContain("Recording…");
    expect(button).toContain(' disabled=""');
  });

  it.each(["checking recovery", "unknown outcome", "succeeded"] as const)("locks inputs without claiming a send during %s", state => {
    seen.blocked = state !== "succeeded";
    seen.pending = state === "unknown outcome";
    seen.succeeded = state === "succeeded" ? "request-id" : null;
    const html = timelineHtml();
    const button = submitButton(html);
    expect(button).toContain("Record brew day");
    expect(button).toContain(' disabled=""');
    expect(html).not.toContain("Recording…");
    expect(html.match(/<button\b[^>]*aria-label="Edit Malt"[^>]*>/)?.[0]).toContain(' disabled=""');
    expect(html.match(/<button\b[^>]*aria-label="Malt pulled"[^>]*>/)?.[0]).toContain(' disabled=""');
    expect(html.match(/<input\b[^>]*value="8.5"[^>]*>/)?.[0]).toContain(' disabled=""');
    expect(html.match(/<input\b[^>]*value="71"[^>]*>/)?.[0]).toContain(' disabled=""');
    expect(html).toMatch(/<fieldset disabled=""><label[^>]*><button[^>]*role="switch"[^>]*aria-label="Ingredients pending"/);
    if (seen.pending) expect(html).toContain("Use Retry saved request");
    else expect(html).not.toContain("Use Retry saved request");
  });
});
