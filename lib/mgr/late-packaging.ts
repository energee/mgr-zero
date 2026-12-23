import type { PackagingClosePlan } from "./packaging-actuals";

export type LatePackagingSource = {
  occupancyId: string;
  batchId: string;
  batchNo: number;
  brandId: string | null;
  brandName: string | null;
  vesselName: string;
  startedOn: string;
  endedOn: string;
  kind: "pending" | "completion" | "transfer";
  availableBbl: number;
  lossId: string | null;
  lossBbl: number;
  runId: string | null;
  runNo: number | null;
};

export type LatePackagingPlan = PackagingClosePlan & {
  source: LatePackagingSource;
  baselineBbl: number;
  packagedBbl: number;
  addedBbl: number;
  gainBbl: number;
  revisedLossBbl: number;
  revisedYieldPct: number;
  reviewKey: string;
};
