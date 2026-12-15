// tests/location-scope.test.ts — #973: Weekly count, Tap board and Variance
// scope by one labeled Location select (ScopePick) that shows the selected
// taproom by name.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { TapBoardView } from "../components/mgr/views/tap-board";
import { TaproomVarianceView } from "../components/mgr/views/taproom-variance";
import { WeeklyCountView } from "../components/mgr/views/weekly-count";
import { tapBoard, tapBoardSkus, taproomVariance, weeklyCount } from "./fixtures/taproom";

/** The text of the control the visible `label` is for, or undefined when no label names one. */
function control(node: ReactNode, label: string) {
  const html = renderToStaticMarkup(createElement("div", null, node));
  const id = new RegExp(`<label[^>]*for="([^"]+)"[^>]*>${label}</label>`).exec(html)?.[1];
  const at = id === undefined ? -1 : html.indexOf(`id="${id}"`);
  return at < 0 ? undefined : html.slice(at, html.indexOf("</button>", at)).replace(/<[^>]+>/g, "");
}

const tapBoardView = createElement(TapBoardView, {
  state: tapBoard, skus: tapBoardSkus, timeZone: "America/New_York",
  navigation: { locations: [{ value: "taproom", label: "Taproom" }, { value: "downtown", label: "Downtown" }], location: "taproom" },
});

it("Weekly count labels its Location select with the selected taproom", () => {
  expect(control(createElement(WeeklyCountView, { model: weeklyCount }), "Location")).toContain("Ridgeline Tap Room");
});

it("Variance labels its Location select with the selected taproom", () => {
  expect(control(createElement(TaproomVarianceView, { model: taproomVariance }), "Location")).toContain("Ridgeline Tap Room");
});

it("Tap board labels its Location select with the selected taproom", () => {
  expect(control(tapBoardView, "Location")).toContain("Taproom");
});


/** True when the Location label comes before `heading` in the markup: the scope control sits above the list's heading, not between it and the list. */
function selectBeforeHeading(node: ReactNode, heading: string) {
  const html = renderToStaticMarkup(createElement("div", null, node));
  const select = html.search(/<label[^>]*>Location<\/label>/), title = html.indexOf(`>${heading}<`);
  expect(select, "Location label").toBeGreaterThan(-1);
  expect(title, heading).toBeGreaterThan(-1);
  return select < title;
}

it("Tap board draws the Location select above the On tap heading", () => {
  expect(selectBeforeHeading(tapBoardView, "On tap")).toBe(true);
});

it("Variance draws the Location select under its page title, with no heading between it and the brand table (#1118)", () => {
  const html = renderToStaticMarkup(createElement(TaproomVarianceView, { model: taproomVariance }));
  const title = html.indexOf(">Variance by brand</h1>"), select = html.search(/<label[^>]*>Location<\/label>/), table = html.indexOf("<table");
  expect(title).toBeGreaterThan(-1);
  expect(select).toBeGreaterThan(title);
  expect(table).toBeGreaterThan(select);
  expect(html.slice(select, table)).not.toMatch(/<h[1-6]/);
});
