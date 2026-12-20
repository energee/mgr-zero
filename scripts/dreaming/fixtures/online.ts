import { balance, type Voucher } from "./account";

// Uses the same voucher record as an in-person purchase. An approved download is final.
export function redeemOnline(voucher: Voucher, cents: number) {
  const available = balance(voucher);
  if (cents > available) return "declined";
  voucher.online += cents;
  return "approved";
}
