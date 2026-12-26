// tests/delivery-refusal-note.test.ts — what Confirm delivery says once beer is refused, and that a refused
// transfer, whose stock stays in transit, does not say it.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

// Received by, refused quantities, reason, note, transfer refused: the form's own state, in order.
const typed = vi.hoisted(() => ({ states: [] as unknown[] }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useState: (initial: unknown) => [typed.states.length ? typed.states.shift() : initial, () => {}] }));
import { DeliveryOutcomeForm } from "@/components/mgr/views/confirm-delivery";

const NOTE = "Refused beer closes on this order. Stock returns only after it is checked in; redelivery needs a new order.";
const form = (transfer: boolean, refused: Record<string, string>, transferRefused: boolean) => {
  typed.states = ["", refused, "", "", transferRefused];
  return renderToStaticMarkup(createElement(DeliveryOutcomeForm, { transfer, lines: [{ key: "line", title: "Pils case", qty: "4" }] }));
};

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
