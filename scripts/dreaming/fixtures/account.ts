// A prepaid voucher has one fixed face value across both channels. No overdraft or top-up.
// Redemptions hold the voucher lock, use positive whole cents up to 100000 and commit on approval.
export type Voucher = { face: number; online: number; counter: number };
export function balance(voucher: Voucher) {
  return voucher.face - voucher.online - voucher.counter;
}
