// tests/po-email.test.ts — the purchase order written out as a prefilled email
// (lib/mgr/po-email.ts), and the Email link or no-email note an order's page shows.
import { describe, expect, it } from "vitest";
import { draftEmail, LABEL_ART_NOTE, NO_VENDOR_EMAIL, poEmailBody, poEmailHref, type PoEmail } from "@/lib/mgr/po-email";

const po: PoEmail = { poNumber: "PO-0007", vendorEmail: "orders@maltster.example", expectedOn: "2026-12-23", lines: [{ name: "Briess Pilsen", qty: 163, unit: "each", packName: "bag" }] };

/** The body a mail program reads from the link, with its CRLF line breaks back to "\n". */
const bodyOf = (href: string) => new URL(href).searchParams.get("body")?.replace(/\r\n/g, "\n");

describe("poEmailBody", () => {
  it("writes the order number, the day it is needed and each line", () => {
    expect(poEmailBody(po)).toBe("Purchase Order PO-0007\n\nNeeded by: December 23, 2026\n\nItems:\n\nBriess Pilsen x 163 bags");
  });

  it("leaves out the Needed by paragraph when the order has no expected date", () => {
    expect(poEmailBody({ ...po, expectedOn: null })).toBe("Purchase Order PO-0007\n\nItems:\n\nBriess Pilsen x 163 bags");
  });

  it("names packs only for a material bought each, keeps one singular, and leaves units of measure as they are", () => {
    expect(poEmailBody({ ...po, expectedOn: null, lines: [
      { name: "Pale malt", qty: 1200, unit: "each", packName: "bag" }, { name: "Yeast", qty: 1, unit: "each", packName: "pitch" },
      { name: "Lactose", qty: 2, unit: "each", packName: "box" }, { name: "Citra", qty: 44, unit: "lb", packName: null },
      { name: "Bagged oats", qty: 44, unit: "lb", packName: "bag" }, { name: "Whirlfloc", qty: 3, unit: "each", packName: null },
    ] })).toBe("Purchase Order PO-0007\n\nItems:\n\nPale malt x 1,200 bags\nYeast x 1 pitch\nLactose x 2 boxes\nCitra x 44 lb\nBagged oats x 44 lb\nWhirlfloc x 3 each");
  });

  it("keeps a quantity's four decimals", () => {
    expect(poEmailBody({ ...po, expectedOn: null, lines: [{ name: "Gypsum", qty: 1.2345, unit: "lb" }] })).toBe("Purchase Order PO-0007\n\nItems:\n\nGypsum x 1.2345 lb");
  });
});

describe("poEmailHref", () => {
  const odd: PoEmail = { ...po, lines: [{ name: "Bird #3 & Kōwhai (test)", qty: 2, unit: "each", packName: "bag" }] };

  it("is a mailto link whose subject and body a mail program reads back exactly", () => {
    const href = poEmailHref(odd)!;
    expect(href.startsWith("mailto:orders@maltster.example?")).toBe(true);
    expect(new URL(href).searchParams.get("subject")).toBe("Purchase Order PO-0007");
    expect(bodyOf(href)).toBe(poEmailBody(odd));
  });

  it("encodes everything that would end or split the query, with CRLF line breaks", () => {
    const href = poEmailHref(odd)!;
    expect(href).not.toMatch(/[#\r\n]/);
    expect(href.split("?")[1].split("&").map(part => part.split("=")[0])).toEqual(["subject", "body"]);
    expect(href).toContain("%0D%0A");
    expect(href).toContain("?subject=Purchase%20Order%20PO-0007&body=");
    expect(href).not.toContain("+");
  });

  it("sends one CRLF for a line break already inside a name", () => {
    const href = poEmailHref({ ...po, lines: [{ name: "A\r\nB", qty: 2, unit: "lb" }] })!;
    expect(href).toContain("A%0D%0AB%20x%202%20lb");
  });

  it("keeps the @ of the address and encodes the rest", () => {
    expect(poEmailHref({ ...po, vendorEmail: "orders+po@example.com" })!.startsWith("mailto:orders%2Bpo@example.com?")).toBe(true);
  });

  it("is null when the vendor has no email", () => {
    expect(poEmailHref({ ...po, vendorEmail: null })).toBeNull();
  });
});

describe("a label order's email", () => {
  const label = (name: string, alias: string | null, qty: number) => ({ name: `Label · ${name}`, qty, unit: "each", labelFor: { name, alias } });
  const labels: PoEmail = { ...po, lines: [
    label("Bird #2", "Marsh Wren #2", 3168), label("Harbor IV", null, 3168), label("Double Lantern III", null, 3672), label("Bird #3", null, 3264),
  ] };

  it("writes a PO whose every line is a label in the label wording", () => {
    expect(poEmailBody(labels)).toBe([
      "Label Order Request", "", "Packaging Date: December 23, 2026", "", "Labels Needed:", "",
      "Marsh Wren #2 (Bird #2) x 3,168 labels", "", "Harbor IV x 3,168 labels", "", "Double Lantern III x 3,672 labels", "", "Bird #3 x 3,264 labels",
    ].join("\n"));
  });

  it("keeps the Purchase Order wording when one line is not a label, and names the label line with its beer", () => {
    expect(poEmailBody({ ...po, lines: [label("Bird #3", null, 3264), po.lines[0]] }))
      .toBe("Purchase Order PO-0007\n\nNeeded by: December 23, 2026\n\nItems:\n\nBird #3 label x 3,264 each\nBriess Pilsen x 163 bags");
  });

  it("puts the order number in the subject and reads back exactly", () => {
    const href = poEmailHref({ ...labels, lines: [label("Bird #3", null, 3264)] })!;
    expect(new URL(href).searchParams.get("subject")).toBe("Label Order Request PO-0007");
    expect(bodyOf(href)).toBe("Label Order Request\n\nPackaging Date: December 23, 2026\n\nLabels Needed:\n\nBird #3 x 3,264 labels");
    expect(href).not.toMatch(/[#\r\n]/);
  });

  it("emails individual label counts for packs, but keeps purchase units on mixed POs", () => {
    const material = {
      name: "Label · Lantern", label_for: { name: "Lantern", alias: null },
      purchase_uom: "each", purchase_uom_factor: 1000, pack_name: "box" as const,
    };
    const order = {
      po_no: 7, status: "draft", expected_on: null, vendor: { name: "Harbor", email: "orders@harbor.example" },
      lines: [{ qty_ordered: 4, material }],
    };
    const email = draftEmail(order);
    expect(email && "href" in email && bodyOf(email.href)).toContain("Lantern x 4,000 labels");
    const single = draftEmail({ ...order, lines: [{ qty_ordered: 0.001, material }] });
    expect(single && "href" in single && bodyOf(single.href)).toMatch(/Lantern x 1 label$/);
    const mixed = draftEmail({ ...order, lines: [...order.lines, { qty_ordered: 1, material: { name: "Glue", purchase_uom: "lb", purchase_uom_factor: 1 } }] });
    expect(mixed && "href" in mixed && bodyOf(mixed.href)).toContain("Lantern label x 4 boxes\nGlue x 1 lb");
  });

  it("names the beer the label's brand has now, not the label item's stored name", () => {
    const email = draftEmail({
      po_no: 7, status: "draft", expected_on: "2026-12-23", vendor: { name: "Northside Labels", email: "orders@labels.example" },
      lines: [{ qty_ordered: 3264, material: { name: "Label · Old Bird", purchase_uom: "each", purchase_uom_factor: 1, label_for: { name: "Bird #3", alias: null } } }],
    });
    expect(email && "href" in email && bodyOf(email.href)).toBe("Label Order Request\n\nPackaging Date: December 23, 2026\n\nLabels Needed:\n\nBird #3 x 3,264 labels");
    expect(email).toMatchObject({ label: "Email Northside Labels", after: LABEL_ART_NOTE });
    expect(LABEL_ART_NOTE).toBe("Attach the label art in your mail program and send it, then Mark sent.");
  });

  it("is not the label wording for an order with no lines", () => {
    expect(poEmailBody({ ...po, expectedOn: null, lines: [] })).toBe("Purchase Order PO-0007\n\nItems:");
  });
});

describe("draftEmail", () => {
  const order = {
    po_no: 7, status: "draft", expected_on: "2026-12-23", vendor: { name: "Maltster", email: "orders@maltster.example" },
    lines: [{ qty_ordered: 163, material: { name: "Briess Pilsen", purchase_uom: "each", purchase_uom_factor: 55, pack_name: "bag" as const } }],
  };

  it("links a draft to the vendor's email with the order written out", () => {
    // Not a label order, so no line about label art follows the link.
    expect(draftEmail(order)).toEqual({ label: "Email Maltster", href: poEmailHref(po) });
  });

  it("writes a material bought by weight in its weight, even when it has a pack word", () => {
    const weighed = { ...order, lines: [{ qty_ordered: 44, material: { name: "Bagged oats", purchase_uom: "lb", purchase_uom_factor: 1, pack_name: "bag" as const } }] };
    const email = draftEmail(weighed);
    expect(email && "href" in email && bodyOf(email.href)).toBe("Purchase Order PO-0007\n\nNeeded by: December 23, 2026\n\nItems:\n\nBagged oats x 44 lb");
  });

  it("says to add an address when the vendor has no email", () => {
    expect(draftEmail({ ...order, vendor: { name: "Maltster", email: null } })).toEqual({ note: NO_VENDOR_EMAIL });
    expect(NO_VENDOR_EMAIL).toBe("Add an email address on the vendor to email this order.");
  });

  it("keeps the same link after Mark sent, which emails nothing, until nothing more is due", () => {
    for (const status of ["sent", "partially_received"]) expect(draftEmail({ ...order, status }), status).toEqual(draftEmail(order));
    // A cancelled order has its own status; one closed short reads as received.
    for (const status of ["received", "cancelled"]) expect(draftEmail({ ...order, status }), status).toBeUndefined();
  });

  it("keeps a draft's advice on the draft: the missing address, and the label art line that ends in Mark sent", () => {
    expect(draftEmail({ ...order, status: "sent", vendor: { name: "Maltster", email: null } })).toBeUndefined();
    const labels = { ...order, lines: [{ qty_ordered: 4, material: { name: "Label", purchase_uom: "each", purchase_uom_factor: 1, label_for: { name: "Lantern", alias: null } } }] };
    const { after, ...link } = draftEmail(labels) as { label: string; href: string; after?: string };
    expect(after).toBe(LABEL_ART_NOTE);
    expect(draftEmail({ ...labels, status: "sent" })).toEqual(link);
  });
});
