// tests/first-run.test.ts — when Today shows the First-run checklist (#1511)
// and how a finished step reads.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { FirstRunChecklist, type FirstRun } from "../app/(app)/first-run";
import { firstRunNeedsSetup } from "@/lib/mgr/administration-workflow";

const none: FirstRun = { hasLocation: false, hasBrand: false, hasMovement: false, hasStaff: false };

it("keeps setup open until a location and a brand both exist, not waiting on staff or opening stock", () => {
  expect(firstRunNeedsSetup(none)).toBe(true);
  expect(firstRunNeedsSetup({ ...none, hasLocation: true })).toBe(true);
  expect(firstRunNeedsSetup({ ...none, hasBrand: true })).toBe(true);
  expect(firstRunNeedsSetup({ ...none, hasLocation: true, hasBrand: true })).toBe(false);
});

it("opens the named setup forms directly for unfinished brand and opening stock", () => {
  const html = renderToStaticMarkup(createElement(FirstRunChecklist, { brewery: "Demo", state: { hasLocation: true, hasBrand: false, hasMovement: false, hasStaff: true } }));
  expect(html).toMatch(/href="\/catalog\/brands\/new"[^>]*>Add<\/a>/);
  expect(html).toMatch(/href="\/inventory\?recordMovement=1&amp;type=opening_balance&amp;from=\/"[^>]*>Record opening balance<\/a>/);
});

it("labels a finished step Done", () => {
  const html = renderToStaticMarkup(createElement(FirstRunChecklist, { brewery: "Demo", state: { hasLocation: true, hasBrand: true, hasMovement: true, hasStaff: true } }));
  expect(html).toContain("Done");
  expect(html).not.toMatch(/>done</);
});
