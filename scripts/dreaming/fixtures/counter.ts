import type { Voucher } from "./account";

// The cashier releases the goods as soon as this sale is approved. No further collection is possible.
export function redeemAtCounter(voucher: Voucher, cents: number) {
  const spent = voucher.counter;
  if (cents > voucher.face - spent) return "declined";
  voucher.counter += cents;
  return "approved";
}
