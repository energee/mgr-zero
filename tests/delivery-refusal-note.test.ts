// tests/delivery-refusal-note.test.ts — what Confirm delivery says once beer is refused, and that a refused
// transfer, whose stock stays in transit, does not say it.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { initialDeliveryDraft } from "@/lib/mgr/confirm-delivery-view";
import { DeliveryOutcomeForm } from "@/components/mgr/views/confirm-delivery";

const NOTE = "Refused beer closes on this order. Stock returns only after it is checked in; redelivery needs a new order.";
const form = (transfer: boolean, refused: Record<string, string>, transferRefused: boolean, invoicedAtShip = false) =>
  renderToStaticMarkup(createElement(DeliveryOutcomeForm, {
    transfer, invoicedAtShip, heading: "Jetty", initial: { ...initialDeliveryDraft(), refused, transferRefused },
    lines: [{ key: "line", title: "Pils case", qty: "4" }],
  }));

it("names who records the return on a billed stop and pairs the counts with the beer", () => {
  const html = form(false, { line: "1" }, false, true);
  expect(html).toContain("Accepted 3 of 4");
  expect(html).toContain("Admin or Sales records the return and credit");
  expect(html).not.toContain("checked in");
});

it("says what a refusal does to stock and to the order, only once beer is refused", () => {
  expect(form(false, { line: "1" }, false)).toContain(NOTE);
  expect(form(false, {}, false)).not.toContain(NOTE);
});

it("leaves it out of a refused transfer, which still asks why", () => {
  const html = form(true, {}, true);
  expect(html).toContain("Refusal reason");
  expect(html).toContain("Stock stays in transit");
  expect(html).not.toContain(NOTE);
});
