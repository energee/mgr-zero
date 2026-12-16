// tests/po-email.test.ts — the purchase order written out as a prefilled email
// (lib/mgr/po-email.ts), and the Email link or no-email note a draft PO shows.
import { describe, expect, it } from "vitest";
import { draftEmail, NO_VENDOR_EMAIL, poEmailBody, poEmailHref, type PoEmail } from "@/lib/mgr/po-email";

const po: PoEmail = { poNumber: "PO-0007", vendorEmail: "orders@maltster.example", expectedOn: "2026-12-23", lines: [{ name: "Briess Pilsen", qty: 163, unit: "bag" }] };

describe("poEmailBody", () => {
  it("writes the order number, the day it is needed and each line", () => {
    expect(poEmailBody(po)).toBe("Purchase Order PO-0007\n\nNeeded by: December 23, 2026\n\nItems:\n\nBriess Pilsen x 163 bags");
  });

  it("leaves out the Needed by paragraph when the order has no expected date", () => {
    expect(poEmailBody({ ...po, expectedOn: null })).toBe("Purchase Order PO-0007\n\nItems:\n\nBriess Pilsen x 163 bags");
  });

  it("groups thousands, keeps one unit singular, and pluralizes pack words but not units of measure", () => {
    expect(poEmailBody({ ...po, expectedOn: null, lines: [
      { name: "Pale malt", qty: 1200, unit: "bag" }, { name: "Yeast", qty: 1, unit: "pitch" },
      { name: "Lactose", qty: 2, unit: "box" }, { name: "Citra", qty: 44, unit: "lb" },
    ] })).toBe("Purchase Order PO-0007\n\nItems:\n\nPale malt x 1,200 bags\nYeast x 1 pitch\nLactose x 2 boxes\nCitra x 44 lb");
  });
});

describe("poEmailHref", () => {
  it("is a mailto link to the vendor whose body decodes to the written order", () => {
    const odd: PoEmail = { ...po, lines: [{ name: "Bird #3 & Kōwhai (test)", qty: 2, unit: "bag" }] };
    const href = poEmailHref(odd);
    expect(href?.startsWith(`mailto:${encodeURIComponent("orders@maltster.example")}?`)).toBe(true);
    expect(decodeURIComponent(href!.split("body=")[1])).toBe(poEmailBody(odd));
  });

  it("is null when the vendor has no email", () => {
    expect(poEmailHref({ ...po, vendorEmail: null })).toBeNull();
  });
});

describe("draftEmail", () => {
  const order = {
    po_no: 7, status: "draft", expected_on: "2026-12-23", vendor: { name: "Maltster", email: "orders@maltster.example" },
    lines: [{ qty_ordered: 163, material: { name: "Briess Pilsen", purchase_uom: "each", pack_name: "bag" as const } }],
  };

  it("links a draft to the vendor's email with the order written out", () => {
    expect(draftEmail(order)).toEqual({ label: "Email Maltster", href: poEmailHref(po) });
  });

  it("uses the purchase unit when the material has no pack word", () => {
    const loose = { ...order, lines: [{ qty_ordered: 44, material: { name: "Citra", purchase_uom: "lb", pack_name: null } }] };
    expect(draftEmail(loose)).toEqual({ label: "Email Maltster", href: poEmailHref({ ...po, lines: [{ name: "Citra", qty: 44, unit: "lb" }] }) });
  });

  it("says to add an address when the vendor has no email", () => {
    expect(draftEmail({ ...order, vendor: { name: "Maltster", email: null } })).toEqual({ note: NO_VENDOR_EMAIL });
    expect(NO_VENDOR_EMAIL).toBe("Add an email address on the vendor to email this order.");
  });

  it("offers nothing once the order is no longer a draft", () => {
    expect(draftEmail({ ...order, status: "sent" })).toBeUndefined();
  });
});
