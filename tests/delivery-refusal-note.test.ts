// tests/delivery-refusal-note.test.ts — what Confirm delivery says once beer is refused, that a refused
// transfer, whose stock stays in transit, does not say it, and what a finished stop says about a mistake.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { initialDeliveryDraft } from "@/lib/mgr/confirm-delivery-view";
import { DeliveryOutcomeForm, DeliveryReadoutView } from "@/components/mgr/views/confirm-delivery";
import { helpTexts } from "./help-texts";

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

it("warns that the outcome is final before a refusal is recorded, and only then (#2516)", () => {
  const FINAL = "This cannot be changed after you record it.";
  expect(form(false, { line: "1" }, false)).toContain(FINAL);
  expect(form(true, {}, true)).toContain(FINAL);
  expect(form(false, {}, false)).not.toContain(FINAL);
  expect(form(true, {}, false)).not.toContain(FINAL);
});

it("explains behind an ⓘ on a finished customer stop how a mistake is corrected (#2516)", () => {
  const help = (transfer: boolean, billedAtShip: boolean) => helpTexts(createElement(DeliveryReadoutView, {
    state: { kind: "delivered", receivedBy: "Sam", outcome: "Delivered", transfer, billedAtShip, invoice: "INV-0007" },
  }))["Correct a mistake"];
  expect(help(false, false)).toContain("Admin or Sales opens the order, selects Reorder refused beer and removes anything the customer really refused.");
  // The invoice raised at ship already bills the refused beer: a new order would charge for it twice.
  expect(help(false, true)).toContain("the invoice already charges for it");
  expect(help(false, true)).not.toContain("Reorder refused beer");
  // A transfer stop links to its transfer, where the stock is received or cancelled.
  expect(help(true, false)).toBeUndefined();
});
