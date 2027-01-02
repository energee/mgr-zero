import type { KegBalanceSnapshot } from "@/lib/mgr/keg-balance-view";
import type { KegEventOptions, KegEventValue, KegFleetViewModel, KegPoolValue } from "@/lib/mgr/keg-fleet-view";
import type { KegHistorySnapshot } from "@/lib/mgr/keg-history-view";

export const kegFleet: KegFleetViewModel = {
  backHref: "/beer",
  shortages: ["Owned ½ bbl · Warehouse: 2 kegs short · check your other locations, then record Acquired kegs"],
  pools: [{
    key: "kegline",
    title: "Kegline ⅙ bbl",
    detail: "Pay per fill · 76 on hand · deposit $30.00",
    bins: [
      { key: "wh", title: "Kegline ⅙ bbl · Warehouse", detail: "36 on hand · Walk-in", qty: "36" },
      { key: "st", title: "Kegline ⅙ bbl · Storage", detail: "40 on hand · Cold", qty: "40" },
    ],
  }],
  navRows: [
    { key: "report", href: "/kegs/report", title: "Keg report", detail: "utilization and unreturned kegs by age" },
    { key: "history", href: "/kegs/history", title: "Keg event history", detail: "acquired, shipped, returned, lost, found, retired" },
    { key: "ridgeline", href: "/kegs/customers/ridgeline", title: "Customer keg balance", detail: "Ridgeline · 38 out" },
  ],
};

export const kegPoolValue: KegPoolValue = { name: "Kegline ⅙ bbl", kind: "pay_per_fill", vendorId: "kegline", perFill: "4.50", deposit: "30.00", active: true };
export const kegPoolVendors = [{ value: "kegline", label: "Kegline Leasing" }];
export const kegEventValue: KegEventValue = { poolId: "kegline", kegSize: "sixth_bbl", reason: "returned", locationId: "wh", binId: "walk-in", customerId: "ridgeline", qty: "4", note: "" };
export const kegEventOptions: KegEventOptions = {
  pools: [{ value: "kegline", label: "Kegline ⅙ bbl" }],
  locations: [{ value: "wh", label: "Warehouse" }],
  bins: [{ value: "walk-in", label: "Walk-in" }],
  customers: [{ value: "ridgeline", label: "Ridgeline Tap Room" }, { value: "als", label: "Al’s Bar" }],
  onHand: 38,
};

export const kegBalanceRidgeline: KegBalanceSnapshot = {
  customer: "Ridgeline Tap Room",
  kegs: "38 kegs",
  deposits: "$1,110 deposits held",
  rows: [
    { key: "half", title: "Owned ½ bbl", detail: "34 out · $30 deposit each", trailing: "$1,020", verb: "Record return" },
    { key: "sixth", title: "Owned ⅙ bbl", detail: "4 out · 3 on deposit", trailing: "$90", warning: true, verb: "Record return" },
    { key: "over", title: "Over 90 days", detail: "9 kegs · oldest shipped May 12, 2026", trailing: "", verb: "Review history", warning: true },
  ],
};

export const kegHistoryLedger: KegHistorySnapshot = {
  pool: "all",
  poolOptions: [{ value: "all", label: "All pools" }, { value: "owned-half", label: "Owned ½ bbl" }, { value: "owned-sixth", label: "Owned ⅙ bbl" }],
  customer: "all",
  customerOptions: [{ value: "all", label: "All customers" }, { value: "ridgeline", label: "Ridgeline Tap Room" }, { value: "als", label: "Al’s Bar" }],
  rows: [
    { key: "r1", title: "Returned · Ridgeline", detail: "Sep 3, 2026 · 4 × Owned ½ bbl", ok: true },
    { key: "r2", title: "Lost · Al’s Bar", detail: "Sep 1, 2026 · 1 × Owned ½ bbl", warning: true },
    { key: "r3", title: "Found · Al’s Bar", detail: "Aug 30, 2026 · 1 × Owned ½ bbl" },
    { key: "r4", title: "Acquired", detail: "Aug 28, 2026 · 12 × Owned ⅙ bbl" },
    { key: "r5", title: "Retired", detail: "Aug 22, 2026 · 2 × Owned ½ bbl" },
  ],
};
