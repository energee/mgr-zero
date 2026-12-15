import "server-only";
import { cache } from "react";
import { buildContext } from "@/lib/commands/context";
import type { TodayItem } from "@/lib/commands/today";
import { runPageQuery } from "./page-query";

/** The vessel and its reading sheet share Today's exact due rule and one request-scoped read. */
export const getReadingOverdueSince = cache(async function getReadingOverdueSince(breweryId: string, occupancyId: string): Promise<string | null> {
  const ctx = await buildContext(breweryId);
  const [reading] = await runPageQuery("get_today", { occupancyId }, ctx) as TodayItem[];
  return reading?.dueAt ?? null;
});
