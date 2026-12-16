// lib/mgr/po-email.ts — a purchase order written out as a prefilled email. MGR
// sends no email and stores no attachments: the draft PO page links to a
// mailto: URL so the owner's own mail program opens with the order filled in,
// and they attach any files there. poEmailBody is the text; poEmailHref the link;
// draftEmail is what a PO's page shows for it (the link, a note, or nothing).
import type { PackName } from "./enums";
import { unitWord } from "./pack-qty";
import { poNo } from "./doc-no";
import { receiveMode } from "./receive-po-view";

/** One ordered line: `qty` in the material's purchase unit (`unit`), and the word its pack is sold by, if any. */
export type PoEmailLine = { name: string; qty: number; unit: string; packName?: PackName | null };
/** `poNumber` is already formatted ("PO-0007"); `expectedOn` is a YYYY-MM-DD day. */
export type PoEmail = { poNumber: string; vendorEmail: string | null; expectedOn: string | null; lines: PoEmailLine[] };

/** "December 23, 2026" for a YYYY-MM-DD day, read in UTC so no time zone moves it. */
const longDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** "1,200 bags", "1 pitch", "44 lb", "1.2345 lb": a material bought each reads in its pack word; a unit of measure stays as it is. */
function lineQty({ qty, unit, packName }: PoEmailLine) {
  // unitWord owns when the pack word applies and gives its plural; when it does, one pack reads as the word itself.
  const many = unitWord(unit, packName);
  const one = many !== unit && packName ? packName : unit;
  // Thousands grouped, and all four decimals a quantity can have.
  return `${qty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${qty === 1 ? one : many}`;
}

/** The order's title: the body's first line and the email's subject. */
const heading = (po: PoEmail) => `Purchase Order ${po.poNumber}`;

/** The order as plain text: number, the day it is needed (when set), then one line per item. */
export function poEmailBody(po: PoEmail): string {
  return [
    heading(po),
    po.expectedOn && `Needed by: ${longDay(po.expectedOn)}`,
    "Items:",
    po.lines.map(line => `${line.name} x ${lineQty(line)}`).join("\n"),
  ].filter(Boolean).join("\n\n");
}

/** A mailto: link to `email` with the subject and body filled in. Per RFC 6068
 *  the address keeps its "@" and every line break, even one inside a name, is one CRLF. */
function mailto(po: PoEmail, email: string): string {
  const address = encodeURIComponent(email).replace(/%40/g, "@");
  const body = poEmailBody(po).replace(/\r?\n/g, "\r\n");
  return `mailto:${address}?subject=${encodeURIComponent(heading(po))}&body=${encodeURIComponent(body)}`;
}

/** The order's mailto: link to its vendor; null when the vendor has no email. */
export const poEmailHref = (po: PoEmail): string | null => (po.vendorEmail ? mailto(po, po.vendorEmail) : null);

/** The text a draft shows in place of the link when its vendor has no email. */
export const NO_VENDOR_EMAIL = "Add an email address on the vendor to email this order.";

/** What a PO's page offers for emailing it: a link for a draft whose vendor has an email. */
export type DraftEmail = { label: string; href: string } | { note: string };

type DraftPo = {
  po_no: number; status: string; expected_on: string | null; vendor: { name: string; email: string | null } | null;
  lines: { qty_ordered: number; material: { name: string; purchase_uom: string; pack_name?: PackName | null } | null }[];
};

/** A draft's Email link, or the no-email note; nothing once the order has gone out. */
export function draftEmail(po: DraftPo): DraftEmail | undefined {
  if (receiveMode(po.status) !== "draft") return undefined;
  const vendor = po.vendor;
  if (!vendor?.email) return { note: NO_VENDOR_EMAIL };
  const href = mailto({
    poNumber: poNo(po.po_no), vendorEmail: vendor.email, expectedOn: po.expected_on,
    // A PO line's material is a not-null foreign key in the same brewery; these fallbacks only satisfy the nullable query type.
    lines: po.lines.map(line => ({ name: line.material?.name ?? "line", qty: line.qty_ordered, unit: line.material?.purchase_uom ?? "each", packName: line.material?.pack_name })),
  }, vendor.email);
  return { label: `Email ${vendor.name}`, href };
}
