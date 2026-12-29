// Work uses a labelled pick for queue filters, separate from destination tabs.
// Results and empty states describe the selected kind. TabBar's generic
// tab/panel accessibility remains covered separately below.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WorkList } from "../app/(app)/work/work-list";
import { TabBar } from "../components/mgr/qty";
import { WorkView } from "../components/mgr/views/work";
import { workWarehouse } from "./fixtures/work";
import { toWorkViewProps, WORK_FILTER_CHIPS } from "../lib/mgr/work-view";
import type { WorkRow } from "../lib/commands/landings";

const render = (node: ReactNode) => renderToStaticMarkup(createElement("div", null, node));
const attr = (tag: string | undefined, name: string) => tag?.match(new RegExp(`\\b${name}="([^"]+)"`))?.[1];
const isHidden = (tag: string) => /\shidden(?:=|\s|>)/.test(tag);

/** The tabs (open tag plus text), the panels (open tag plus body up to the next
 *  panel), and the one shown panel, after checking every tab controls a panel. */
function expectTabsToControlPanels(html: string) {
  const tabs = [...html.matchAll(/(<button\b[^>]*role="tab"[^>]*>)(.*?)<\/button>/g)].map(([, tag, text]) => ({ tag, text }));
  const panels = [...html.matchAll(/(<div\b[^>]*role="tabpanel"[^>]*>)(.*?)(?=<div\b[^>]*role="tabpanel"|$)/g)].map(([, tag, body]) => ({ tag, body }));
  expect(tabs.length).toBeGreaterThan(0);
  expect(panels).toHaveLength(tabs.length);
  expect(html).toMatch(/role="tablist"[^>]*aria-label="Filter work"|aria-label="Filter work"[^>]*role="tablist"/);
  for (const tab of tabs) {
    const panel = panels.find((p) => attr(p.tag, "id") === attr(tab.tag, "aria-controls"));
    expect(panel, `panel for ${tab.text}`).toBeTruthy();
    expect(attr(panel?.tag, "aria-labelledby")).toBe(attr(tab.tag, "id"));
    // The rows hold focusable actions, so the panel itself is not a Tab stop.
    expect(attr(panel?.tag, "tabindex")).toBe("-1");
  }
  const selected = tabs.find((tab) => tab.tag.includes('aria-selected="true"'));
  const shown = panels.filter((p) => !isHidden(p.tag));
  expect(shown).toHaveLength(1);
  expect(attr(shown[0].tag, "id")).toBe(attr(selected?.tag, "aria-controls"));
  return { selected: selected?.text, shown: shown[0].body };
}

function expectPickResults(html: string) {
  expect(html).toMatch(/<button[^>]*role="combobox"[^>]*aria-label="Show"/);
  expect(html).not.toMatch(/<button\b[^>]*role="tab"/);
  const results = html.match(/<section aria-label="([^"]+)">([\s\S]*?)<\/section>/);
  expect(results).toBeTruthy();
  return { selected: results![1], shown: results![2] };
}

describe("Work filter accessibility", () => {
  it("names the queue filter separately from the navigation links and results", () => {
    const html = render(createElement(WorkView, { model: toWorkViewProps(workWarehouse) }));
    const { selected, shown } = expectPickResults(html);
    expect(selected).toBe("All tasks");
    expect(shown).toContain("ORD-0231 · Ridgeline");
  });

  it("uses the sidebar's names for filter choices and destination tabs (#1104)", () => {
    const html = render(createElement(WorkView, { model: toWorkViewProps(workWarehouse) }));
    expect(html).not.toMatch(/<button\b[^>]*role="tab"/);
    for (const [chip, label] of Object.entries({ all: "All tasks", orders: "Orders", batches: "Batches", runs: "Packaging", POs: "Purchase orders", routes: "Deliveries" })) {
      const filtered = render(createElement(WorkView, { model: toWorkViewProps(workWarehouse), chip }));
      expect(expectPickResults(filtered).selected).toBe(label);
    }
    const links = [...html.matchAll(/<a\b[^>]*role="tab"[^>]*>(.*?)<\/a>/g)].map(([, text]) => text);
    expect(links).toEqual(["Queue", "Orders", "Transfers", "Batches", "Packaging", "Purchase orders", "Deliveries", "Pick", "Replenishment"]);
  });

  it("keeps live WorkList filtering separate from destination navigation", () => {
    const rows: WorkRow[] = [
      { id: "order-1", kind: "orders", label: "ORD-LIVE-1", detail: "submitted", href: "/orders/1", verb: "Confirm", tone: "success", dueAt: null },
      { id: "route-1", kind: "routes", label: "Route-LIVE-1", detail: "3 stops", href: "/routes/1", verb: "Resume", tone: "info", dueAt: null },
    ];
    const html = render(createElement(WorkList, { rows, defaults: ["orders", "routes"], clock: { timeZone: "UTC", now: new Date("2026-12-10T12:00:00Z") }, createAction: null, chips: [...WORK_FILTER_CHIPS, "pick", "replenishment"] }));
    const { shown } = expectPickResults(html);
    expect(shown).toContain("ORD-LIVE-1");
    expect(shown).toContain("Route-LIVE-1");
    expect(html).toContain('href="/pick"');
    expect(html).toContain('href="/replenishment"');
  });

  it("shows the chosen kind's results without other kinds", () => {
    const html = render(createElement(WorkView, { model: toWorkViewProps(workWarehouse), chip: "routes" }));
    const { selected, shown } = expectPickResults(html);
    expect(selected).toBe("Deliveries");
    expect(shown).toContain("Route A");
    expect(shown).not.toContain("ORD-0231");
  });

  it("puts the empty state, with its next-step line, inside the shown panel (#1129)", () => {
    const html = render(createElement(WorkView, { model: toWorkViewProps({ rows: [] }) }));
    const { shown } = expectPickResults(html);
    expect(shown).toContain("No tasks in your queue");
  });

  it("offers the same authorized New order action in a truly empty queue or Orders panel (#1129)", () => {
    const createAction = createElement("a", { href: "/orders/new" }, "New order");
    for (const chip of ["all", "orders"]) {
      const { shown } = expectPickResults(render(createElement(WorkView, { model: toWorkViewProps({ rows: [] }), chip, createAction })));
      expect(shown).toContain('href="/orders/new"');
    }
    const { shown } = expectPickResults(render(createElement(WorkView, { model: toWorkViewProps({ rows: [] }), createAction: null })));
    expect(shown).not.toContain("New order");
  });

  it("does not suggest a new order for another kind or an empty filter over existing work (#1129)", () => {
    const empty = render(createElement(WorkView, { model: toWorkViewProps({ rows: [] }), chip: "batches", createAction: null }));
    expect(expectPickResults(empty).shown).toContain("No tasks for batches in your queue");
    const createAction = createElement("a", { href: "/orders/new" }, "New order");
    for (const chip of ["batches", "POs", "routes"]) {
      const { shown } = expectPickResults(render(createElement(WorkView, { model: toWorkViewProps({ rows: [] }), chip, createAction })));
      expect(shown).not.toContain("New order");
    }
    const model = toWorkViewProps({ rows: [workWarehouse.rows[0]] });
    const { shown } = expectPickResults(render(createElement(WorkView, { model, chip: "batches", createAction })));
    expect(shown).not.toContain("New order");
  });

  it("falls back to the first chip when the chosen one is not offered", () => {
    const html = render(createElement(WorkView, { model: toWorkViewProps(workWarehouse), chip: "bogus" }));
    const { selected, shown } = expectPickResults(html);
    expect(selected).toBe("All tasks");
    expect(shown).toContain("ORD-0231 · Ridgeline");
  });

  it.each(["pick", "replenishment", "transfers"])("does not select %s as a result filter", chip => {
    const html = render(createElement(WorkView, { model: toWorkViewProps(workWarehouse), chip }));
    const { selected, shown } = expectPickResults(html);
    expect(selected).toBe("All tasks");
    expect(shown).toContain("ORD-0231 · Ridgeline");
  });

  it("mounts panels only for non-link names, retaining their original tab indices", () => {
    const html = render(createElement(TabBar, {
      names: ["all", "pick", "orders", "replenishment"], on: 2, cls: "w-full",
      hrefs: { pick: "/pick", replenishment: "/replenishment" },
      onChange: () => {}, label: "Filter work", panel: "order rows",
    }));
    expect(expectTabsToControlPanels(html).selected).toBe("orders");
    const links = [...html.matchAll(/<a\b[^>]*role="tab"[^>]*>/g)].map(([tag]) => tag);
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(html).not.toContain(`id="${attr(link, "aria-controls")}"`);
      expect(link).toContain('aria-selected="false"');
    }
  });

  it("builds tab ids without whitespace, so a multi-word name still resolves", () => {
    const html = render(createElement(TabBar, { names: ["all", "Packaging runs"], on: 1, cls: "w-full", onChange: () => {}, label: "Filter work", panel: "rows" }));
    const tabs = [...html.matchAll(/<button\b[^>]*role="tab"[^>]*>/g)].map(([tag]) => tag);
    for (const tab of tabs) expect(attr(tab, "aria-controls")).not.toMatch(/\s/);
    expect(expectTabsToControlPanels(html).selected).toBe("Packaging runs");
  });
});
