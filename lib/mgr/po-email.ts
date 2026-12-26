// lib/mgr/po-email.ts — a purchase order written out as a prefilled email. MGR
// sends no email and stores no attachments: an open PO's page links to a
// mailto: URL so the owner's own mail program opens with the order filled in,
// and they attach any files there. poEmailBody is the text; poEmailHref the link;
// draftEmail is what a PO's page shows for it (the link, a note, or nothing). Mark sent
// only records that the order went out, so the link stays until nothing more is due.
// An order whose every line is a beer's label reads as the "Label Order Request"
// the label vendor is used to; any other order reads as a "Purchase Order".
import type { PackName } from "./enums";
import { labelLineName, labelOrderName, type LabelBrand } from "./labels";
import { fromPacks, unitWord } from "./pack-qty";
import { poNo } from "./doc-no";
import { OPEN_PO_STATUSES } from "./receive-po-view";

/** `qty` counts purchase units. A label-only email needs individual labels instead, `factor` per purchase unit.
 *  `labelFor` is the brand whose label the material is; the line is then named from the brand, not `name`. */
export type PoEmailLine = { name: string; qty: number; unit: string; factor?: number | null; packName?: PackName | null; labelFor?: LabelBrand | null };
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

/** A label order: it has lines, and every one is a beer's label. */
const isLabelOrder = (po: PoEmail) => po.lines.length > 0 && po.lines.every(line => line.labelFor);

/** The email's subject; the body's first line is the same without the number on a label order. */
const subject = (po: PoEmail) => `${isLabelOrder(po) ? "Label Order Request" : "Purchase Order"} ${po.poNumber}`;

/** The order as plain text. A label order: "Label Order Request", the packaging date (its expected day), then one
 *  paragraph per beer, "Marsh Wren #2 (Bird #2) x 3,168 labels". Any other order: its number, the day it is needed,
 *  then one line per item. Either leaves the date out when the order has none. */
export function poEmailBody(po: PoEmail): string {
  if (isLabelOrder(po)) {
    return [
      "Label Order Request",
      po.expectedOn && `Packaging Date: ${longDay(po.expectedOn)}`,
      "Labels Needed:",
      ...po.lines.map(line => {
        const qty = fromPacks(line.qty, 0, line.factor ?? 1);
        return `${labelOrderName(line.labelFor!)} x ${qty.toLocaleString("en-US", { maximumFractionDigits: 4 })} ${qty === 1 ? "label" : "labels"}`;
      }),
    ].filter(Boolean).join("\n\n");
  }
  return [
    subject(po),
    po.expectedOn && `Needed by: ${longDay(po.expectedOn)}`,
    "Items:",
    po.lines.map(line => `${line.labelFor ? labelLineName(line.labelFor) : line.name} x ${lineQty(line)}`).join("\n"),
  ].filter(Boolean).join("\n\n");
}

/** A mailto: link to `email` with the subject and body filled in. Per RFC 6068
 *  the address keeps its "@" and every line break, even one inside a name, is one CRLF. */
function mailto(po: PoEmail, email: string): string {
  const address = encodeURIComponent(email).replace(/%40/g, "@");
  const body = poEmailBody(po).replace(/\r?\n/g, "\r\n");
  return `mailto:${address}?subject=${encodeURIComponent(subject(po))}&body=${encodeURIComponent(body)}`;
}

/** The order's mailto: link to its vendor; null when the vendor has no email. */
export const poEmailHref = (po: PoEmail): string | null => (po.vendorEmail ? mailto(po, po.vendorEmail) : null);

/** The text a draft shows in place of the link when its vendor has no email. */
export const NO_VENDOR_EMAIL = "Add an email address on the vendor to email this order.";

/** The line under a label order's Email button: the art goes in by hand, then the order is marked sent. */
export const LABEL_ART_NOTE = "Attach the label art in your mail program and send it, then Mark sent.";

/** What a PO's page offers for emailing it: a link when its vendor has an email, and on a draft label order
 *  the line that follows it (`after`, LABEL_ART_NOTE); else the note a draft shows. */
export type DraftEmail = { label: string; href: string; after?: string } | { note: string };

type EmailedPo = {
  po_no: number; status: string; expected_on: string | null; vendor: { name: string; email: string | null } | null;
  lines: { qty_ordered: number; material: { name: string; purchase_uom: string; purchase_uom_factor: number | null; pack_name?: PackName | null; label_for?: LabelBrand | null } | null }[];
};

/** The Email link of an open order: a draft, or one sent and not fully received. Only a draft gets advice with it:
 *  the note that its vendor has no email, and the label art line, which ends in Mark sent. */
export function draftEmail(po: EmailedPo): DraftEmail | undefined {
  if (!OPEN_PO_STATUSES.some(status => status === po.status)) return undefined;
  const draft = po.status === "draft";
  const vendor = po.vendor;
  if (!vendor?.email) return draft ? { note: NO_VENDOR_EMAIL } : undefined;
  const email: PoEmail = {
    poNumber: poNo(po.po_no), vendorEmail: vendor.email, expectedOn: po.expected_on,
    // A PO line's material is a not-null foreign key in the same brewery; these fallbacks only satisfy the nullable query type.
    lines: po.lines.map(({ material, qty_ordered }) => ({
      name: material?.name ?? "line", qty: qty_ordered, unit: material?.purchase_uom ?? "each",
      factor: material?.purchase_uom_factor, packName: material?.pack_name, labelFor: material?.label_for,
    })),
  };
  return { label: `Email ${vendor.name}`, href: mailto(email, vendor.email), ...(draft && isLabelOrder(email) && { after: LABEL_ART_NOTE }) };
}
