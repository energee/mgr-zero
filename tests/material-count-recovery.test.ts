import { createElement, type FormEvent, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { beginRecovery, readRecoveries } from "@/lib/commands/recovery";
import type { CommandAction } from "@/lib/commands/use-command-form";
import type * as CommandFormModule from "@/lib/commands/use-command-form";
import type { CycleCountViewModel } from "@/lib/mgr/cycle-count-view";
import type { TapInterval } from "@/lib/mgr/tap-board-state";
import * as tapBoardState from "@/lib/mgr/tap-board-state";

const { context, refresh } = vi.hoisted(() => ({ context: { actorId: "actor", breweryId: "brewery" }, refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/brewery-provider", () => ({ useBrewery: () => context.breweryId, useCommandContext: () => context }));
let checkingStorage = false;
vi.mock("@/lib/commands/use-command-form", async importOriginal => {
  const original = await importOriginal<typeof CommandFormModule>();
  return {
    ...original,
    useCommandAction(target: string): CommandAction {
      const action = original.useCommandAction(target);
      // SSR does not run effects. Supply the saved-request state a mounted client has hydrated.
      const pending = checkingStorage ? undefined : readRecoveries(sessionStorage, context).find(row => row.target === target) ?? null;
      return { ...action, pending, blocked: pending !== null };
    },
  };
});
let submit: (event: FormEvent) => Promise<void>;
let view: { model: CycleCountViewModel; frozen?: boolean };
vi.mock("@/components/mgr/discard-changes", () => ({ DiscardChanges: () => null }));
vi.mock("@/components/mgr/command-form", () => ({
  CommandForm: ({ children, footer }: { children: ReactElement<{ onSubmit: typeof submit }>; footer: ReactNode }) => {
    submit = children.props.onSubmit;
    return createElement("div", null, children, footer);
  },
  CommandFormMessage: ({ error, children }: { error?: string; children?: ReactNode }) => createElement("p", null, error, children),
}));
vi.mock("@/components/mgr/views/cycle-count", () => ({
  CycleCountView: (props: typeof view) => { view = props; return null; },
  CycleCountFooter: ({ retry, disabled }: { retry?: boolean; disabled?: boolean }) => createElement("button", { disabled }, retry ? "Retry record count" : "Record count"),
}));
let countSubmit: (event: FormEvent) => Promise<void>;
let correctionRendered = false;
let tapOpen: (kind: "tap" | "kick" | "swap", interval: TapInterval | null) => void;
vi.mock("@/components/mgr/views/weekly-count", () => ({
  WeeklyCountDraftView: ({ onSubmit }: { onSubmit: typeof countSubmit }) => { countSubmit = onSubmit; return createElement("p", null, "Worksheet"); },
  WeeklyCountCorrectionView: () => { correctionRendered = true; return null; },
  WeeklyCountPrintAction: () => null,
}));
vi.mock("@/components/mgr/views/tap-board", () => ({
  TapBoardView: ({ onOpen }: { onOpen: typeof tapOpen }) => { tapOpen = onOpen; return null; },
}));
import { CountForm } from "@/app/(app)/materials/count-form";
import { TaproomCountCorrection, TaproomCountForm, type DraftProjection } from "@/app/(app)/taproom/count-form";
import { TapBoard } from "@/app/(app)/taproom/board/tap-board";

const props = {
  materials: [{ id: "material", name: "Sanitizer", uom: "ml", packSize: 260 }],
  locations: [{ id: "old-location", name: "Receiving" }, { id: "new-location", name: "Storage" }],
  bins: [{ id: "old-bin", location_id: "old-location", name: "Old bin" }, { id: "new-bin", location_id: "new-location", name: "New bin" }],
  onHand: [{ material_id: "material", location_id: "new-location", bin_id: "new-bin", qty: 2000 }],
};
const originalInput = { locationId: "old-location", binId: "old-bin", revision: "original-preview", lines: [{ materialId: "material", qty: 520 }] };
const event = { preventDefault() {}, stopPropagation() {} } as FormEvent;

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("location", { pathname: "/materials" });
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) });
  checkingStorage = false;
  correctionRendered = false;
  refresh.mockClear();
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("recovers the saved count after remount without replacing its bin, quantities, preview or identity", async () => {
  const saved = beginRecovery(sessionStorage, context, "/materials", "record_material_count", originalInput, { target: "material-count:material" }).attempt;
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return { status: 200, json: async () => ({ ok: true, data: {}, requestId: saved.requestId }) };
  }));
  const html = renderToStaticMarkup(createElement(CountForm, props));
  expect(view.frozen).toBe(true);
  expect(view.model).toMatchObject({ locationId: "old-location", binId: "old-bin", lines: [{ qty: "520", unitIndex: 0, preview: "Saved request · quantity in base units" }] });
  expect(html).toContain("Retry record count");
  await submit(event);
  expect(requests).toEqual([{ breweryId: context.breweryId, name: saved.name, input: originalInput, requestId: saved.requestId, expectedContext: context }]);
  expect(readRecoveries(sessionStorage, context)).toEqual([]);
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps a previously uncertain count frozen when recovery is now forbidden", async () => {
  const saved = beginRecovery(sessionStorage, context, "/materials", "record_material_count", originalInput, { target: "material-count:material" }).attempt;
  vi.stubGlobal("fetch", vi.fn(async () => ({ status: 403, json: async () => ({ ok: false, error: { code: "forbidden", message: "Permission denied" } }) })));
  renderToStaticMarkup(createElement(CountForm, props));
  await submit(event);
  expect(readRecoveries(sessionStorage, context).map(row => row.requestId)).toEqual([saved.requestId]);
  renderToStaticMarkup(createElement(CountForm, props));
  expect(view.frozen).toBe(true);
  expect(view.model.lines[0].qty).toBe("520");
  expect(refresh).not.toHaveBeenCalled();
});

it("persists a zero-bucket taproom count before sending and blocks a remounted replacement", async () => {
  const projection: DraftProjection = { prior_count: null, starts_at: null, ends_at: "2026-12-12T12:00:00Z", as_of: "2026-12-12T12:00:00Z",
    reason: "missing_baseline", expected_bbl: null, coverage_complete: false, coverage_sources: [], mapped_lines: 0, unmapped_lines: 0, ignored_lines: 0, excluded_bbl: 0, unattributed_bbl: 0, rows: [] };
  const countProps = { breweryId: context.breweryId, snapshot: { location_id: "taproom", counted_on: "2026-12-12", prior_count: null, revision: "captured", lines: [] },
    projection, lotLabels: {}, roles: ["taproom"] as const, timeZone: "America/New_York" };
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Response lost after commit"); }));
  renderToStaticMarkup(createElement(TaproomCountForm, countProps));
  await countSubmit(event);
  expect(readRecoveries(sessionStorage, context)).toMatchObject([{ name: "record_taproom_count", target: "taproom-count:taproom",
    input: { locationId: "taproom", countedOn: "2026-12-12", revision: "captured", lines: [] } }]);
  const html = renderToStaticMarkup(createElement(TaproomCountForm, countProps));
  expect(html).toContain("Use Retry saved request before starting another count");
  expect(html).not.toContain("Worksheet");
});

it("blocks correction when a saved count at that location is still unresolved", () => {
  beginRecovery(sessionStorage, context, "/taproom", "record_taproom_count", { locationId: "taproom", lines: [] }, { target: "taproom-count:taproom" });
  const html = renderToStaticMarkup(createElement(TaproomCountCorrection, { locationId: "taproom", countId: "count", lines: [] }));
  expect(html).toContain("Use Retry saved request before correcting a count");
  expect(correctionRendered).toBe(false);
});

it("does not open another tap action after remount while its original request is unresolved", () => {
  const saved = beginRecovery(sessionStorage, context, "/taproom/board", "tap_keg", { locationId: "taproom" }, { target: "tap-board:taproom" }).attempt;
  const openSheet = vi.spyOn(tapBoardState, "openTapBoardSheet");
  renderToStaticMarkup(createElement(TapBoard, { breweryId: context.breweryId, locationId: "taproom", initial: { open: [], history: [] }, skus: [],
    timeZone: "America/New_York", navigation: { locations: [], location: "taproom" } }));
  tapOpen("tap", null);
  expect(openSheet).not.toHaveBeenCalled();
  expect(readRecoveries(sessionStorage, context).map(row => row.requestId)).toEqual([saved.requestId]);
});

it("does not send a new count before saved requests have been checked", async () => {
  checkingStorage = true;
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const html = renderToStaticMarkup(createElement(CountForm, props));
  expect(view.frozen).toBe(true);
  expect(html).toContain("disabled");
  await submit(event);
  expect(fetch).not.toHaveBeenCalled();
});
