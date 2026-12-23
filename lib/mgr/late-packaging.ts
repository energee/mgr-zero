// lib/mgr/late-packaging.ts — shapes of the late packaging reads: a tank stay that
// can still take packages (list_late_packaging_sources) and its reviewed plan
// (get_late_packaging_plan).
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
