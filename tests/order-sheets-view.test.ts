// tests/order-sheets-view.test.ts — Adjust / Short pick / Pick / Ship /
// Shipment done / Return share one drawing each with their live sheets.
// Fixtures are get_order snapshots painted by the adapters.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PickView } from "../components/mgr/views/pick";
import { ReturnCreditView, ReturnSourcesView } from "../components/mgr/views/return-credit";
import { ShipView } from "../components/mgr/views/ship";
import { ShipmentDoneView } from "../components/mgr/views/shipment-done";
import { ShortPickView } from "../components/mgr/views/short-pick";
import { CompleteTransferView } from "../components/mgr/views/complete-transfer";
import { orderTransferComplete } from "./fixtures/orders";
import { toCompleteTransferViewProps } from "../lib/mgr/complete-transfer-view";
import {
  orderPick,
  orderReturnCredit,
  orderShipInvoice,
  orderShipOnDelivery,
  orderShipmentDone,
  orderShortPick,
} from "./fixtures/order-sheets";
import { toPickViewProps } from "../lib/mgr/pick-view";
import { numberNotationError } from "../lib/mgr/quantity-input";
import { returnCreditReason, returnQuantityError, toReturnCreditViewProps } from "../lib/mgr/return-credit-view";
import { toShipViewProps } from "../lib/mgr/ship-view";
import { toShipmentDoneViewProps } from "../lib/mgr/shipment-done-view";
import { shortPickNeeds, toShortPickViewProps } from "../lib/mgr/short-pick-view";

const html = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(node);

it("asks for source quantities only where several sources remain (#2463)", () => {
  const source = (id: string) => ({ id, label: `Lot ${id}`, maxReturning: 5, step: "0.01" });
  const draw = (sources: ReturnType<typeof source>[]) => html(createElement(ReturnSourcesView, { groups: [{ key: "sku", name: "Pils", sources }] }));
  expect(draw([source("A")])).toBe("");
  const split = draw([source("A"), source("B")]);
  expect(split.match(/<input[^>]*value=""/g)).toHaveLength(2);
  expect(split).not.toContain('value="0"');
  const partial = draw([{ ...source("A"), maxReturning: 0.7 }, source("B")]);
  expect(partial).toContain("Lot A (0.7 left to return)");
  expect(partial).toContain('max="0.7"');
  expect(partial).not.toContain("originally shipped");
});

describe("Short pick view", () => {
  it("does not infer a unit from a SKU name", () => {
    const model = toShortPickViewProps({ ...orderShortPick, line: { ...orderShortPick.line, unit: undefined, skus: { name: "Showcase" } } });
    expect(model.verb).toBe("Adjust order to 7");
  });
  it("maps the short Pils line onto the adjust-down verb", () => {
    const model = toShortPickViewProps(orderShortPick);
    expect(model.title).toBe("ORD-0231 · short line");
    expect(model.source).toBe("Ridgeline Tap Room · Warehouse");
    expect(model.counted).toBe(7);
    expect(model.missing).toBe(3);
    expect(model.resolveTitle).toBe("Resolve the missing 3");
    expect(model.verb).toBe("Adjust order to 7 cases");
  });

  it("names a two-decimal missing quantity exactly", () => {
    const model = toShortPickViewProps({ ...orderShortPick, line: { ...orderShortPick.line, qty_ordered: 2, qty_picked: 1.1 } });
    expect(model.resolveTitle).toBe("Resolve the missing 0.9");
  });

  it("names what Adjust order still needs", () => {
    expect(shortPickNeeds(10, "7", "damaged")).toBeNull();
    // The sheet opens with the count filled and no reason.
    expect(shortPickNeeds(10, "7", " ")).toBe("Still needed: a reason.");
    expect(shortPickNeeds(10, "10", "damaged")).toBe("Still needed: a count below the 10 ordered.");
    expect(shortPickNeeds(10, "0", "damaged")).toBe("Still needed: a count above zero.");
    // The order line stores hundredths: 1.999 of 2 would round to a full pick.
    expect(shortPickNeeds(2, "1.999", "damaged")).toBe("Still needed: a count with at most two decimal places.");
    expect(shortPickNeeds(2, "1.99", "damaged")).toBeNull();
    expect(shortPickNeeds(10, "", "")).toBe("Still needed: a count above zero and a reason.");
  });

  it("prints what Adjust order still needs above the withheld button", () => {
    const model = toShortPickViewProps(orderShortPick);
    const waiting = html(createElement(ShortPickView, { model, needs: "Still needed: a reason." }));
    expect(waiting).toContain("Still needed: a reason.");
    expect(waiting).toMatch(/<button[^>]* disabled=""[^>]*>Adjust order to 7 cases/);
    const ready = html(createElement(ShortPickView, { model, needs: null }));
    expect(ready).not.toContain("Still needed");
    expect(ready).not.toMatch(/<button[^>]* disabled=""[^>]*>Adjust order to 7 cases/);
  });

  it("the drawing still shows the preview arrow and Adjust order to 7 cases", () => {
    const markup = html(createElement(ShortPickView, { model: toShortPickViewProps(orderShortPick) }));
    // The sheet carries the title; the body draws no back link to Pick.
    expect(markup).not.toMatch(/ORD-0231 · short line/);
    expect(markup).not.toMatch(/<a /);
    expect(markup).toMatch(/Ridgeline Tap Room · Warehouse/);
    expect(markup).toMatch(/ordered 10/);
    expect(markup).toMatch(/Reason/);
    expect(markup).toMatch(/required/);
    expect(markup).toMatch(/Resolve the missing 3/);
    expect(markup).toMatch(/>Adjust order to 7 cases</);
    expect(markup).toContain('data-direction="forward"');
    expect(markup).not.toMatch(/[→›]/);
  });

  it("previews the count as it is typed, and does not read a cleared count as zero", () => {
    const typed = (countedValue: string) => html(createElement(ShortPickView, { model: toShortPickViewProps(orderShortPick), countedValue }));
    expect(typed("1")).toMatch(/Order line 10 [\s\S]* 1\. The missing quantity is cancelled, not backordered, and the customer sees “adjusted”\./);
    expect(typed("0")).toContain("Nothing to pick? Ask Sales or Admin to remove the line or cancel the order.");
    expect(typed("")).not.toMatch(/Nothing to pick|Order line/);
  });

  // #2879: Warehouse can cancel a taproom transfer itself. Removing a line still needs Sales or Admin.
  it("says on a taproom transfer that the picker can cancel the order", () => {
    const transfer = { ...orderShortPick, order: { ...orderShortPick.order, kind: "taproom_transfer", customers: null, to_location: { name: "Demo Taproom" } } };
    const markup = html(createElement(ShortPickView, { model: toShortPickViewProps(transfer), countedValue: "0" }));
    expect(markup).toContain("Nothing to pick? Ask Sales or Admin to remove the line, or cancel this taproom transfer yourself on its order page.");
  });

  it("marks the short reason required once, through the shared field marker", () => {
    // The shared label prints (required) after a required field's label, so the label does not say it again.
    const short = html(createElement(ShortPickView, { model: toShortPickViewProps(orderShortPick) }));
    const base = toShipViewProps(orderShipInvoice);
    const ship = html(createElement(ShipView, { model: { ...base, lines: base.lines.map(line => ({ ...line, tone: "w" as const })) } }));
    for (const markup of [short, ship]) {
      expect(markup).toMatch(/data-slot="field-label"[^>]*>Reason</);
      expect(markup).toMatch(/<input[^>]* required=""[^>]* aria-label="[^"]*[Rr]eason"|<input[^>]* aria-label="[^"]*[Rr]eason"[^>]* required=""/);
      expect(markup).not.toContain("Reason · required");
    }
  });
});

describe("Pick view", () => {
  it("defaults every line to ordered with ok tone", () => {
    const model = toPickViewProps(orderPick);
    expect(model.backTo).toBe("ORD-0231");
    expect(model.title).toBe("Pick · Warehouse");
    expect(model.subtitle).toBe("Ridgeline Tap Room · ships Sep 10, 2026");
    expect(Object.fromEntries(model.lines.map(l => [l.key, [l.qty, l.tone]]))).toEqual({ "l-hazy": [4, "ok"], "l-pils": [10, "ok"], "l-stout": [2, "ok"] });
  });

  it("groups formats across brands without detaching quantities from their order lines", () => {
    const sku = (brand: string, format: string) => ({ name: `${brand} · ${format}`, brands: { name: brand }, formats: { name: format } });
    const at = (id: string, skus: (typeof orderPick.lines)[number]["skus"], ordered: number, picked: number | null) => ({ id, sku_id: id, qty_ordered: ordered, qty_picked: picked, skus });
    const aliased = { name: "Copper Kite · Case", brands: { name: "Copper Kite", alias: "Field Notes #14" }, formats: { name: "Case" } };
    const model = toPickViewProps({ ...orderPick, lines: [at("a", sku("Hazy", "Half"), 4, null), at("b", sku("Pils", "Case"), 10, 7), at("c", aliased, 2, null)] });
    expect(model.lines.map((l) => [l.key, l.group, l.name, l.ordered, l.qty, l.tone])).toEqual([
      ["c", "Case", "Copper Kite", 2, 2, "ok"],
      ["b", "Case", "Pils", 10, 7, "w"],
      ["a", "Half", "Hazy", 4, 4, "ok"],
    ]);
    const markup = html(createElement(PickView, { model }));
    expect([...markup.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((m) => m[1])).toEqual(["Case", "Half"]);
    expect(markup).toContain("Ordered 10");
    // The brand's alias sits muted under the brand.
    expect(model.lines[0].alias).toBe("Field Notes #14");
    expect(markup).toContain('<span class="flex flex-col"><span>Copper Kite</span><span class="text-xs font-normal text-muted-foreground">Field Notes #14</span></span>');
  });

  // A phone is narrower than four columns and a stepper: each line is a row
  // with the count beside it, not a table that scrolls sideways.
  it("draws lines as rows under format headings, not a table", () => {
    const markup = html(createElement(PickView, { model: toPickViewProps(orderPick) }));
    expect(markup).not.toContain("<table");
    expect(markup.match(/data-row/g)).toHaveLength(orderPick.lines.length);
  });

  it("caps each pick field at the ordered quantity (#471)", () => {
    const model = toPickViewProps(orderPick);
    const markup = html(createElement(PickView, { model }));
    expect(markup.match(/max="(\d+)"/g)?.toSorted()).toEqual(['max="10"', 'max="2"', 'max="4"']);
  });

  // Hazy is ordered 5 here; each typed count is judged against it (#1484).
  const hazy = { ...orderPick.lines[0], qty_ordered: 5 };
  const counted = (count: string) => toPickViewProps({ ...orderPick, lines: [hazy] }, { [hazy.id]: count });

  it("names a count outside 0 to ordered and withholds Done picking (#1484)", () => {
    for (const count of ["-1", "6", "", "1e1"]) {
      const model = counted(count);
      expect(model.lines[0].error, count).toBe(count === "1e1" ? numberNotationError(count) : "Enter a count from 0 to 5.");
      expect(model.lines[0].tone, count).not.toBe("w");
      expect(model.reason, count).toBe("Still needed: a count from 0 to the ordered quantity (at most two decimals) on every line.");
    }
    expect(counted("1.999").lines[0].error).toBe("Enter at most two decimal places.");
    for (const count of ["0", "5"]) {
      expect(counted(count).lines[0].error, count).toBeUndefined();
      expect(counted(count).reason, count).toBeNull();
    }
    expect(counted("3").lines[0].tone).toBe("w");
  });

  it("draws the count error under the field and the reason beside a disabled Done picking (#1484)", () => {
    const markup = html(createElement(PickView, { model: counted("-1"), quantities: { [hazy.id]: "-1" }, onQuantity: () => {} }));
    expect(markup).toContain("Enter a count from 0 to 5.");
    expect(markup).toContain("Still needed: a count from 0 to the ordered quantity (at most two decimals) on every line.");
    expect(markup).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
    expect(markup).not.toContain(">Short<");
  });

  it("keeps the ordered prefill and says when the source holds less (#1484)", () => {
    const [h, p, s] = orderPick.lines;
    const model = toPickViewProps({ ...orderPick, sourceOnHand: [{ sku_id: h.sku_id, qty: 3 }, { sku_id: p.sku_id, qty: 10 }] });
    expect(Object.fromEntries(model.lines.map(l => [l.key, [l.qty, l.available]]))).toEqual({
      [h.id]: [4, "Only 3 available"], [p.id]: [10, undefined], [s.id]: [2, "Only 0 available"],
    });
    expect(html(createElement(PickView, { model }))).toContain("Only 3 available");
    expect(toPickViewProps(orderPick).lines.every(l => l.available === undefined)).toBe(true);
  });

  it("lists every bin and lot holding a line's beer, worded as Ship words them", () => {
    const [h, p] = orderPick.lines;
    const at = (stock_id: string, bin_id: string, lot_code: string | null, qty: number) =>
      ({ bin_id, kind: "sku" as const, stock_id, lot_id: lot_code, keg_size: null, name: "", unit: "each", lot_code, qty });
    const model = toPickViewProps({ ...orderPick, sources: {
      stock: [at(h.sku_id, "b1", "L-0901", 3), at(h.sku_id, "b2", "L-0915", 12), at(p.sku_id, "b1", null, 40)],
      bins: [{ id: "b1", name: "Cooler A" }, { id: "b2", name: "Cooler B" }],
    } });
    const sources = Object.fromEntries(model.lines.map(l => [l.key, l.sources]));
    expect(sources[h.id]).toEqual(["Cooler A · L-0901 · 3 available", "Cooler B · L-0915 · 12 available"]);
    expect(sources[p.id]).toEqual(["Cooler A · Untracked / legacy stock · 40 available"]);
    expect(sources["l-stout"]).toEqual([]);
    const markup = html(createElement(PickView, { model }));
    expect(markup).toContain('aria-label="½ bbl keg Hazy IPA is in"');
    expect(markup).toContain("Cooler B · L-0915 · 12 available");
  });

  it("shows the order's note, and says a pickup is a pickup", () => {
    const model = toPickViewProps({ ...orderPick, order: { ...orderPick.order, pickup: true, note: " Leave by the side door " } });
    expect(model.subtitle).toBe("Ridgeline Tap Room · pickup · ships Sep 10, 2026");
    expect(html(createElement(PickView, { model }))).toContain("Leave by the side door");
    // A pasted link has no spaces, so it must be allowed to break on a phone.
    expect(html(createElement(PickView, { model }))).toContain('<span class="wrap-anywhere">Leave by the side door</span>');
    expect(toPickViewProps({ ...orderPick, order: { ...orderPick.order, note: " " } }).note).toBeUndefined();
  });
});

describe("Ship view", () => {
  it("names a line by brand and format with the brand's alias apart, and draws the alias muted", () => {
    const giraffe = { name: "Animal #31 · Sixtel", brands: { name: "Masai Giraffe", alias: "Animal #31" }, formats: { name: "Sixtel" } };
    const model = toShipViewProps({ ...orderShipOnDelivery, lines: [{ ...orderShipOnDelivery.lines[0], skus: giraffe }] });
    expect(model.lines[0]).toMatchObject({ name: "Masai Giraffe · Sixtel", alias: "Animal #31" });
    expect(model.tape[0][0]).toContain("Masai Giraffe · Sixtel");
    expect(html(createElement(ShipView, { model }))).toContain('<span>Masai Giraffe · Sixtel</span><span class="text-xs font-normal text-muted-foreground">Animal #31</span>');
  });
  it("preserves exact SKU names without inventing units or barrel volumes", () => {
    const model = toShipViewProps({ ...orderShipOnDelivery, lines: [{ ...orderShipOnDelivery.lines[0], skus: { name: "Hazy special can" }, bbl_per_unit: undefined }] });
    expect(model.tape[0][0]).toContain("−4 Hazy special can");
    expect(model.tape[0][0]).not.toContain("bbl");
    expect(model.tape[0][1]).toBe("");
  });
  it("does not invent a destination code for an empty ship-to state", () => {
    const model = toShipViewProps({
      ...orderShipOnDelivery,
      order: { ...orderShipOnDelivery.order, ship_tos: { country: "US", state: "" } },
      lines: [{ ...orderShipOnDelivery.lines[0], skus: { name: "Sample keg" } }],
    });
    expect(model.tape[0][0]).not.toMatch(/\b[A-Z]{2}\b/);
  });
  it("names an export's country on the removal tape, where a US ship-to names its state", () => {
    const jp = { label: "Tokyo", country: "JP", city: null, state: null };
    const ship = toShipViewProps({ ...orderShipOnDelivery, order: { ...orderShipOnDelivery.order, ship_tos: jp } });
    expect(ship.tape[0]?.[0]).toMatch(/· ships to Japan$/);
    const done = toShipmentDoneViewProps({ ...orderShipmentDone, order: { ...orderShipmentDone.order, ship_tos: jp } });
    expect(done.tape[0]?.[0]).toMatch(/· ships to Japan$/);
  });
  it("names every held-back line on the restock preview", () => {
    const model = toShipViewProps({ ...orderShipInvoice, lines: orderShipInvoice.lines.map(line => ({ ...line, qty_shipped: 0 })) });
    expect(model.tape.filter(row => row[0].includes("released · restock"))).toHaveLength(2);
  });
  it("maps a short Pils ship onto reason, restock tape, and invoice-now", () => {
    const model = toShipViewProps(orderShipInvoice);
    expect(model.title).toBe("Ship");
    expect(model.fulfillmentSource).toBe("Warehouse");
    expect(model.lines[1]).toMatchObject({ qty: 9, tone: "w", detail: "ordered 10 · picked 10" });
    expect(model.shortNote).toBe("Ships short. Cancelled, with no backorder: 1 Pils · 16 oz case.");
    expect(model.tape).toEqual([
      ["−4 Hazy IPA · ½ bbl keg · removed for sale · ships to PA", "2.00 bbl"],
      ["−9 Pils · 16 oz case · removed for sale · ships to PA", "0.87 bbl"],
      ["1 Pils · 16 oz case released · restock", ""],
      ["invoice number", "assigned on commit"],
    ]);
  });

  it("treats a line picked below ordered as short, even when all of the pick ships (#2528)", () => {
    const lines = orderShipOnDelivery.lines.map(line => line.id === "l-pils" ? { ...line, qty_picked: 8, qty_shipped: 8 } : line);
    const model = toShipViewProps({ ...orderShipOnDelivery, lines });
    expect(model.lines.map(line => [line.detail, line.tone])).toEqual([["ordered 4 · picked 4", "ok"], ["ordered 10 · picked 8", "w"]]);
    expect(model.shortNote).toBe("Ships short. Cancelled, with no backorder: 2 Pils · 16 oz case.");
    // The whole pick ships, so nothing is staged to put back.
    expect(model.tape.map(row => row[0]).join()).not.toMatch(/restock/);
    expect(html(createElement(ShipView, { model }))).toContain('aria-label="Pils · 16 oz case shortage reason"');
  });

  it("names every short line with its package in the note, in exact quantities (#2821)", () => {
    const amber = (format: string) => ({ name: format, brands: { name: "Copper Kettle Amber", alias: null }, formats: { name: format } });
    const [first] = orderShipInvoice.lines;
    const model = toShipViewProps({ ...orderShipInvoice, lines: [
      { ...first, id: "case", qty_ordered: 3, qty_picked: 1, qty_shipped: 1, skus: amber("Case") },
      { ...first, id: "keg", qty_ordered: 2, qty_picked: 1, qty_shipped: 1, skus: amber("Sixtel keg") },
      { ...first, id: "loose", qty_ordered: 1.3, qty_picked: 1.3, qty_shipped: 1.1, skus: { name: "Pils case" } },
    ] });
    expect(model.shortNote).toBe("Ships short. Cancelled, with no backorder: 2 Copper Kettle Amber · Case, 1 Copper Kettle Amber · Sixtel keg, 0.2 Pils case.");
    expect(model.tape).toContainEqual(["0.2 Pils case released · restock", ""]);
  });

  it("the invoice-now drawing still shows Reason required and Ship order", () => {
    const markup = html(createElement(ShipView, {
      model: toShipViewProps(orderShipInvoice),
    }));
    expect(markup).toMatch(/ORD-0231/);
    // The ship-from location reads as text, not a disabled one-option select (#1504).
    expect(markup).toMatch(/<dt[^>]*>Fulfillment source<\/dt>/);
    expect(markup).not.toMatch(/data-disabled="true"/);
    expect(markup).toMatch(/Reason/);
    expect(markup).toMatch(/required/);
    expect(markup).toContain("Cancelled, with no backorder: 1 Pils · 16 oz case.");
    expect(markup).toMatch(/Carrier/);
    expect(markup).toMatch(/>Now</);
    expect(markup).toContain('aria-label="Invoice"');
    expect(markup).toMatch(/On delivery/);
    expect(markup).toMatch(/2\.00 bbl/);
    expect(markup).toMatch(/0\.87 bbl/);
    expect(markup).toMatch(/>Ship order</);
    expect(markup).toContain('data-variant="irreversible"');
  });

  it("keeps only Complete transfer's barrel figures together on narrow screens", () => {
    const model = toCompleteTransferViewProps({
      ...orderTransferComplete,
      lines: [{ id: "sixtel", qty_ordered: 2, qty_picked: 2, bbl_per_unit: 0.16666667, skus: { name: "Pils sixtel" } }],
    });
    const markup = html(createElement(CompleteTransferView, { model }));
    expect(markup).toMatch(/<span class="[^"]*whitespace-nowrap[^"]*">0\.33 bbl<\/span>/);
  });

  it("shows why Ship order and Complete transfer are disabled (#1385)", () => {
    const reason = "Still needed: a source bin and lot for Hazy IPA.";
    for (const node of [
      createElement(ShipView, { model: toShipViewProps(orderShipOnDelivery), reason }),
      createElement(CompleteTransferView, { model: toCompleteTransferViewProps(orderTransferComplete), reason }),
    ]) {
      const markup = html(node);
      expect(markup).toContain(reason);
      expect(markup).toMatch(/<button[^>]*disabled=""/);
      const description = markup.match(/<button[^>]*aria-describedby="([^"]+)"/)?.[1];
      expect(description).toBeTruthy();
      expect(markup).toContain(`id="${description}"`);
    }
  });

  it("asks each short line for its reason, prefilled from the stored one (#624)", () => {
    const lines = orderShipInvoice.lines.map(line => line.id === "l-pils" ? { ...line, short_reason: "short in pick face" } : line);
    const model = toShipViewProps({ ...orderShipInvoice, lines });
    expect(model.lines.map(line => line.shortReason)).toEqual([undefined, "short in pick face"]);
    const markup = html(createElement(ShipView, { model }));
    expect(markup).toContain('aria-label="Pils · 16 oz case shortage reason"');
    expect(markup).toContain('value="short in pick face"');
    expect(markup).not.toContain("Hazy IPA · ½ bbl keg shortage reason");
    expect(html(createElement(ShipView, { model: toShipViewProps(orderShipOnDelivery) }))).not.toMatch(/shortage reason/);
  });

  it("a pickup order is invoiced now: no On delivery choice, even if one was asked for", () => {
    const pickup = { ...orderShipOnDelivery, order: { ...orderShipOnDelivery.order, pickup: true } };
    const model = toShipViewProps(pickup);
    expect(model.pickup).toBe(true);
    expect(model.invoiceTiming).toBe("now");
    expect(model.tape.at(-1)).toEqual(["invoice number", "assigned on commit"]);
    const markup = html(createElement(ShipView, { model }));
    expect(markup).toMatch(/>Now</);
    expect(markup).toContain('aria-label="Invoice"');
    expect(markup).not.toMatch(/On delivery/);
    expect(markup).toContain("A pickup order is invoiced when it ships.");
    const delivered = html(createElement(ShipView, { model: toShipViewProps(orderShipOnDelivery) }));
    expect(toShipViewProps(orderShipOnDelivery).pickup).toBe(false);
    expect(delivered).toMatch(/On delivery/);
    expect(delivered).not.toContain("pickup order");
  });

  it("maps all-as-picked onto deferred invoice tape", () => {
    const model = toShipViewProps(orderShipOnDelivery);
    expect(model.invoiceTiming).toBe("on_delivery");
    expect(model.shortNote).toBeUndefined();
    expect(model.lines.map((l) => [l.qty, l.detail, l.tone])).toEqual([
      [4, "picked 4", "ok"],
      [10, "picked 10", "ok"],
    ]);
    expect(model.tape).toEqual([
      ["−4 Hazy IPA · ½ bbl keg · removed for sale · ships to PA", "2.00 bbl"],
      ["−10 Pils · 16 oz case · removed for sale · ships to PA", "0.97 bbl"],
      ["invoice number", "deferred to delivery"],
    ]);
  });

  it("On delivery is the same ShipView with chips index 1", () => {
    const markup = html(createElement(ShipView, {
      model: toShipViewProps(orderShipOnDelivery),
      invoiceTiming: 1,
    }));
    expect(markup).toMatch(/picked 10/);
    expect(markup).toMatch(/On delivery/);
    expect(markup).toMatch(/deferred to delivery/);
    expect(markup).toMatch(/0\.97 bbl/);
    expect(markup).toMatch(/>Ship order</);
    expect(markup).not.toMatch(/Reason/);
    expect(markup).not.toMatch(/[→›]/);
  });
});

describe("Shipment done view", () => {
  it("names the shipping destination only when supplied, preserving shortage notes", () => {
    const destination = { ...orderShipmentDone, order: { ...orderShipmentDone.order, ship_tos: { country: "US", state: "NY" } } };
    expect(toShipmentDoneViewProps(destination).tape[0][0]).toContain("NY");
    const model = toShipmentDoneViewProps({
      ...orderShipmentDone,
      order: { ...orderShipmentDone.order, ship_tos: null },
      lines: [{ ...orderShipmentDone.lines[0], skus: { name: "Sample keg" }, short_reason: "one keg dented" }],
    });
    expect(model.tape[0][0]).toContain("one keg dented");
    expect(model.tape[0][0]).not.toMatch(/\b[A-Z]{2}\b/);
  });
  it("names each line by brand and format, then its destination as the Ship page does", () => {
    const lines = [{ ...orderShipmentDone.lines[0], skus: { name: "Amphibian #6 · Case", brands: { name: "Dart Frog #6", alias: "Amphibian #6" }, formats: { name: "Case" } } }];
    const model = toShipmentDoneViewProps({ ...orderShipmentDone, order: { ...orderShipmentDone.order, ship_tos: { country: "US", state: "PA" } }, lines });
    expect(model.tape[0][0]).toBe("−4 Dart Frog #6 · Case · removed for sale · ships to PA");
  });
  it("#815 shows saved shell shortages without inventing warnings on legacy receipts", () => {
    // Two short pools at one location must read differently: pool and size are named.
    const warnings = [
      { pool: "Owned", keg_size: "half_bbl", location: "Warehouse", short: 2 },
      { pool: "Kegline", keg_size: "sixth_bbl", location: "Warehouse", short: 2 },
    ];
    const model = toShipmentDoneViewProps({ ...orderShipmentDone, warnings });
    expect(model.warnings).toEqual([
      "Owned ½ bbl · Warehouse: 2 kegs short · check your other locations, then record Acquired kegs",
      "Kegline ⅙ bbl · Warehouse: 2 kegs short · check your other locations, then record Acquired kegs",
    ]);
    const markup = html(createElement(ShipmentDoneView, { model }));
    for (const warning of model.warnings) expect(markup).toContain(warning);
    expect(toShipmentDoneViewProps({ ...orderShipmentDone, warnings: undefined }).warnings).toEqual([]);
  });
  it("does not claim an invoice when the confirmed shipment has none", () => {
    const model = toShipmentDoneViewProps({ ...orderShipmentDone, invoice: null });
    expect(model.invoice).toBe("No invoice was created");
    expect(model.tape.flat().join(" ")).not.toContain("invoiced now");
  });
  it("names the shortage reason on a line shipped short (#624)", () => {
    const lines = orderShipmentDone.lines.map((l, i) => (i === 0 ? { ...l, short_reason: "one keg dented" } : l));
    const model = toShipmentDoneViewProps({ ...orderShipmentDone, lines });
    expect(model.tape[0][0]).toMatch(/· short: one keg dented$/);
    expect(model.tape[1][0]).not.toMatch(/short:/);
    expect(html(createElement(ShipmentDoneView, { model }))).toContain("short: one keg dented");
  });
  it("maps INV-1042 onto the assigned invoice field", () => {
    const model = toShipmentDoneViewProps(orderShipmentDone);
    expect(model.backTo).toBe("ORD-0231");
    expect(model.title).toBe("Shipped");
    expect(model.invoice).toBe("INV-1042 · assigned");
    expect(model.tape.at(-1)).toEqual(["INV-1042", "invoiced now"]);
  });

  it("offers Add to route only when the caller passes a route link (#1505)", () => {
    const routed = html(createElement(ShipmentDoneView, { model: toShipmentDoneViewProps({ ...orderShipmentDone, routeHref: "/routes/new?add=sh-1" }) }));
    expect(routed).toMatch(/<a\b[^>]*href="\/routes\/new\?add=sh-1"[^>]*>Add to route<\/a>/);
    expect(html(createElement(ShipmentDoneView, { model: toShipmentDoneViewProps({ ...orderShipmentDone, routeHref: undefined }) }))).not.toContain("Add to route");
  });

  it("stays on the result and offers Open order back to the order page (#1489)", () => {
    const live = html(createElement(ShipmentDoneView, { model: toShipmentDoneViewProps({ ...orderShipmentDone, backHref: "/orders/o-1" }) }));
    expect(live).toMatch(/<a\b[^>]*href="\/orders\/o-1"[^>]*>Open order<\/a>/);
  });

  it("the drawing still names Return shipment as the correction", () => {
    const markup = html(createElement(ShipmentDoneView, { model: toShipmentDoneViewProps({ ...orderShipmentDone, canReturn: true }) }));
    expect(markup).toMatch(/INV-1042 · assigned/);
    expect(markup).toMatch(/2\.00 bbl/);
    expect(markup).toMatch(/To correct this shipment, use Return shipment\./);
  });
});

describe("Return and credit view", () => {
  it.each([undefined, "stop"])("#2749 explains the shell cap and Lost recovery on a beer return (%s)", refusedDeliveryId => {
    const model = toReturnCreditViewProps({ ...orderReturnCredit, refusedDeliveryId });
    const markup = html(createElement(ReturnCreditView, { model }));
    expect(markup).toContain("recorded holding for that pool and size");
    expect(markup).toContain("beer credit is unchanged");
    expect(markup).toContain("ask Admin or Warehouse to record Found");
    expect(markup).not.toContain("A full keg also returns its shell.");
  });

  it("keeps an invoice-only return factual and uses the selected destination", () => {
    const model = toReturnCreditViewProps({ ...orderReturnCredit, order: undefined, returnLocationId: "taproom", locations: [{ id: "taproom", name: "Taproom" }], lines: orderReturnCredit.lines.slice(0, 1) });
    expect(model.backTo).toBe("INV-1042");
    expect(model.tape[0]).toEqual(["+1 Hazy IPA · ½ bbl keg · return in", "Taproom"]);
    expect(model.tape.at(-1)).toEqual(["Credit memo (number assigned on save)", "−$150.00"]);
  });

  it("sums individually rounded return credits using exact quantity hundredths", () => {
    const model = toReturnCreditViewProps({
      ...orderReturnCredit,
      lines: [
        { ...orderReturnCredit.lines[0], qty_returning: 1.15, unit_price_cents: 50 },
        { ...orderReturnCredit.lines[0], id: "second", qty_returning: 0.33, unit_price_cents: 150 },
      ],
    });
    expect(model.tape.at(-1)).toEqual(["Credit memo (number assigned on save)", "−$1.08"]);
  });
  it("counts the one-way fee credited with refused beer in the preview total", () => {
    const line = { id: "keg", qty_shipped: 3, qty_returning: 1, unit_price_cents: 9000, skus: { name: "Keg" }, one_way_fee_cents: 1000 };
    const { tape } = toReturnCreditViewProps({ ...orderReturnCredit, refusedDeliveryId: "stop", reason: "unsold", lines: [line] });
    expect(tape).toEqual([["+1 Keg · return in", expect.any(String)], ["1 Keg · one-way keg fee", "−$10.00"], ["Credit memo (number assigned on save)", "−$100.00"]]);
  });

  it("itemizes mixed refused keg credits before a reason is chosen", () => {
    const beer = { ...orderReturnCredit.lines[0], unit_price_cents: 9000 };
    const oneWay = { ...beer, id: "one-way", skus: { name: "One-way" }, one_way_fee_cents: 1000 };
    const { tape } = toReturnCreditViewProps({ ...orderReturnCredit, refusedDeliveryId: "stop", reason: "", lines: [oneWay, beer, orderReturnCredit.lines[1]] });
    expect(tape).toEqual([
      ["1 One-way · beer credit", "−$90.00"],
      ["1 One-way · one-way keg fee", "−$10.00"],
      ["1 Hazy IPA · ½ bbl keg · beer credit", "−$90.00"],
      ["1 Keg deposit · ½ bbl · deposit refund", "−$30.00"],
      ["Credit memo (number assigned on save)", "−$220.00"],
    ]);
  });

  it("credits the beer and the refunded keg deposit in one memo, in whole kegs, with no stock for the deposit", () => {
    const model = toReturnCreditViewProps(orderReturnCredit);
    expect(model.title).toBe("Beer return");
    expect(model.lines[0]).toMatchObject({ detail: "shipped 4 · 4 remaining to return", qty: 1, step: "0.01" });
    expect(model.lines[1]).toMatchObject({ name: "Keg deposit · ½ bbl", detail: "deposit on 4 kegs · 4 remaining to refund", qty: 1, step: "1" });
    expect(model.reasons).toEqual(["Damaged · written to loss", "Wrong item · back to stock", "Unsold · back to stock"]);
    expect(model.returnTo).toBe("Warehouse · original fulfillment source");
    expect(model.creditInfo).toMatch(/INV-1042/);
    expect(model.tape).toEqual([
      ["1 Hazy IPA · ½ bbl keg · beer credit", "−$150.00"],
      ["+1 Hazy IPA · ½ bbl keg · return in", "Warehouse"],
      ["−1 Hazy IPA · ½ bbl keg · loss · damaged", "not sellable"],
      ["1 Keg deposit · ½ bbl · deposit refund", "−$30.00"],
      ["Credit memo (number assigned on save)", "−$180.00"],
    ]);
  });

  it("the drawing still shows Return shipment", () => {
    const markup = html(createElement(ReturnCreditView, { model: toReturnCreditViewProps(orderReturnCredit) }));
    expect(markup).toMatch(/Beer return/);
    expect(markup).toContain("shipped 4 · 4 remaining to return");
    expect(markup).not.toMatch(/· returning/);
    expect(markup).toMatch(/Damaged · written to loss/);
    expect(markup).toMatch(/Wrong item · back to stock/);
    expect(markup).toMatch(/Unsold · back to stock/);
    expect(markup).toMatch(/Return to/);
    expect(markup).toMatch(/−\$30\.00/);
    expect(markup).toMatch(/INV-1042/);
    expect(markup).toMatch(/>Return shipment</);
    expect(markup).toContain('data-variant="irreversible"');
  });

  it("omits beer disposition and destination for a deposit-only refund until empty-keg check-in is selected", () => {
    const model = toReturnCreditViewProps({ ...orderReturnCredit, lines: orderReturnCredit.lines.filter(line => line.kind === "keg_deposit"), reason: "" });
    const refund = html(createElement(ReturnCreditView, { model }));
    expect(refund).not.toContain('aria-label="Reason"');
    expect(refund).not.toContain("Return to");
    expect(refund).toContain("Check in empty kegs with this refund");
    expect(refund).toContain("Turn on only if empty kegs are arriving now, not if they were already recorded.");
    // What becomes of the beer is said only when beer is coming back.
    expect(refund).not.toContain("Full-keg shells");
    expect(model.tape.at(-1)).toEqual(["Credit memo (number assigned on save)", "−$30.00"]);
    const checkIn = html(createElement(ReturnCreditView, { model, returnEmptyKegs: true, bins: [{ id: "cold", name: "Cold" }] }));
    expect(checkIn).toContain("Return to bin");
  });

  it("shows partial-credit balances without changing the original shipped quantities, and rejects overages immediately", () => {
    const model = toReturnCreditViewProps({
      ...orderReturnCredit,
      lines: orderReturnCredit.lines.map(line => ({ ...line, qty_returnable: line.kind === "keg_deposit" ? 1 : 0.5, qty_returning: 0 })),
    });
    expect(model.lines[0]).toMatchObject({ shipped: 4, maxReturning: 0.5, detail: "shipped 4 · 0.5 remaining to return" });
    expect(model.lines[1]).toMatchObject({ shipped: 4, maxReturning: 1, detail: "deposit on 4 kegs · 1 remaining to refund" });
    const quantities = { "l-hazy": "0.51", "l-hazy-deposit": "2" };
    const markup = html(createElement(ReturnCreditView, { model, quantities, onQuantity: () => {} }));
    expect(markup).toContain("Enter a quantity from 0 to 0.5, with at most two decimal places.");
    expect(markup).toContain("Enter a whole number of kegs from 0 to 1.");
    expect(returnCreditReason({ lines: model.lines, quantities, reason: "unsold", locationId: "warehouse", binMissing: false }))
      .toBe("Still needed: a valid quantity for Hazy IPA · ½ bbl keg and a valid quantity for Keg deposit · ½ bbl.");
  });

  it("keeps exhausted lines visible and permits only an available deposit refund when beer is skipped", () => {
    const model = toReturnCreditViewProps({
      ...orderReturnCredit,
      reason: "",
      lines: orderReturnCredit.lines.map(line => ({ ...line, qty_returnable: line.kind === "keg_deposit" ? 1 : 0, qty_returning: 0 })),
    });
    const markup = html(createElement(ReturnCreditView, { model }));
    expect(markup).toContain("shipped 4 · 0 remaining to return");
    expect(returnQuantityError("0", model.lines[0])).toBeUndefined();
    expect(returnQuantityError("", model.lines[0])).toBeUndefined();
    expect(returnQuantityError("0.01", model.lines[0])).toBe("Enter a quantity from 0 to 0, with at most two decimal places.");
    const ready = { lines: model.lines, reason: "", locationId: "", binMissing: true };
    expect(returnCreditReason({ ...ready, quantities: { "l-hazy": "0", "l-hazy-deposit": "1" } })).toBeNull();
    expect(returnCreditReason({ ...ready, quantities: { "l-hazy-deposit": "1" } })).toBeNull();
    expect(returnCreditReason({ ...ready, quantities: { "l-hazy": "0", "l-hazy-deposit": "0" } })).toBe("Still needed: a quantity to return.");
  });

  it("explains when every line is exhausted without hiding the original quantities", () => {
    const model = toReturnCreditViewProps({
      ...orderReturnCredit,
      lines: orderReturnCredit.lines.map(line => ({ ...line, qty_returnable: 0, qty_returning: 0 })),
    });
    const markup = html(createElement(ReturnCreditView, { model }));
    expect(markup).toContain("No quantities remaining to return or refund");
    expect(markup).not.toContain("Check in empty kegs with this refund");
    expect(markup).toContain("shipped 4 · 0 remaining to return");
    expect(markup).toContain("deposit on 4 kegs · 0 remaining to refund");
    expect(returnQuantityError("1", model.lines[1])).toBe("Enter a whole number of kegs from 0 to 0.");
  });

  // A count above what shipped is wrong however the typing ends, so it is marked before the field is left.
  it("marks a live quantity above what shipped at once, and waits for blur on other errors", () => {
    const model = toReturnCreditViewProps(orderReturnCredit);
    const live = (value: string) => html(createElement(ReturnCreditView, { model, quantities: { [model.lines[0].key]: value }, onQuantity: () => {} }));
    expect(live("99")).toContain("Enter a quantity from 0 to 4, with at most two decimal places.");
    expect(live("1.234")).not.toContain("Enter a quantity from 0 to 4");
  });

  it("marks Return to as required, like Return to bin", () => {
    const markup = html(createElement(ReturnCreditView, { model: toReturnCreditViewProps(orderReturnCredit) }));
    expect(markup).toMatch(/<button[^>]*aria-label="Return to"[^>]*aria-required="true"|<button[^>]*aria-required="true"[^>]*aria-label="Return to"/);
  });
});

describe("Return shipment names what it waits for (#1485)", () => {
  // Beer shipped 3 (fractions allowed); a keg deposit on 3 kegs (whole kegs only).
  const beer = { key: "beer", kind: "sku" as const, name: "Hazy IPA", maxReturning: 3, step: "0.01" };
  const keg = { key: "keg", kind: "keg_deposit" as const, name: "Keg deposit", maxReturning: 3, step: "1" };
  const lines = [beer, keg].map(line => ({ ...line, detail: "", qty: 0, shipped: 3 }));
  const ready = { lines, quantities: { beer: "1" }, reason: "unsold", locationId: "warehouse", binMissing: false };

  it("marks a negative, over-shipped or too-fine quantity at its field; 1.5 beer is valid", () => {
    expect(returnQuantityError("", beer)).toBeUndefined();
    expect(returnQuantityError("0", beer)).toBeUndefined();
    expect(returnQuantityError("1.5", beer)).toBeUndefined();
    expect(returnQuantityError("3", beer)).toBeUndefined();
    for (const qty of ["-1", "5", "1.555", "abc"]) expect(returnQuantityError(qty, beer)).toBe("Enter a quantity from 0 to 3, with at most two decimal places.");
    expect(returnQuantityError("1e3", beer)).toMatch(/exponent notation/);
    expect(returnQuantityError("2", keg)).toBeUndefined();
    expect(returnQuantityError("1.5", keg)).toBe("Enter a whole number of kegs from 0 to 3.");
  });

  it("is null when ready, and never drops a bad line silently", () => {
    expect(returnCreditReason(ready)).toBeNull();
    expect(returnCreditReason({ ...ready, quantities: { beer: "1.5" } })).toBeNull();
    expect(returnCreditReason({ ...ready, quantities: { beer: "-1" } })).toBe("Still needed: a valid quantity for Hazy IPA.");
    expect(returnCreditReason({ ...ready, quantities: { beer: "5" } })).toBe("Still needed: a valid quantity for Hazy IPA.");
    // One valid line does not carry a bad one.
    expect(returnCreditReason({ ...ready, quantities: { beer: "1", keg: "1.5" } })).toBe("Still needed: a valid quantity for Keg deposit.");
  });

  it("lists every missing choice in form order", () => {
    expect(returnCreditReason({ lines, quantities: {}, reason: "", locationId: "", binMissing: false }))
      .toBe("Still needed: a quantity to return.");
    expect(returnCreditReason({ ...ready, binMissing: true })).toBe("Still needed: a return bin.");
    expect(returnCreditReason({ ...ready, reason: "", locationId: "" })).toBe("Still needed: a reason and a return location.");
    expect(returnCreditReason({ lines, quantities: { keg: "1" }, reason: "", locationId: "", binMissing: true })).toBeNull();
    expect(returnCreditReason({ lines, quantities: { keg: "1" }, reason: "", locationId: "", binMissing: true, returnEmptyKegs: true }))
      .toBe("Still needed: a return location and a return bin.");
  });

  it("waits for shipped sources to add up to the line, and names the beer (#2463)", () => {
    const sent = (qty: number, ...sources: number[]) => [{ invoiceLineId: "beer", qty, sources: sources.map(n => ({ qty: n })) }];
    const needs = "Still needed: shipped source quantities that add up to 3 for Hazy IPA.";
    for (const sources of [[], [2], [2, 2], [4, NaN]]) expect(returnCreditReason({ ...ready, quantities: { beer: "3" }, returning: sent(3, ...sources) })).toBe(needs);
    expect(returnCreditReason({ ...ready, quantities: { beer: "3" }, returning: sent(3, 2, 1) })).toBeNull();
    // 0.1 + 0.2 is not 0.3 in floating point, but it is 0.3 of a case.
    expect(returnCreditReason({ ...ready, quantities: { beer: "0.3" }, returning: sent(0.3, 0.1, 0.2) })).toBeNull();
    expect(returnCreditReason({ ...ready, quantities: { beer: "0.3" }, returning: sent(0.3, 0.1, 0.19) })).toBe("Still needed: shipped source quantities that add up to 0.3 for Hazy IPA.");
    // Last in form order, and silent while the line's own quantity is wrong.
    expect(returnCreditReason({ ...ready, binMissing: true, quantities: { beer: "3" }, returning: sent(3) }))
      .toBe("Still needed: a return bin and shipped source quantities that add up to 3 for Hazy IPA.");
    expect(returnCreditReason({ ...ready, quantities: { beer: "5" }, returning: sent(5) })).toBe("Still needed: a valid quantity for Hazy IPA.");
  });

  it("prints the reason beside the withheld button and a bad quantity under its field", () => {
    const model = toReturnCreditViewProps({ ...orderReturnCredit, lines: orderReturnCredit.lines.map(line => ({ ...line, qty_returning: -1 })) });
    const markup = html(createElement(ReturnCreditView, { model, blockedReason: "Still needed: a valid quantity for Hazy IPA." }));
    expect(markup).toMatch(/<p id="([^"]+)"[^>]*>Still needed: a valid quantity for Hazy IPA\.<\/p>/);
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*aria-describedby="[^"]+"[^>]*>Return shipment<\/button>/);
    expect(markup).toContain("Enter a quantity from 0 to 4, with at most two decimal places.");
  });
});

it("labels refused-delivery returns separately from accepted beer returns", () => {
  const model = toReturnCreditViewProps({ ...orderReturnCredit, refusedDeliveryId: "delivery-id" });
  expect(model.note).toContain("Refused beer only. Return accepted beer from the invoice.");
});

it("bounds refusal returns by the outstanding quantity without changing shipped facts", () => {
  const model = toReturnCreditViewProps({ ...orderReturnCredit, lines: orderReturnCredit.lines.map(line => ({ ...line, qty_shipped: 4, qty_returnable: 2 })) });
  expect(model.lines[0].shipped).toBe(4);
  expect(model.lines[0].maxReturning).toBe(2);
});
