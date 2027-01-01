import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RefusedReturnFormView, RefusedReturnStatusView, refusedReturnOverage, type RefusedReturnModel } from "@/components/mgr/views/refused-return";
import { TransferActionsView } from "@/components/mgr/views/transfer-actions";

const model: RefusedReturnModel = {
  title: "Check in", locationId: "warehouse",
  locations: [{ value: "warehouse", label: "Warehouse" }, { value: "taproom", label: "Taproom" }],
  bins: [{ value: "cold", label: "Cold", locationId: "warehouse" }, { value: "tap", label: "Tap", locationId: "taproom" }],
  lines: [{ id: "line", name: "Pils", outstanding: 3, sources: [
    { id: "first", label: "First lot", returnable: 2 }, { id: "second", label: "Second lot", returnable: 2 },
  ] }],
};
const receipt = (qty: number, binId = "cold") => ({ qty, binId, damaged: false });

describe("physical refused-beer check-in", () => {
  it("accepts partial check-in but caps the combined receipt at the outstanding refusal", () => {
    expect(refusedReturnOverage(model, { first: receipt(1) })).toBeNull();
    expect(refusedReturnOverage(model, { first: receipt(2), second: receipt(1) })).toBeNull();
    expect(refusedReturnOverage(model, { first: receipt(2), second: receipt(2) })).toContain("outstanding refusal");
    expect(refusedReturnOverage(model, { first: receipt(3) })).toContain("this shipped source");
  });

  it.each([-1, NaN, Infinity])("rejects malformed quantity %s instead of silently omitting it", qty => {
    expect(refusedReturnOverage(model, { first: receipt(qty), second: receipt(1) })).toContain("this shipped source");
  });

  it("keeps kegs whole and takes other packages to the hundredth", () => {
    expect(refusedReturnOverage(model, { first: receipt(0.5) })).toBeNull();
    const kegs: RefusedReturnModel = { ...model, lines: model.lines.map(line => ({ ...line, sources: line.sources.map(source => ({ ...source, packageType: "keg" as const })) })) };
    expect(refusedReturnOverage(kegs, { first: receipt(0.5) })).toContain("whole kegs");
  });

  it("marks a fractional keg at its received source field, not just the submit status", () => {
    const kegs: RefusedReturnModel = { ...model, lines: [{ id: "keg", name: "Keg", outstanding: 0.5, sources: [{ id: "source", label: "First lot", returnable: 1, packageType: "keg" }] }] };
    const page = renderToStaticMarkup(createElement(RefusedReturnFormView, { model: kegs }));
    expect(page).toContain('aria-invalid="true"');
    expect(page).toContain("Enter a whole number of kegs from 0 to 0.5.");
    expect(page).toContain('id="refused-source-source-error"');
  });

  it("keeps a heading and the way back when nothing is left to check in, or the beer was invoiced at ship", () => {
    for (const invoiceNow of [false, true]) {
      const page = renderToStaticMarkup(createElement(RefusedReturnStatusView, { invoiceNow, backHref: "/work/deliveries/stop" }));
      expect(page.match(/<h1\b/g)).toHaveLength(1);
      expect(page).toMatch(/<a[^>]*href="\/work\/deliveries\/stop"/);
    }
  });

  it("guides Sales to Admin or Warehouse for stock-only recovery without offering a credit", () => {
    const page = renderToStaticMarkup(createElement(RefusedReturnStatusView, { checkInRequired: true, backHref: "/work/deliveries/stop" }));
    expect(page).toContain("Ask Admin or Warehouse");
    expect(page).toContain("No credit is needed");
    expect(page).not.toContain("Return and credit");
    expect(page).not.toContain("No refused beer awaiting");
  });

  it("freezes a pending check-in and both transfer actions until the exact request is resolved", () => {
    const refusal = renderToStaticMarkup(createElement(RefusedReturnFormView, { model, blocked: true }));
    expect(refusal).toContain("Retry saved request");
    expect(refusal).toMatch(/<fieldset[^>]*disabled/);
    const transfer = renderToStaticMarkup(createElement(TransferActionsView, { lines: [], blocked: true }));
    expect(transfer).toContain("Retry saved request");
    expect(transfer).toMatch(/<button[^>]*disabled[^>]*>Receive/);
    expect(transfer).toMatch(/<button[^>]*disabled[^>]*>Cancel transfer/);
  });
});
