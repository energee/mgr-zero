import { numberNotationError, PG_INT_MAX } from "@/lib/mgr/quantity-input";
// lib/mgr/vendor-view.ts — view-model for Vendor (inventory sheet).
import { emailError } from "./email";
import { phoneError } from "./phone";
import { submitReason } from "./submit-reason";

export type VendorViewModel = {
  name: string;
  email: string;
  phone: string;
  terms: string;
  termsOptions: string[];
  leadDays: string;
  /** Null until the vendor has been saved. */
  active: boolean | null;
};

export function vendorFieldErrors(fields: Pick<VendorViewModel, "email" | "leadDays" | "phone">): { email?: string; phone?: string; leadDays?: string } {
  const email = fields.email === "" ? undefined : emailError(fields.email);
  const phone = phoneError(fields.phone);
  const days = Number(fields.leadDays);
  const notation = numberNotationError(fields.leadDays);
  let leadDays: string | undefined;
  if (notation) leadDays = notation;
  else if (fields.leadDays !== "" && (!Number.isInteger(days) || days < 0)) leadDays = "Enter a whole number of business days, zero or more.";
  else if (days > PG_INT_MAX) leadDays = "Enter a lead time no greater than 2,147,483,647 business days."; // vendors.lead_time_days is int
  return { ...(email && { email }), ...(phone && { phone }), ...(leadDays && { leadDays }) };
}

/** Why Save vendor is withheld (#1485): a blank name, or an optional field
 *  vendorFieldErrors marks. Null when ready. */
export function vendorReason(fields: Pick<VendorViewModel, "name" | "email" | "leadDays" | "phone">): string | null {
  const errors = vendorFieldErrors(fields);
  return submitReason([
    !fields.name.trim() && "a vendor name", errors.email && "a valid email", errors.phone && "a valid phone number",
    errors.leadDays && "a lead time of zero or more whole business days",
  ].filter((need): need is string => Boolean(need)));
}
