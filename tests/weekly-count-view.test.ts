import { expect, it, vi } from "vitest";
import { Children, createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WeeklyCountCorrectionView, WeeklyCountDraftView, WeeklyCountPrintAction, WeeklyCountView } from "../components/mgr/views/weekly-count";
import { weeklyCount } from "./fixtures/taproom";
import { readFileSync } from "node:fs";
import { countDraftFromSnapshot, correctionStateFromReceipt, updateCorrectionReason, updateCountQuantity, updateCountDisposition, beginCorrectionAttempt, beginCountAttempt, failCorrectionAttempt, failCountAttempt } from "../lib/mgr/taproom-count-state";
import type { StaffRole } from "@/lib/commands/registry";
import type * as CommandFormModule from "@/components/mgr/command-form";
import { BinCountForm } from "@/app/(app)/locations/bin-count-form";
import { CommandQueryProvider } from "@/components/mgr/query-provider";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/brewery-provider", () => ({ useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }) }));
vi.mock("@/lib/commands/use-command-form", () => ({ useCommandForm: () => ({ open: true }) }));

// Portaled dialog bodies do not render on the server; expose an open body's real children.
vi.mock("@/components/mgr/command-form", async (original) => {
  const real = await original<typeof CommandFormModule>();
  return { ...real, CommandForm: ({ open, trigger, children }: { open: boolean; trigger?: ReactNode; children: ReactNode }) =>
    createElement("div", null, trigger, open ? children : null) };
});

it.each([
  ["weekly count", () => WeeklyCountDraftView({ state: weeklyCount.draft!, roles: ["taproom"], lotLabels: {}, timeZone: "UTC" })],
  ["correction", () => WeeklyCountCorrectionView({ state: weeklyCount.receipt!.correctionForm!, open: true })],
  ["bin count", () => BinCountForm({ bin: { id: "cold", name: "Cold" }, stock: [], timeZone: "UTC" })],
] as const)("keeps Enter in a number box from posting a %s", (_, draw) => {
  type KeyEvent = { key: string; target: { tagName: string }; preventDefault: () => void };
  let onKeyDown: ((event: KeyEvent) => void) | undefined;
  // Render with real React hooks, retaining the form's event handler before HTML serialization.
  function CountForm() {
    const view = draw();
    Children.forEach(view.props.children, child => {
      if (isValidElement<{ onKeyDown?: typeof onKeyDown }>(child) && child.type === "form") onKeyDown = child.props.onKeyDown;
    });
    return null;
  }
  renderToStaticMarkup(createElement(CommandQueryProvider, { scope: { actorId: "actor", breweryId: "brewery" } }, createElement(CountForm)));
  const stops = (key: string, tagName: string) => {
    const preventDefault = vi.fn();
    onKeyDown?.({ key, target: { tagName }, preventDefault });
    return preventDefault.mock.calls.length > 0;
  };
  expect(stops("Enter", "INPUT")).toBe(true);
  expect(stops("Tab", "INPUT")).toBe(false);
  expect(stops("Enter", "BUTTON")).toBe(false);
  expect(stops(" ", "BUTTON")).toBe(false);
  expect(stops("Enter", "TEXTAREA")).toBe(false);
});

it("summarizes the pending sale and destruction beside Record count without offsetting excess stock", () => {
  let state = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [
    { bin_id: "cold", bin_name: "Cold", sku_id: "case", sku_name: "Case", brand_id: "brand", brand_name: "Brand", bbl_per_unit: .1, lot_id: null, qty_before: 12 },
    { bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Keg", brand_id: "brand", brand_name: "Brand", bbl_per_unit: .5, lot_id: null, qty_before: 3 },
  ] }, null);
  const renderBar = (roles: StaffRole[] = ["taproom"]) => {
    const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state, roles, lotLabels: {}, timeZone: "America/New_York" }));
    return html.slice(html.indexOf("sticky bottom-0"));
  };
  expect(renderBar()).toContain("Still needed: a count for 2 of 2 buckets.");
  expect(renderBar()).not.toContain("All match recorded stock.");
  state = updateCountQuantity(state, state.draft.lines[0].key, "2");
  state = updateCountQuantity(state, state.draft.lines[1].key, "2");
  expect(renderBar()).toContain("11 short: 11 sold, 0 destroyed. Only Admin can correct a saved count.");
  expect(renderBar()).toContain('data-variant="irreversible"');
  state = updateCountDisposition(state, state.draft.lines[1].key, "destroyed");
  expect(renderBar()).toContain("11 short: 10 sold, 1 destroyed.");
  expect(renderBar(["admin"])).not.toContain("Only Admin can correct");
  state = updateCountQuantity(state, state.draft.lines[0].key, "14");
  expect(renderBar()).toContain("1 short: 0 sold, 1 destroyed. 2 more than recorded. Warehouse will check.");
  state = updateCountQuantity(state, state.draft.lines[0].key, "12");
  state = updateCountQuantity(state, state.draft.lines[1].key, "3");
  expect(renderBar()).toContain("All match recorded stock.");
  state = updateCountQuantity(state, state.draft.lines[1].key, "5");
  expect(renderBar()).toContain("2 more than recorded. Warehouse will check.");
  expect(renderBar()).not.toContain("All match recorded stock.");
});

it("freezes the shared bucket controls while keeping exact retry available", () => {
  let state = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [{ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Actual keg", brand_id: "brand", brand_name: "Actual brand", bbl_per_unit: 0.5, lot_id: "private-lot-id", qty_before: 3 }] }, { prior_count: null, expected_bbl: null, reason: "no_pos_coverage", rows: [] });
  state = updateCountQuantity(state, state.draft.lines[0].key, "2");
  const saving = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state: beginCountAttempt(state, "frozen-request"), roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  expect(saving).toContain("Recording…");
  state = failCountAttempt(beginCountAttempt(state, "frozen-request"), "unknown", "No response");
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state, roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  expect(html).toContain("Retry unchanged count");
  expect(html).toContain("disabled");
  // Taproom sees the worksheet row in place of the lot code, so the field is named by it.
  expect(html).toContain('aria-label="Same as recorded: 3 · Actual keg · Cold · Worksheet row 1"');
  expect(html).not.toContain("worksheet row 1");
  expect(html).not.toContain("private-lot-id");
  expect(html).not.toContain('href="/taproom');
});

it.each(["admin", "taproom", "warehouse"] as const)("guides a fresh same-day %s worksheet to the saved count without offering a duplicate", (role) => {
  const prior = { id: "saved-today", counted_on: "2026-09-12" };
  const state = countDraftFromSnapshot({ location_id: "taproom", counted_on: prior.counted_on, prior_count: prior, revision: "fresh", lines: [
    { bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Actual keg", brand_id: "brand", brand_name: "Actual brand", bbl_per_unit: 0.5, lot_id: null, qty_before: 2 },
  ] }, { prior_count: prior });
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state, roles: [role], lotLabels: {}, timeZone: "America/New_York", print: createElement(WeeklyCountPrintAction) }));
  expect(html).toContain("Print current stock labels");
  expect(html).toContain('href="/taproom?location=taproom&amp;count=saved-today#saved-count"');
  expect(html).toContain("Open saved count");
  expect(html).not.toContain("Record count");
  expect(html).not.toContain("Physical count");
  if (role === "admin") expect(html).toContain("If eligible, use Correct count");
  else {
    expect(html).toContain("Ask Admin to review");
    expect(html).not.toContain("use Correct count");
  }
});

it.each([false, true])("respects saved correction eligibility (%s) rather than offering every same-day count a correction", (eligible) => {
  const receipt = { ...weeklyCount.receipt!, canCorrect: eligible };
  const render = (roles: StaffRole[]) => renderToStaticMarkup(createElement(WeeklyCountView, { model: { ...weeklyCount, roles, receipt }, draft: null }));
  expect(render(["admin"]).includes(">Correct count<")).toBe(eligible);
  expect(render(["taproom"])).not.toContain(">Correct count<");
});

it.each([
  { quantity: "", status: "No count entered yet.", counted: 0 },
  { quantity: "0", status: "Count entered: 0.", counted: 1 },
  { quantity: "3", status: "Matches recorded stock.", counted: 1 },
  { quantity: "4", status: "1 more than recorded. Warehouse will check.", counted: 1 },
  { quantity: "2", status: "Count entered: 2.", counted: 1 },
])("distinguishes an explicit physical count of $quantity from unanswered stock", ({ quantity, status, counted }) => {
  const initial = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [{ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Keg", brand_id: "brand", brand_name: "Brand", bbl_per_unit: .5, lot_id: null, qty_before: 3 }] }, null);
  const state = updateCountQuantity(initial, initial.draft.lines[0].key, quantity);
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state, roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  const input = html.match(/<input[^>]*aria-label="Physical count[^>]*>/)![0];
  expect(html).toMatch(/<label[^>]*>Physical count<\/label>/);
  expect(input).toContain(`value="${quantity}"`);
  expect(input).toContain('placeholder="Blank"');
  expect(html).toContain(status);
  expect(html).toContain(`${counted} of 1 counted`);
  for (const label of ["Same as recorded: 3", "None: 0"]) {
    expect(html).toMatch(new RegExp(`<button[^>]*type="button"[^>]*>${label}</button>`));
  }
  if (quantity === "") expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Record count<\/button>/);
  else expect(html).toMatch(/<button(?![^>]*disabled="")[^>]*type="submit"[^>]*>Record count<\/button>/);
});

it("asks for empty kegs to be kicked before the count, naming what is on tap", () => {
  const render = (model: object) => renderToStaticMarkup(createElement(WeeklyCountView, { model: { ...weeklyCount, receipt: undefined, boardHref: "/taproom/board", ...model } }));
  const html = render({ onTap: { counted: ["2 Porter", "1 Pils"], missing: [] } });
  expect(html).toContain("On tap now: 2 Porter, 1 Pils.");
  expect(html).toMatch(/Kick any empty keg on the <a[^>]*href="\/taproom\/board"/);
  expect(html).not.toContain("no row to count");
  for (const none of [render({ onTap: { counted: [], missing: [] } }), render({})]) {
    expect(none).not.toContain("On tap now");
    expect(none).not.toContain("no row to count");
  }
});

it("names a keg on tap the worksheet has no row for, and who corrects its stock (#2790)", () => {
  const render = (onTap: object, roles: StaffRole[] = ["taproom"]) => renderToStaticMarkup(createElement(WeeklyCountView, { model: { ...weeklyCount, receipt: undefined, boardHref: "/taproom/board", roles, onTap } as typeof weeklyCount }));
  const both = render({ counted: ["2 Porter"], missing: ["1 Pils"] });
  expect(both).toMatch(/On tap now: 2 Porter\. .*then count each keg still on tap as one\./);
  expect(both).toContain("On tap with no row to count: 1 Pils. Ask Admin or Warehouse to correct the stock here before you record the count.");
  expect(both.match(/Kick any empty keg/g)).toHaveLength(1);
  // With no keg to count, nothing asks for one to be counted; an empty one still comes off first.
  const none = render({ counted: [], missing: ["1 Pils"] });
  expect(none).not.toContain("count each keg still on tap as one");
  expect(none).toMatch(/On tap with no row to count: 1 Pils\. Kick any empty keg on the <a[^>]*href="\/taproom\/board"[^>]*>Tap board<\/a> first\./);
  for (const role of ["admin", "warehouse"] as const) {
    expect(render({ counted: [], missing: ["1 Pils"] }, [role])).toContain("Correct the stock here before you record the count.");
  }
});

it("keeps correction permission and explicit slot suppression in the shared page", () => {
  const render = (role: "admin" | "warehouse") => renderToStaticMarkup(createElement(WeeklyCountView, { model: { ...weeklyCount, roles: [role] }, draft: null }));
  expect(render("admin")).toContain("Correct count");
  expect(render("warehouse")).not.toContain("Correct count");
  expect(render("admin")).not.toContain("Record count");
  expect(render("admin")).not.toContain("Open count");
});

it("distinguishes the physical excess from stock open to correction", () => {
  const state = correctionStateFromReceipt("saved-count", [{
    id: "extra", sku_name: "Amber", bin_name: "Cold", lot_id: null, lot_code: null,
    qty_before: 2, qty_counted: 2, excess_counted: 30,
  }]);
  const html = renderToStaticMarkup(createElement(WeeklyCountCorrectionView, { state, open: true }));
  expect(html).toContain("Cold · counted 30 of 2 recorded");
  expect(html).toContain("Only correct this row if there was a shortage");
  expect(html).toContain("until the next count");
});

it("#1382 labels count corrections by their saved lot code without displaying the lot UUID", () => {
  const lotId = "12345678-1234-4234-8234-123456789abc";
  const state = correctionStateFromReceipt("saved-count", [{
    id: "saved-line", sku_name: "Hazy · ½ bbl keg", bin_name: "Cold",
    lot_id: lotId, lot_code: "COUNTED-TO-ZERO", qty_before: 7, qty_counted: 0,
  }]);
  const html = renderToStaticMarkup(createElement(WeeklyCountCorrectionView, { state, open: true }));
  expect(html).toContain("Cold · Lot COUNTED-TO-ZERO · counted 0 of 7 recorded");
  // Each field and its two step buttons name the product, bin and lot, not only "Corrected units".
  expect(html.match(/aria-label="[^"]*Corrected units · Hazy · ½ bbl keg · Cold · Lot COUNTED-TO-ZERO"/g)).toHaveLength(3);
  expect(html).not.toContain("saved row");
  expect(html).not.toContain(lotId);
  expect(html).not.toMatch(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i);
});

it("a saved count in the history is a row link to that count, not an Open count verb (#1026)", () => {
  const history = [{ ...weeklyCount.history[0]!, href: "/taproom/count/sep1" }];
  const html = renderToStaticMarkup(createElement(WeeklyCountView, { model: { ...weeklyCount, history }, draft: null }));
  expect(html).toMatch(/<a[^>]*href="\/taproom\/count\/sep1"[^>]*>(?:(?!<\/a>)[\s\S])*<div[^>]*data-slot="item-title"[^>]*>Sep 1, 2026</);
  expect(html).not.toContain("Weekly count · Sep 1, 2026");
  expect(html).not.toContain("Open count");
});

it("keeps the history free of notes a reader cannot act on", () => {
  const render = (roles: StaffRole[]) => renderToStaticMarkup(createElement(WeeklyCountView, { model: { ...weeklyCount, roles }, draft: null }));
  expect(render(["taproom"])).not.toContain("Admin only");
  expect(render(["admin"])).toContain("Admin only: correct the latest count once");
  expect(render(["admin"])).not.toContain("Newest 50");
});

it("the live draft, correction and print bindings delegate to shared controls", () => {
  const source = readFileSync("app/(app)/taproom/count-form.tsx", "utf8");
  expect(source).toContain("return <WeeklyCountDraftView");
  expect(source).toContain("return <WeeklyCountCorrectionView");
  expect(source).toContain("<WeeklyCountPrintAction");
  expect(source).not.toContain("<Input");
  expect(source).not.toContain("<form");
});

it("marks the count quantities invalid when the save was rejected", () => {
  // The error message alone is not announced as belonging to the inputs; a
  // screen reader needs the fields themselves flagged (this was lost when the
  // live form's per-input aria-invalid moved into the shared control).
  let state = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [{ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Actual keg", brand_id: "brand", brand_name: "Actual brand", bbl_per_unit: 0.5, lot_id: "lot", qty_before: 3 }] }, { prior_count: null, expected_bbl: null, reason: "no_pos_coverage", rows: [] });
  state = updateCountQuantity(state, state.draft.lines[0].key, "2");
  const ok = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state, roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  expect(ok).not.toContain('aria-invalid="true"');
  const rejected = failCountAttempt(beginCountAttempt(state, "request"), "error", "Bin no longer holds that lot");
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state: rejected, roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  expect(html).toContain('aria-invalid="true"');
});

it("#1117 draws routine guidance as neutral help, never the amber warning note", () => {
  const html = renderToStaticMarkup(createElement(WeeklyCountView, { model: weeklyCount, draft: null }));
  expect(html).toContain("Latest uncorrected count");
  expect(html).not.toContain("without the action");
  expect(html).not.toContain("bg-warning");
  const corrected = renderToStaticMarkup(createElement(WeeklyCountView, { model: { ...weeklyCount, receipt: { ...weeklyCount.receipt!, correction: "Corrected by Admin at Sep 9, 2026 · miscounted" } }, draft: null }));
  expect(corrected).toContain("Corrected by Admin");
  expect(corrected).not.toContain("bg-warning");
});

it("#1117 says in plain words why expected consumption is unavailable", () => {
  const empty = { location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [] };
  const render = (reason: string) => renderToStaticMarkup(createElement(WeeklyCountDraftView, { state: countDraftFromSnapshot(empty, { prior_count: null, expected_bbl: null, reason, rows: [] }), roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  const first = render("missing_baseline");
  expect(first).toContain("Expected consumption unavailable. First count, so there is nothing to compare against.");
  expect(first).not.toContain("missing baseline");
  expect(render("unmapped_pos_lines")).toContain("Some POS items still need mapping.");
  const unloaded = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state: countDraftFromSnapshot(empty, null), roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  expect(unloaded).toContain("Expected consumption unavailable.</p>");
  expect(unloaded).not.toContain("POS sales data");
});

it("#1516 puts an unavailable expectation below the count inputs and keeps a changed baseline on top", () => {
  const snapshot = { location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [{ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Actual keg", brand_id: "brand", brand_name: "Actual brand", bbl_per_unit: 0.5, lot_id: null, qty_before: 3 }] };
  const render = (projection: Parameters<typeof countDraftFromSnapshot>[1]) => renderToStaticMarkup(createElement(WeeklyCountDraftView, { state: countDraftFromSnapshot(snapshot, projection), roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  const unavailable = render({ prior_count: null, expected_bbl: null, reason: "missing_baseline", rows: [] });
  expect(unavailable.indexOf("Physical count")).toBeGreaterThan(-1);
  expect(unavailable.indexOf("Physical count")).toBeLessThan(unavailable.indexOf("Expected consumption unavailable."));
  expect(unavailable.indexOf("Physical count")).toBeLessThan(unavailable.indexOf("Refresh expected"));
  const known = render({ prior_count: null, expected_bbl: 1.5, rows: [] });
  expect(known.indexOf("Expected total")).toBeLessThan(known.indexOf("Physical count"));
  const moved = render({ prior_count: { id: "newer", counted_on: "2026-09-11" }, expected_bbl: null, rows: [] });
  expect(moved.indexOf("newer saved count changed its baseline")).toBeGreaterThan(-1);
  expect(moved.indexOf("newer saved count changed its baseline")).toBeLessThan(moved.indexOf("Physical count"));
});

it("#1117 draws Refresh expected and Print current stock labels as visible buttons", () => {
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state: countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [] }, null), roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  for (const label of ["Refresh expected", "Print current stock labels"]) expect(html).toMatch(new RegExp(`<button[^>]*data-variant="outline"[^>]*>${label}</button>`));
});

it.each([false, true])("#1117 associates the disabled empty print action with its inline reason (busy: %s)", (busy) => {
  const html = renderToStaticMarkup(createElement(WeeklyCountPrintAction, { empty: true, busy }));
  const button = html.match(/<button[^>]*>[^<]+<\/button>/)![0];
  expect(button).toContain('disabled=""');
  const reasonId = button.match(/aria-describedby="([^"]+)"/)![1];
  expect(html).toMatch(new RegExp(`<span id="${reasonId}"[^>]*>\\S[^<]*</span>`));
});

it("#1117 keeps printing available for positive stock and disables it while checking", () => {
  const available = renderToStaticMarkup(createElement(WeeklyCountPrintAction, { empty: false }));
  expect(available).not.toContain('disabled=""');
  expect(available).not.toContain("aria-describedby");
  expect(available).not.toMatch(/<span[^>]*id=/);
  const checking = renderToStaticMarkup(createElement(WeeklyCountPrintAction, { busy: true }));
  expect(checking).toContain('disabled=""');
  expect(checking).not.toContain("aria-describedby");
  expect(checking).not.toMatch(/<span[^>]*id=/);
});

it("#1117 derives the inventory print state from positive recorded stock, not entered quantities", () => {
  const render = (qtyBefore: number) => {
    const state = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [{ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Keg", brand_id: "brand", brand_name: "Brand", bbl_per_unit: .5, lot_id: null, qty_before: qtyBefore }] }, null);
    return renderToStaticMarkup(createElement(WeeklyCountDraftView, { state: updateCountQuantity(state, state.draft.lines[0].key, "0"), roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  };
  expect(render(0)).toMatch(/<button[^>]*disabled=""[^>]*>Print current stock labels<\/button>/);
  expect(render(3)).toMatch(/<button(?![^>]*disabled="")[^>]*>Print current stock labels<\/button>/);
});

it("#1117 allows recording an empty count while disabling empty-stock printing", () => {
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state: countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [] }, null), roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Print current stock labels<\/button>/);
  expect(html).toMatch(/<button(?![^>]*\sdisabled="")[^>]*type="submit"[^>]*>Record count<\/button>/);
});

it.each(["", "-1", "1.5", "1e1"])("#1117 disables invalid draft submission and associates field errors for %j", (quantity) => {
  const initial = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [{ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Keg", brand_id: "brand", brand_name: "Brand", bbl_per_unit: .5, lot_id: null, qty_before: 3 }] }, null);
  const state = updateCountQuantity(initial, initial.draft.lines[0].key, quantity);
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state, roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Record count<\/button>/);
  expect(html).toContain("Still needed:");
  expect(html).toContain("noValidate");
  if (quantity !== "") {
    expect(html).toContain('aria-invalid="true"');
    const input = html.match(/<input[^>]*aria-invalid="true"[^>]*>/)![0];
    const describedIds = input.match(/aria-describedby="([^"]+)"/)![1].split(" ");
    for (const id of describedIds) expect(html).toContain(`id="${id}"`);
  }
});

it("#1117 replaces the draft, including an adapter slot, with the authoritative saved receipt", () => {
  const model = { ...weeklyCount, draft: countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [] }, null) };
  const draftHtml = renderToStaticMarkup(createElement(WeeklyCountView, { model: { ...model, receipt: undefined } }));
  expect(draftHtml).toContain('aria-label="Count every stock bucket"');
  for (const draft of [undefined, createElement(WeeklyCountDraftView, { state: model.draft, roles: model.roles, lotLabels: model.lotLabels, timeZone: model.timeZone })]) {
    const saved = renderToStaticMarkup(createElement(WeeklyCountView, { model, draft }));
    expect(saved).toContain('aria-label="Saved count"');
    expect(saved).not.toContain('aria-label="Count every stock bucket"');
    expect(saved).not.toContain("Enter all buckets");
    expect(saved).not.toContain("draft actual");
  }
});

it("#814 shows the shared shortage disposition picker and freezes it on uncertain retry", () => {
  let state = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [{ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Keg", brand_id: "brand", brand_name: "Brand", bbl_per_unit: .5, lot_id: null, qty_before: 3 }] }, null);
  state = updateCountQuantity(state, state.draft.lines[0].key, "2");
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state, roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }));
  expect(html).toContain("Missing 1 · Keg");
  expect(html).not.toContain("Shortage disposition");
  expect(html).toContain("Sold");
  const frozen = failCountAttempt(beginCountAttempt(state, "request"), "unknown", "No response");
  expect(renderToStaticMarkup(createElement(WeeklyCountDraftView, { state: frozen, roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York" }))).toContain('data-disabled');
});

it("#1516 lists buckets alphabetically without repeating untracked worksheet rows, offers Same as recorded, and drops unavailable expectations", () => {
  const line = (sku: string, name: string, lot: string | null) => ({ bin_id: "cold", bin_name: "Cold", sku_id: sku, sku_name: name, brand_id: sku, brand_name: name, bbl_per_unit: 0.5, lot_id: lot, qty_before: 4 });
  const state = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured",
    lines: [line("pils", "Pils · ½ bbl keg", null), line("hazy", "Hazy · ½ bbl keg", "lot-1")] },
  { prior_count: null, expected_bbl: null, reason: "no_pos_coverage", rows: [] });
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state, roles: ["admin"], lotLabels: { [state.draft.lines[1].key]: "L-7" }, timeZone: "America/New_York" }));
  expect(html.indexOf("Hazy · ½ bbl keg")).toBeLessThan(html.indexOf("Pils · ½ bbl keg"));
  // Both buckets share the one bin, so it is named once above the rows, not on each.
  // The lot code names a tracked bucket; its worksheet row shows only where the code may not.
  expect(html).toContain("Lot L-7 · recorded 4");
  expect(html).not.toContain("worksheet row 2 · recorded");
  expect(html).toContain("Every bucket is in Cold.");
  expect(html).not.toContain("Cold · ");
  expect(html).not.toContain("Untracked stock");
  // The fill button shows the number it fills.
  expect(html.match(/>Same as recorded: 4<\/button>/g)).toHaveLength(2);
  // Each control is named by what its row shows: the package, then its lot code when it has one.
  expect(html).toContain('aria-label="Same as recorded: 4 · Pils · ½ bbl keg"');
  expect(html).toContain('aria-label="Same as recorded: 4 · Hazy · ½ bbl keg · Lot L-7"');
  expect(html).not.toContain("worksheet row");
  // Quantities still start empty: a count is entered on purpose.
  expect(html).not.toMatch(/value="4"/);
  expect(html).toContain("Expected consumption unavailable.");
  expect(html).not.toContain("expected unavailable");
  expect(html).not.toContain("Draft actual is an estimate");
});

it("#1481 names the link to the count before this one in plain words", () => {
  const html = renderToStaticMarkup(createElement(WeeklyCountView, { model: { ...weeklyCount, receipt: { ...weeklyCount.receipt!, recorded: "Recorded by you at Sep 8, 2026, 4:00 PM", priorHref: "/taproom?count=sep1" } }, draft: null }));
  expect(html).toMatch(/Recorded by you at Sep 8, 2026, 4:00 PM\. <a[^>]*href="\/taproom\?count=sep1"[^>]*>Open the previous count<\/a>/);
  expect(html).not.toContain("prior count");
});

it("groups buckets by brand, names a differing bin on its row, and shows progress and each shortage", () => {
  const line = (sku: string, bin: string, qty: number) => ({ bin_id: bin, bin_name: bin, sku_id: sku, sku_name: `Hazy IPA · ${sku}`, brand_id: "hazy", brand_name: "Hazy IPA", bbl_per_unit: 0.5, lot_id: null, qty_before: qty });
  const initial = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [line("Sixtel", "Cold", 3), line("Case", "Dry", 6)] }, null);
  const state = updateCountQuantity(initial, initial.draft.lines[1].key, "4");
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state, roles: ["admin"], lotLabels: {}, timeZone: "America/New_York" }));
  expect(html.match(/<h2[^>]*>Hazy IPA<\/h2>/g)).toHaveLength(1);
  expect(html).not.toContain(">Hazy IPA · Case<");
  expect(html).toContain("Dry · recorded 6");
  expect(html).not.toContain("Every bucket is in");
  // The reason names what is left, and is the control that goes to the next uncounted bucket.
  expect(html).toMatch(/<button type="button"[^>]*>Still needed: a count for 1 of 2 buckets\.<\/button>/);
  expect(html).toContain("1 of 2 counted");
  expect(html).toContain("Hide counted");
  expect(html).toContain('aria-label="2 short of recorded"');
});

it("draws saved lines in recorded and counted columns", () => {
  const html = renderToStaticMarkup(createElement(WeeklyCountView, { model: weeklyCount, draft: null }));
  for (const header of ["Stock", "Recorded", "Counted", "Result"]) expect(html).toMatch(new RegExp(`<th[^>]*>(<[^>]*>)*${header}`));
  expect(html).toMatch(/<td[^>]*>7<\/td><td[^>]*>2<\/td>/);
});

it("explains a count put back after a reload without waiting for a touch, and leaves blanks quiet", () => {
  let state = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: ["a", "b"].map(lot_id => ({ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Keg", brand_id: "amber", brand_name: "Amber", bbl_per_unit: 0.5, lot_id, qty_before: 4 })) }, { prior_count: null, expected_bbl: null, reason: "no_pos_coverage", rows: [] });
  state = updateCountQuantity(state, state.draft.lines[0].key, "5");
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state, roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York", onQuantity: () => {} }));
  expect(html).toContain("1 more than recorded. Warehouse will check.");
  expect(html).not.toContain("Count every displayed bucket explicitly");
});

it("says that counts were cleared without marking the kept ones invalid", () => {
  const state = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [{ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Keg", brand_id: "amber", brand_name: "Amber", bbl_per_unit: 0.5, lot_id: null, qty_before: 4 }] }, { prior_count: null, expected_bbl: null, reason: "no_pos_coverage", rows: [] });
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state: { ...state, cleared: true }, roles: ["taproom"], lotLabels: {}, timeZone: "America/New_York", onQuantity: () => {} }));
  expect(html).toContain("some counts were cleared");
  expect(html).not.toContain('aria-invalid="true"');
});

it("tells Taproom exactly which stock is over, by the lot code Warehouse looks up", () => {
  let state = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: ["private-lot-id", null].map(lot_id => ({ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Amber · Sixtel", brand_id: "amber", brand_name: "Amber", bbl_per_unit: 0.5, lot_id, qty_before: 4 })) }, { prior_count: null, expected_bbl: null, reason: "no_pos_coverage", rows: [] });
  for (const line of state.draft.lines) state = updateCountQuantity(state, line.key, "5");
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state, roles: ["taproom"], lotLabels: { [state.draft.lines[0].key]: "A12" }, timeZone: "America/New_York" }));
  expect(html).toContain("Lot A12");
  expect(html).toContain("Untracked");
  expect(html).not.toContain('aria-invalid="true"');
  expect(html).toContain("2 of 2 counted");
});

it("gives the saved count an anchor, so a history link lands on it and not on the list just clicked", () => {
  const html = renderToStaticMarkup(createElement(WeeklyCountView, { model: weeklyCount, draft: null }));
  expect(html).toMatch(/<section[^>]*id="saved-count"/);
});

it.each([
  ["stale", "This count is out of date. Start a fresh recount. A bucket keeps your count unless its recorded stock changed; a newer saved count or a new day clears them all."],
  ["unknown", "No trustworthy response arrived."],
  ["error", "Counted quantity is not allowed"],
] as const)("shows a %s refusal inside the pinned Record count bar, where the tap happened", (kind, text) => {
  let state = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [{ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Actual keg", brand_id: "brand", brand_name: "Actual brand", bbl_per_unit: 0.5, lot_id: null, qty_before: 3 }] }, { prior_count: null, expected_bbl: null, reason: "no_pos_coverage", rows: [] });
  state = updateCountQuantity(state, state.draft.lines[0].key, "2");
  state = failCountAttempt(beginCountAttempt(state, "request"), kind, "Counted quantity is not allowed");
  const html = renderToStaticMarkup(createElement(WeeklyCountDraftView, { state, roles: ["admin"], lotLabels: {}, timeZone: "America/New_York" }));
  const bar = html.indexOf("sticky bottom-0");
  expect(bar).toBeGreaterThan(-1);
  expect(html.indexOf(text)).toBeGreaterThan(bar);
});

it("shows the server error's reference while an uncertain count or correction waits for its unchanged retry", () => {
  const message = "database error. Reference: ref-1";
  let count = countDraftFromSnapshot({ location_id: "taproom", counted_on: "2026-09-12", prior_count: null, revision: "captured", lines: [{ bin_id: "cold", bin_name: "Cold", sku_id: "keg", sku_name: "Actual keg", brand_id: "brand", brand_name: "Actual brand", bbl_per_unit: 0.5, lot_id: null, qty_before: 3 }] }, { prior_count: null, expected_bbl: null, reason: "no_pos_coverage", rows: [] });
  count = updateCountQuantity(count, count.draft.lines[0].key, "2");
  count = failCountAttempt(beginCountAttempt(count, "request"), "unknown", message);
  let correction = correctionStateFromReceipt("saved-count", [{ id: "saved-line", sku_name: "Keg", bin_name: "Cold", lot_id: null, lot_code: null, qty_before: 7, qty_counted: 3 }]);
  correction = updateCorrectionReason({ ...correction, lines: correction.lines.map(line => ({ ...line, quantity: "2" })) }, "Miscounted");
  correction = failCorrectionAttempt(beginCorrectionAttempt(correction, "request"), "unknown", message);
  for (const [html, retry] of [
    [renderToStaticMarkup(createElement(WeeklyCountDraftView, { state: count, roles: ["admin"], lotLabels: {}, timeZone: "America/New_York" })), "Retry unchanged count"],
    [renderToStaticMarkup(createElement(WeeklyCountCorrectionView, { state: correction, open: true })), "No trustworthy response arrived."],
  ]) {
    expect(html).toContain(retry);
    expect(html).toMatch(/<p role="alert"[^>]*>database error\. Reference: ref-1<\/p>/);
  }
});
