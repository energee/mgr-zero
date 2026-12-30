// A rescheduled plan shows its new date without losing typed pulls or brew readings.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BrewTimelineViewModel } from "@/lib/mgr/brew-prep-view";

const seen = vi.hoisted(() => ({
  onReschedule: undefined as undefined | ((date: string, plannedBbl?: number) => void), toast: vi.fn(), ran: [] as unknown[][],
  busy: false, blocked: false, pending: false, succeeded: null as string | null,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {} }) }));
vi.mock("sonner", () => ({ toast: { success: seen.toast } }));
vi.mock("@/components/mgr/views/plan-actions", () => ({ PlanActions: (props: { onReschedule: (date: string, plannedBbl?: number) => void }) => { seen.onReschedule = props.onReschedule; return null; } }));
vi.mock("@/lib/commands/use-command-form", () => ({
  useCommandAction: () => ({
    busy: seen.busy, blocked: seen.blocked, pending: seen.pending, succeeded: seen.succeeded, error: null,
    run: (name: string, input: unknown, onSuccess?: (data: unknown) => void) => { seen.ran.push([name, input]); onSuccess?.({}); return Promise.resolve(true); },
  }),
}));
import { ChangePlan } from "@/app/(app)/plan-actions";
import { RecordBrewTimelineForm } from "@/app/(app)/batches/[id]/record-brew-day-form";

beforeEach(() => {
  seen.ran = [];
  seen.busy = false; seen.blocked = false; seen.pending = false; seen.succeeded = null;
  vi.clearAllMocks();
});

const typed: BrewTimelineViewModel = {
  startingGravity: { text: "", unit: "plato" },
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
  return renderToStaticMarkup(createElement(RecordBrewTimelineForm, { batchId: "b1", model: typed, onChange() {}, tabHrefs }));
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

  it("sends a batch's changed barrels and toasts the whole plan (#2729)", () => {
    renderToStaticMarkup(createElement(ChangePlan, { kind: "batch", id: "p1", plannedOn: "2026-12-15", plannedBbl: 6 }));
    seen.onReschedule?.("2026-12-15", 16);
    expect(seen.ran).toEqual([["reschedule_batch", { batchId: "p1", plannedOn: "2026-12-15", plannedBbl: 16 }]]);
    expect(seen.toast).toHaveBeenCalledWith("Planned for Dec 15, 2026 · 16 bbl");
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
