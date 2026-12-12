import { readFileSync } from "node:fs";
import { cloneElement, createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { OrdersView } from "@/components/mgr/views/orders-list";
import { OrderView } from "@/components/mgr/views/order";
import { ConfirmOrderView } from "@/components/mgr/views/confirm-order";
import { CompleteTransferView } from "@/components/mgr/views/complete-transfer";
import { PutBackView } from "@/components/mgr/views/put-back";
import { PortalOrderView } from "@/components/mgr/views/portal-order";
import { ReplenishmentView } from "@/components/mgr/views/replenishment";
import { InvoiceView } from "@/components/mgr/views/invoice";
import { toOrdersListViewProps } from "@/lib/mgr/orders-list-view";
import { toOrderViewProps } from "@/lib/mgr/order-view";
import { toConfirmOrderViewProps } from "@/lib/mgr/confirm-order-view";
import { toCompleteTransferViewProps } from "@/lib/mgr/complete-transfer-view";
import { toPutBackViewProps } from "@/lib/mgr/put-back-view";
import { toPortalOrderViewProps } from "@/lib/mgr/portal-order-view";
import { toInvoiceViewProps } from "@/lib/mgr/invoice-view";
import { ordersWorkList, orderPickedRestock, orderSubmittedRidgeline, orderTransferComplete, orderPickedRestockPutBack } from "./fixtures/orders";
import { portalOrderChangedAfterConfirm } from "./fixtures/portal-orders";
import { replenishmentDemo } from "./fixtures/replenishment";
import { invoiceFailedAls } from "./fixtures/invoice";
import { FermentationScheduleView } from "@/components/mgr/views/fermentation-schedule";
import { MashScheduleView } from "@/components/mgr/views/mash-schedule";
import { WaterView } from "@/components/mgr/views/water";

it.each([
  ["Order", createElement(OrderView, { model: toOrderViewProps(orderPickedRestock) })],
  ["Confirm order", createElement(ConfirmOrderView, { model: toConfirmOrderViewProps(orderSubmittedRidgeline) })],
] as const)("%s does not offer cancellation without an authorized action", (_, element) => {
  expect(renderToStaticMarkup(element)).not.toContain("Cancel order");
});

it.each([
  ["Orders", createElement(OrdersView, { model: toOrdersListViewProps(ordersWorkList) }), "createAction", "New order"],
  ["Complete transfer", createElement(CompleteTransferView, { model: toCompleteTransferViewProps(orderTransferComplete) }), "footer", "Complete transfer"],
  ["Put back", createElement(PutBackView, { model: toPutBackViewProps(orderPickedRestockPutBack) }), "footer", "Put back 3"],
  ["Order detail", createElement(PortalOrderView, { model: toPortalOrderViewProps(portalOrderChangedAfterConfirm) }), "footer", "Reorder"],
] satisfies [string, ReactElement, string, string][])("%s retains omitted controls but suppresses an explicit null %s", (_name, element, slot, label) => {
  const body = element as ReactElement<Record<string, unknown>>;
  const omitted = renderToStaticMarkup(cloneElement(body, { [slot]: undefined }));
  const suppressed = renderToStaticMarkup(cloneElement(body, { [slot]: null }));
  const button = new RegExp(`<button[^>]*>${label}</button>`);
  expect(omitted).toMatch(button);
  expect(suppressed).not.toMatch(button);
});

it.each([
  ["quantityActions", "Set taproom par"],
  ["submitAction", "Create replenishment order"],
])("Replenishment retains omitted fixture actions and suppresses null %s", (slot, label) => {
  const view = createElement(ReplenishmentView, { model: replenishmentDemo, fromLocationId: "", qtys: {} }) as ReactElement<Record<string, unknown>>;
  const omitted = renderToStaticMarkup(cloneElement(view, { [slot]: undefined }));
  const suppressed = renderToStaticMarkup(cloneElement(view, { [slot]: null }));
  expect(omitted).toContain(label);
  expect(suppressed).not.toContain(label);
});

it("explicit null invoice question and QBO slots suppress their fixture actions", () => {
  const body = createElement(InvoiceView, { model: toInvoiceViewProps(invoiceFailedAls) }) as ReactElement<Record<string, unknown>>;
  const html = renderToStaticMarkup(cloneElement(body, { questionAction: null, qbo: null, qboGate: "not connected" }));
  expect(html).not.toContain("Mark answered");
  expect(html).not.toContain("not connected");
  expect(html).not.toMatch(/>Fix</);
});

// Task 11 (QW18-21): the schedule views take a whole-header `header` slot and draw tappable rows.
const STEPS = [
  { name: "Mash-in", kind: "infusion", tempF: 104, minutes: 15 },
  { name: "Saccharification", kind: "infusion", tempF: 152, minutes: 60 },
  { name: "Mash-out", kind: "mash-out", tempF: 168, minutes: 10 },
];
const STAGES = [{ name: "Primary", kind: "primary", tempF: 68, days: 4 }, { name: "Cold crash", kind: "cold crash", tempF: 34, days: 2 }];
const WATER = { targetProfileId: "", sourceProfileId: "", mashGal: "", spargeGal: "", targetMashPh: "", additions: [] };
const verbs = { onEdit: () => {}, onMove: () => {} };
const headerOf = {
  "Mash schedule": (header?: ReactNode) => createElement(MashScheduleView, { steps: STEPS, header }),
  "Fermentation schedule": (header?: ReactNode) => createElement(FermentationScheduleView, { stages: STAGES, header }),
  Water: (header?: ReactNode) => createElement(WaterView, { water: WATER, profiles: [], materials: [], header }),
};

it.each(Object.entries(headerOf))("%s draws its own header, none for header={null}, and a passed node in its place", (title, view) => {
  expect(renderToStaticMarkup(view())).toContain(`<h1 class="text-lg font-semibold">${title}</h1>`);
  const suppressed = renderToStaticMarkup(view(null));
  expect(suppressed).not.toContain("<h1");
  expect(suppressed).not.toContain(">Recipe<");
  const replaced = renderToStaticMarkup(view(createElement("b", null, "ADD")));
  expect(replaced).toContain("<b>ADD</b>");
  expect(replaced).not.toContain("<h1");
});

it("a live schedule row names its arrows and its Edit after the row, and mash rows drop a kind that repeats the name", () => {
  const html = renderToStaticMarkup(createElement(MashScheduleView, { steps: STEPS, ...verbs }));
  expect(html).toContain('aria-label="Move Saccharification up"');
  expect(html).toContain('aria-label="Move Saccharification down"');
  expect(html).toMatch(/data-row-index="1"/);
  expect(html).toContain('Edit<span class="sr-only"> Saccharification</span>');
  expect(html).not.toContain('aria-label="Move Mash-in up"');
  expect(html).not.toContain('aria-label="Move Mash-out down"');
  expect(html).toContain("Infusion · 152 °F · 60 min");
  expect(html).not.toContain("mash-out · 168");
});

// Task 12 (QW21): after a move, focus stays on the moved row; the ingredient Edit carries its row name.
it("ListSheet puts focus back on the moved row through data-row-index, and the ingredient Edit names its row", () => {
  const html = renderToStaticMarkup(createElement(MashScheduleView, { steps: STEPS, ...verbs }));
  expect(html).toMatch(/<div data-row-index="1">/);
  expect(html).toContain('data-move="-1"');
  const sheet = readFileSync("app/(app)/recipes/[id]/schedule-sheets.tsx", "utf8");
  expect(sheet).toMatch(/requestAnimationFrame\(/);
  expect(sheet).toContain("[data-row-index=");
  expect(sheet).toMatch(/\[data-move=.*\[data-row-action\]|\[data-row-action\][\s\S]*\[data-move=/);
  // A line's name is its Edit: the view draws it as the sheet's trigger and names the verb for a screen reader.
  const view = readFileSync("components/mgr/views/recipe.tsx", "utf8");
  expect(view).toContain('<span className="sr-only">Edit </span>{row.title}');
  const form = readFileSync("app/(app)/recipes/[id]/recipe-version-form.tsx", "utf8");
  expect(form).toMatch(/edit: \(trigger\) => <IngredientSheet line=\{l\}/);
});
