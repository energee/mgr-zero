// lib/mgr/po-email.ts — a purchase order written out as a prefilled email. MGR
// sends no email and stores no attachments: the draft PO page links to a
// mailto: URL so the owner's own mail program opens with the order filled in,
// and they attach any files there. poEmailBody is the text; poEmailHref the link;
// draftEmail is what a PO's page shows for it (the link, a note, or nothing).
import { PACK_NAMES, type PackName } from "./enums";
import { packNoun } from "./pack-qty";
import { plural } from "./plural";
import { poNo } from "./doc-no";

/** One ordered line. `unit` is singular: the material's pack word ("bag") or its purchase unit ("lb"). */
export type PoEmailLine = { name: string; qty: number; unit: string };
/** `poNumber` is already formatted ("PO-0007"); `expectedOn` is a YYYY-MM-DD day. */
export type PoEmail = { poNumber: string; vendorEmail: string | null; expectedOn: string | null; lines: PoEmailLine[] };

/** "December 23, 2026" for a YYYY-MM-DD day, read in UTC so no time zone moves it. */
const longDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** "1,200 bags", "1 pitch", "2 boxes", "44 lb": a pack word takes its plural; a unit of measure stays as it is. */
function lineQty({ qty, unit }: PoEmailLine) {
  const many = (PACK_NAMES as readonly string[]).includes(unit) ? packNoun(unit as PackName) : unit;
  // plural prints the bare number; the email groups thousands.
  return plural(qty, unit, many).replace(/^\S+/, qty.toLocaleString("en-US"));
}

/** The order as plain text: number, the day it is needed (when set), then one line per item. */
export function poEmailBody(po: PoEmail): string {
  return [
    `Purchase Order ${po.poNumber}`,
    po.expectedOn && `Needed by: ${longDay(po.expectedOn)}`,
    "Items:",
    po.lines.map(line => `${line.name} x ${lineQty(line)}`).join("\n"),
  ].filter(Boolean).join("\n\n");
}

/** A mailto: link to the vendor with the body filled in; null when the vendor has no email. */
export function poEmailHref(po: PoEmail): string | null {
  if (!po.vendorEmail) return null;
  return `mailto:${encodeURIComponent(po.vendorEmail)}?body=${encodeURIComponent(poEmailBody(po))}`;
}

/** The text a draft shows in place of the link when its vendor has no email. */
export const NO_VENDOR_EMAIL = "Add an email address on the vendor to email this order.";

/** What a PO's page offers for emailing it: a link for a draft whose vendor has an email. */
export type DraftEmail = { label: string; href: string } | { note: string };

type DraftPo = {
  po_no: number; status: string; expected_on: string | null; vendor: { name: string; email: string | null } | null;
  lines: { qty_ordered: number; material: { name: string; purchase_uom: string; pack_name?: string | null } | null }[];
};

/** A draft's Email link, or the no-email note; nothing once the order has gone out. */
export function draftEmail(po: DraftPo): DraftEmail | undefined {
  if (po.status !== "draft") return undefined;
  const href = poEmailHref({
    poNumber: poNo(po.po_no), vendorEmail: po.vendor?.email ?? null, expectedOn: po.expected_on,
    lines: po.lines.map(line => ({ name: line.material?.name ?? "line", qty: line.qty_ordered, unit: line.material?.pack_name ?? line.material?.purchase_uom ?? "" })),
  });
  return href ? { label: `Email ${po.vendor?.name ?? "vendor"}`, href } : { note: NO_VENDOR_EMAIL };
}
