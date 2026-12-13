import "server-only";
import { cache } from "react";
import { buildContext } from "@/lib/commands/context";
import type { TodayItem } from "@/lib/commands/today";
import { runPageQuery } from "./page-query";

/** The vessel and its reading sheet share Today's exact due rule and one request-scoped read. */
export const getReadingOverdueSince = cache(async function getReadingOverdueSince(breweryId: string, occupancyId: string): Promise<string | null> {
  const ctx = await buildContext(breweryId);
  const items = await runPageQuery("get_today", {}, ctx) as TodayItem[];
  return items.find(item => item.reason === "fermentation_reading_overdue" && item.subjectId === occupancyId)?.dueAt ?? null;
});
