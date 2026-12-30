// What the run and batch pages offer once a tank is emptied, by role: the
// reconciliation link, and Complete batch when no tank is left to hold it.
// A batch in two tanks names both, and no tank is picked for the brewer.
// Also which cellar additions the batch and tank pages list (#2471).
import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import type * as ContextModule from "@/lib/commands/context";
import type * as RegistryModule from "@/lib/commands/registry";

const state = vi.hoisted(() => ({ roles: ["admin"], answers: {} as Record<string, unknown> }));
vi.mock("@/lib/brewery", () => ({ getActiveBrewery: async () => ({ id: "brewery", timeZone: "America/New_York" }) }));
vi.mock("@/lib/commands/context", async (original) => ({
  ...await original<typeof ContextModule>(), buildContext: async () => ({ roles: state.roles }),
}));
vi.mock("@/lib/mgr/page-query", () => ({ requirePagePermission: () => {}, runPageQuery: async (name: string, input: unknown) => {
  const answer = state.answers[name];
  return (typeof answer === "function" ? answer(input) : answer) ?? [];
} }));
vi.mock("@/lib/mgr/vessel-reading-status", () => ({ getReadingOverdueSince: async () => null }));
vi.mock("@/lib/commands/registry", async (original) => ({
  ...await original<typeof RegistryModule>(), breweryToday: async () => "2026-12-23",
}));

import BatchPage from "@/app/(app)/batches/[id]/page";
import { RecordBrewDayForm } from "@/app/(app)/batches/[id]/record-brew-day-form";
import { OccupancyActions } from "@/app/(app)/cellar/occupancy-actions";
import { BatchCompletionForm } from "@/app/(app)/cellar/batch-completion-form";
import VesselPage from "@/app/(app)/cellar/vessels/[id]/page";
import { BatchAdditions } from "@/components/mgr/views/batch-additions";
import { VesselDetailView } from "@/components/mgr/views/vessel-detail";
import { CellarTransferForm } from "@/app/(app)/cellar/cellar-transfer-form";
import type { Ctx } from "@/lib/commands/registry";
import RunPage from "@/app/(app)/packaging/[id]/page";
import { CountCorrection } from "@/app/(app)/packaging/[id]/count-correction";
import { RunClosedView } from "@/components/mgr/views/run-closed";
import { LatePackaging } from "@/app/(app)/packaging/late-packaging";
import { E } from "@/components/mgr/e";
import { MaterialCorrection } from "@/app/(app)/packaging/[id]/material-correction";

const id = "11111111-1111-4111-8111-111111111111";
beforeEach(() => { state.roles = ["admin"]; state.answers = {}; });

/** Every element drawn by a page or handed on in a prop, without rendering its client forms. */
function elements(node: ReactNode): { type: unknown; props: Record<string, ReactNode> }[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, ReactNode>>(node)) return [];
  return [{ type: node.type, props: node.props }, ...Object.values(node.props).flatMap(elements)];
}

it.each([
  ["brewer", "/packaging#pending-reconciliation"],
  ["warehouse", "/packaging"],
])("sends a %s back from a pending run to a section they can see", async (role, href) => {
  state.roles = [role];
  state.answers.get_packaging_run = { run: { id, run_no: 7, packaging_pending: true }, outputs: [], lot: null };
  const page = elements(await RunPage({ params: Promise.resolve({ id }) }));
  expect(page.map(element => element.props.href).filter(Boolean)).toEqual([href]);
});

it("asks for the counts before the batch is completed only while a tank's packaging is pending", async () => {
  const help = vi.spyOn(E, "help");
  const always = "Record the actual packages from a tank that was already emptied.";
  for (const [kind, asked] of [["pending", true], ["completion", false], ["transfer", false]] as const) {
    help.mockClear();
    state.answers.list_late_packaging_sources = [{ occupancyId: "stay", lossId: null, kind }];
    await LatePackaging({ ctx: { roles: ["admin"] } as Ctx, batchId: id });
    expect([kind, help.mock.calls[0]![0]]).toEqual([kind, asked ? `${always} Do this before completing the batch or filing its report.` : always]);
  }
  help.mockRestore();
});

const closedRun = (counts_correctable: boolean, materials_correctable = counts_correctable) => ({
  run: { id, run_no: 7, brand_name: "Pils", occupancy_id: "stay", planned_on: "2026-12-01", cancelled_at: null, started_at: "2026-12-01T00:00:00Z", closed_at: "2026-12-02T00:00:00Z", bbl_drawn: 1 },
  outputs: [{ id: "output", sku_id: "sku", sku_name: "Pils case", qty_planned: 10, qty_actual: 8, whole: false, bbl_per_unit: 0.1, bbl: 0.8 }],
  lot: null, counts_correctable, materials_correctable, finished_bin: { location_id: "wh", bin_id: "cold" },
});
const corrections = (page: ReactNode) => elements(page).filter(element => element.type === CountCorrection).map(element => element.props);

it.each(["admin", "brewer", "warehouse"])("offers a %s Correct counts on a closed run, from its latest correction", async role => {
  state.roles = [role];
  state.answers = {
    get_packaging_run: closedRun(true), get_packaging_tanks: { occupancies: [], planned: [] }, get_packaging_material_record: { records: [] },
    // Saved after the run was read, so its counts differ: the form must start from the counts its ID stands for.
    get_packaging_output_corrections: { corrections: [{ id: "first" }, { id: "latest", replacement_bbl_drawn: 0.6, replacement_outputs: [{ sku_id: "sku", qty_actual: 6 }] }] },
  };
  expect(corrections(await RunPage({ params: Promise.resolve({ id }) }))).toEqual([
    expect.objectContaining({ runId: id, previousCorrectionId: "latest", bblDrawn: 0.6, outputs: [expect.objectContaining({ sku_id: "sku", qty_actual: 6 })], finishedBin: { location_id: "wh", bin_id: "cold" } }),
  ]);
  state.answers.get_packaging_output_corrections = { corrections: [] };
  expect(corrections(await RunPage({ params: Promise.resolve({ id }) }))).toEqual([
    expect.objectContaining({ previousCorrectionId: null, bblDrawn: 1, outputs: [expect.objectContaining({ qty_actual: 8 })] }),
  ]);
});

it.each(["admin", "brewer", "warehouse"])("keeps count history visible to %s after editing is locked", async role => {
  state.roles = [role];
  const history = [{ id: "first", created_at: "2026-12-02T12:00:00Z", reason: "Recounted cases", previous_bbl_drawn: 1, replacement_bbl_drawn: 0.8, previous_outputs: [{ sku_id: "sku", qty_actual: 10 }], replacement_outputs: [{ sku_id: "sku", qty_actual: 8 }] }];
  state.answers = { get_packaging_run: closedRun(false), get_packaging_tanks: { occupancies: [], planned: [] }, get_packaging_material_record: { records: [] }, get_packaging_output_corrections: { corrections: history } };
  const page = await RunPage({ params: Promise.resolve({ id }) });
  expect(corrections(page)).toEqual([]);
  expect(elements(page).find(element => element.type === RunClosedView)?.props.model).toMatchObject({ countHistory: history });
});

it("does not offer Correct counts on a closed run whose counts can never be corrected", async () => {
  state.answers = { get_packaging_run: closedRun(false), get_packaging_tanks: { occupancies: [], planned: [] }, get_packaging_material_record: { records: [] }, get_packaging_output_corrections: { corrections: [] } };
  expect(corrections(await RunPage({ params: Promise.resolve({ id }) }))).toEqual([]);
});

it("offers Correct material actuals only where the materials can be corrected, and always shows their history", async () => {
  const record = { id: "record", corrects_id: null, actuals: [{ material_name: "Lid", used: 8 }], planned: [{ materialId: "lid" }] };
  const read = vi.fn(() => ({ revision: "r", planned: [], sources: [] }));
  for (const correctable of [true, false]) {
    read.mockClear();
    state.answers = {
      get_packaging_run: closedRun(false, correctable), get_packaging_tanks: { occupancies: [], planned: [] },
      get_packaging_material_record: { records: [record] }, get_packaging_close_plan: read, get_packaging_output_corrections: { corrections: [] },
    };
    const page = elements(await RunPage({ params: Promise.resolve({ id }) }));
    expect(page.filter(element => element.type === MaterialCorrection)).toHaveLength(correctable ? 1 : 0);
    expect(read).toHaveBeenCalledTimes(correctable ? 1 : 0);
    expect(page.find(element => element.type === RunClosedView)?.props.model).toMatchObject({ records: [record] });
  }
});

function openBatch(batch: object, occupancy: object | null, tanks: object[] = []) {
  state.answers = {
    ...state.answers, list_occupancies: tanks,
    get_brew_day: {
      batch: { id, batch_no: 12, brand_name: "Pils", intended_brand_id: "brand", recipe_version_id: null, planned_on: "2026-12-01", planned_bbl: 10,
        brewed_on: "2026-12-01", closed_at: null, cancelled_at: null, note: null, ...batch },
      occupancy, startedFrom: null, writeOffBbl: null, packagedBbl: null, packagingBrandIds: [], lossHistory: null,
    },
    get_brew_day_plan: { batch: { planned_vessel_id: null }, plan: { version: null, materials: [], ingredients: [] }, sources: [], pulls: [] },
    get_brew_record: { records: [] },
  };
  return BatchPage({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) });
}
const completions = (page: ReactNode) => elements(page).filter(element => element.type === BatchCompletionForm).map(element => element.props.batches);

it("offers Complete batch on an open batch with no tank left", async () => {
  expect(completions(await openBatch({}, null))).toEqual([[{ id, label: "B-0012 · Pils" }]]);
});

it("offers it once while a tank holds beer, and never after completion or to a role that cannot complete", async () => {
  // An occupied tank's own actions (OccupancyActions) already carry it.
  expect(completions(await openBatch({}, { id: "stay", vessel_id: "tank", initial_bbl: 10, started_at: "2026-12-01", vessel_name: "FV1" }))).toEqual([]);
  expect(completions(await openBatch({ closed_at: "2026-12-10T00:00:00Z" }, null))).toEqual([]);
  state.roles = ["warehouse"];
  expect(completions(await openBatch({}, null))).toEqual([]);
});

it("names every tank a batch is in and links each one, instead of offering the oldest tank's verbs", async () => {
  const tank = (vessel_id: string, vessel_name: string, bbl: number, batch_id = id) => ({ occupancy_id: vessel_id, vessel_id, vessel_name, batch_id, batch_no: 12, brand_name: "Pils", bbl });
  const small = { id: "small", vessel_id: "small", initial_bbl: 4.5, started_at: "2026-12-01", vessel_name: "FV1" };
  const page = elements(await openBatch({}, small, [tank("small", "FV1", 4.5), tank("large", "BT2", 17.5), tank("other", "FV9", 8, "other-batch")]));
  expect(page.filter(element => element.type === OccupancyActions)).toEqual([]);
  expect(page.map(element => element.props.href).filter(Boolean)).toEqual(["/cellar/vessels/small", "/cellar/vessels/large"]);
  expect(page.find(element => element.type === RecordBrewDayForm)?.props.model).toMatchObject({ vesselName: "FV1 and BT2", vesselHref: "/cellar" });
  expect(page.filter(element => element.type === BatchCompletionForm)).toHaveLength(1);
});

const addition = { id: "a1", added_on: "2026-12-10", stage: "dry_hop", vessel_name: "FV1", material_name: "Citra", unit: "lb", lot_code: "L-0790", qty: 4 };
/** list_batch_additions for one batch; any other batch has none. */
const additionsOf = (batch: string) => ({ batchId }: { batchId: string }) => batchId === batch ? [addition] : [];

it.each([
  ["in its first tank", {}, { id: "stay", vessel_id: "tank", initial_bbl: 10, started_at: "2026-12-01", vessel_name: "FV1" }],
  ["moved to another tank", {}, { id: "later", vessel_id: "brite", initial_bbl: 0, started_at: "2026-12-12", vessel_name: "BT1" }],
  ["completed", { closed_at: "2026-12-20T00:00:00Z" }, null],
])("lists a batch's additions on its page while it is %s", async (_, batch, occupancy) => {
  state.answers = { list_batch_additions: additionsOf(id) };
  const page = elements(await openBatch(batch, occupancy));
  expect(page.filter(element => element.type === BatchAdditions).map(element => element.props.additions)).toEqual([[addition]]);
});

it("lists on a tank's page the additions of the batch now in it, and none once it is empty", async () => {
  const drawn = async () => {
    const page = elements(await VesselPage({ params: Promise.resolve({ id: "tank" }) }));
    return renderToStaticMarkup(createElement(VesselDetailView, { model: page.find(element => element.type === VesselDetailView)!.props.model as never, editable: false }));
  };
  state.roles = ["brewer"];
  state.answers = {
    list_vessels: [{ id: "tank", name: "BT1", kind: "brite", capacity_bbl: 15, active: true }], get_gravity_unit: { effective: "plato" },
    list_occupancies: [{ occupancy_id: "stay", vessel_id: "tank", batch_id: id, batch_no: 12, brand_name: "Pils", bbl: 10 }], list_batch_additions: additionsOf(id), get_brew_day: { startedFrom: null },
  };
  expect(await drawn()).toMatch(/Additions[\s\S]*FV1[\s\S]*Citra/);
  expect(await drawn()).not.toContain("earlier additions");
  // Split off another batch: its own list is empty, so the page says where the earlier hops are.
  state.answers = { ...state.answers, list_batch_additions: [], get_brew_day: { startedFrom: { batch_id: "source", batch_no: 9, brand_name: "Pils" } } };
  expect(await drawn()).toMatch(/Any earlier additions are on <a[^>]*href="\/batches\/source"[^>]*>B-0009 · Pils<\/a>/);
  state.answers.list_occupancies = [];
  expect(await drawn()).not.toContain("Additions");
});

// Without the link the empty To list showed everyone an Add a vessel link to "#".
it.each([["admin", "/cellar/vessels/new"], ["brewer", null]])("gives a tank's own Transfer the %s answer when no other vessel exists", async (role, href) => {
  const ctx = { roles: [role], breweryId: "brewery" } as unknown as Ctx;
  const actions = elements(await OccupancyActions({ ctx, occupancyId: "stay", batch: { id, label: "B-0012 · Pils" } }));
  expect(actions.find(element => element.type === CellarTransferForm)?.props.addVesselHref).toBe(href);
});
