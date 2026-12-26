// app/(app)/packaging/late-packaging.tsx — the ended tank stays that can still
// take packages (list_late_packaging_sources), one form each. Packaging shows every
// released tank awaiting counts; a batch page adds its own recoverable losses.
// Draws nothing for a role that cannot record them, or with nothing to record.
import { E } from "@/components/mgr/e";
import { canRun, type Ctx } from "@/lib/commands/registry";
import { runPageQuery } from "@/lib/mgr/page-query";
import type { LatePackagingSource } from "@/lib/mgr/late-packaging";
import type { ScheduleRunData } from "@/lib/mgr/schedule-packaging-run-view";
import "@/lib/commands/all";
import { LatePackagingForm } from "./late-packaging-form";

type Props = {
  ctx: Ctx; batchId?: string;
  brands?: ScheduleRunData["brands"] | null; skus?: ScheduleRunData["skus"];
  locations?: { id: string; name: string }[]; bins?: { id: string; location_id: string; name: string }[];
};

export async function LatePackaging({ ctx, batchId, ...available }: Props) {
  if (!canRun(ctx, "list_late_packaging_sources") || !canRun(ctx, "record_late_packaging")) return null;
  const sources = await runPageQuery("list_late_packaging_sources", { batchId }, ctx) as LatePackagingSource[];
  if (!sources.length) return null;
  const [brands, skus, locations, bins] = await Promise.all([
    available.brands ?? runPageQuery("list_brands", {}, ctx), available.skus ?? runPageQuery("list_skus", {}, ctx),
    available.locations ?? runPageQuery("list_locations", {}, ctx), available.bins ?? runPageQuery("list_bins", {}, ctx),
  ]) as [ScheduleRunData["brands"], ScheduleRunData["skus"], { id: string; name: string }[], { id: string; location_id: string; name: string }[]];
  const awaitingCounts = sources.some(source => source.kind === "pending");
  return <section id={batchId ? undefined : "pending-reconciliation"} aria-label={batchId ? "Late packaging" : "Pending packaging reconciliation"} className="flex min-w-0 flex-col gap-3 scroll-mt-4">
    {E.ttl(batchId ? "Late packaging" : "Pending packaging reconciliation", undefined, E.help(`Record the actual packages from a tank that was already emptied.${awaitingCounts ? " Do this before completing the batch or filing its report." : ""}`, "About late packaging"))}
    {sources.map(source => <LatePackagingForm key={`${source.occupancyId}:${source.lossId ?? "residual"}`} source={source} brands={brands} skus={skus} locations={locations} bins={bins} />)}
  </section>;
}
