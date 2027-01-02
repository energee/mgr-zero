// lib/mgr/customer-view.ts — view-model for Customer detail (get_customer).
import type { CustomerInvitation } from "@/lib/commands/invites";
import { formatDate } from "@/lib/date-format";
import { money } from "./money";
import { plural } from "./plural";
import { paymentTermLabel, sentenceCase } from "./labels";
import { US_STATE_CODES } from "./enums";
import { submitReason } from "./submit-reason";
import { customerSetupWorkflow } from "./administration-workflow";

/** State is required for US customers and ship-tos and is not supplied for other countries. */
export function customerStateReason(values: Pick<CustomerEditValues, "country" | "state">): string | null {
  return submitReason(values.country !== "US" || US_STATE_CODES.some(state => state === values.state) ? [] : ["a state"]);
}

/** The stored values the shared Customer detail form edits and saves. state is
 *  "" outside the US (the form draws it for a US customer only); alias "" is none.
 *  releaseDelayDays is the Release delay field's text; the create dialog has no
 *  such field and leaves it undefined, so a new customer starts at 0.
 *  releaseSharePct is the Release share field's text, "" for none; the create
 *  dialog leaves it undefined too. */
export type CustomerEditValues = { name: string; alias: string; type: string; country: string; state: string; saleChannelId: string; licenseNumber: string; paymentTerms: string; taxTreatment: string; releaseDelayDays?: string; releaseSharePct?: string };

/** The note under Release share (%). */
export const RELEASE_SHARE_HELP = "The most of each batch's wholesale barrels this customer can pre-order until limits lift. Blank = no typed limit.";

/** Why a typed release share cannot be saved: blank, or above 0 up to 100 with at most two decimals. */
export function releaseShareError(text: string): string | undefined {
  const value = text.trim();
  return value === "" || (/^\d+(\.\d{1,2})?$/.test(value) && Number(value) > 0 && Number(value) <= 100) ? undefined : "Enter a percent above 0 up to 100, or leave it blank.";
}

/** The note under Release delay (days). */
export const RELEASE_DELAY_HELP = "Releases appear for this customer this many days after they open. 0 = right away.";

/** Why a typed release delay cannot be saved: a whole number of days from 0 to 60, as the column allows. */
export function releaseDelayError(text: string): string | undefined {
  return /^\d+$/.test(text.trim()) && Number(text) <= 60 ? undefined : "Enter whole days from 0 to 60.";
}

/** The note under Alias on both customer forms: list_customers (Search
 *  customers) matches it, the list titles "name · alias", and no buyer surface
 *  reads it. Global search matches customer names only. */
export const CUSTOMER_ALIAS_HELP = "Another name staff know this customer by. Search finds it; buyers never see it.";

/** Customer forms reject whitespace-only names; the RPC owns stored normalization. */
export function customerNameError(name: string): string | undefined {
  return name.trim() ? undefined : "Name required";
}

export type CustomerViewModel = {
  backHref?: string;
  name: string;
  state: string | null;
  type: string;
  license: string;
  terms: string;
  channel: string;
  /** Sale channels the edit form offers, by id. */
  channelOptions: { id: string; name: string }[];
  taxTreatment: string;
  /** Stored values seeding the edit form, built from the raw row, not the labels above. */
  editValues: CustomerEditValues;
  shipTos: string;
  /** Why an address must be added before the first order. */
  setupReason?: string;
  /** Buyers with portal access, by email; `key` is the portal user's userId. */
  portalUsers: { key: string; email: string }[];
  /** Buyers invited and not yet in; `key` is the invitation's userId or inviteId. */
  invitations: { key: string; email: string; detail: string; expired: boolean }[];
  kegBalance: string;
  orders: string;
  /** The Open balance line; null hides it (a role that may not read invoices). */
  openBalance: string | null;
};

export type CustomerSnapshot = {
  customer: {
    id: string;
    name: string;
    alias: string | null;
    type: string;
    country: string;
    state: string | null;
    license_no: string | null;
    payment_terms: string | null;
    sale_channel_id: string;
    sale_channels: { name: string } | null;
    tax_treatment?: string | null;
    release_delay_days?: number;
    release_share_pct?: number | null;
  };
  shipTos: { label: string }[];
  /** list_sale_channels rows. */
  channels: { id: string; name: string }[];
  /** list_customer_users rows. */
  portalUsers?: { userId: string; email: string }[];
  /** list_customer_invitations rows, and the brewery's time zone their sent day is read in. */
  invitations?: CustomerInvitation[];
  timeZone?: string;
  kegs?: { out: number; depositCents: number };
  orders?: { open: number; total: number };
  /** unpaidBalance of the customer's unpaid invoices; only Admin and Sales get one. */
  openBalance?: { cents: number | null; invoices: number };
  backHref?: string;
};

/** The record an invitation's Resend and Cancel act on; list_customer_invitations sets exactly one of the two. */
export function invitationKey(invitation: CustomerInvitation): string {
  return (invitation.userId ?? invitation.inviteId)!;
}

/** What an inviter can tell someone who has not joined: whether an email went out, and whether it still works.
 *  A userId means a new sign-in, which was emailed. Customer and Team rows share it. */
export function invitationDetail({ userId, sentAt, expired }: Pick<CustomerInvitation, "userId" | "sentAt" | "expired">, timeZone?: string): string {
  const sent = formatDate(sentAt, timeZone);
  if (expired) return `Invitation expired · sent ${sent}`;
  return userId ? `Invited by email · sent ${sent}` : `Invited ${sent} · accepts after signing in, no email sent`;
}

export function toCustomerViewProps({
  customer,
  shipTos,
  channels,
  portalUsers = [],
  invitations = [],
  timeZone,
  kegs,
  orders,
  openBalance,
  backHref,
}: CustomerSnapshot): CustomerViewModel {
  const tax = customer.tax_treatment ? sentenceCase(customer.tax_treatment) : "Inherit sale channel";
  return {
    backHref,
    name: customer.name,
    state: customer.state,
    type: sentenceCase(customer.type),
    license: customer.license_no ?? "",
    terms: customer.payment_terms ? paymentTermLabel(customer.payment_terms) : "",
    channel: customer.sale_channels?.name ?? "",
    channelOptions: channels,
    taxTreatment: tax,
    editValues: {
      name: customer.name, alias: customer.alias ?? "", type: customer.type, country: customer.country, state: customer.state ?? "", saleChannelId: customer.sale_channel_id,
      licenseNumber: customer.license_no ?? "", paymentTerms: customer.payment_terms ?? "net30", taxTreatment: customer.tax_treatment ?? "",
      releaseDelayDays: String(customer.release_delay_days ?? 0),
      releaseSharePct: customer.release_share_pct == null ? "" : String(Number(customer.release_share_pct)),
    },
    shipTos: shipTos.map((s) => s.label).join(" · ") || "none",
    setupReason: customerSetupWorkflow({ shipTos }).recovery,
    // A new sign-in is on the customer from the moment it is invited, so it is left to the invitations.
    portalUsers: portalUsers.filter((u) => !invitations.some((i) => i.userId === u.userId)).map((u) => ({ key: u.userId, email: u.email })),
    invitations: invitations.map((i) => ({ key: invitationKey(i), email: i.email, detail: invitationDetail(i, timeZone), expired: i.expired })),
    kegBalance: kegs
      ? `${kegs.out} out · ${money(kegs.depositCents)} deposits held`
      : "kegs out and deposits held",
    orders: orders ? `${orders.open} open · ${orders.total} total` : "orders",
    openBalance: openBalance ? openBalanceText(openBalance) : null,
  };
}

/** "$600.00 · 2 unpaid invoices"; an unknown sum reads Unknown, never $0.00. */
function openBalanceText({ cents, invoices }: { cents: number | null; invoices: number }) {
  if (invoices === 0) return "No unpaid invoices";
  return `${cents == null ? "Unknown" : money(cents)} · ${plural(invoices, "unpaid invoice")}`;
}
