// app/(app)/work/work-list.tsx — full-list destinations and the separate queue.
// Only an explicit queue filter is remembered per browser under mgr-work-filter.
"use client";

import type { ReactNode } from "react";
import { WorkView } from "@/components/mgr/views/work";
import { WORK_FILTER_CHIPS as CHIPS, WORK_HREFS, workFromQuery, type WorkClock } from "@/lib/mgr/work-view";
import { useRememberedChoice } from "@/lib/mgr/remembered-choice";
import type { WorkKind, WorkRow } from "@/lib/commands/landings";

export function WorkList({ rows, defaults, clock, createAction, chips }: { rows: WorkRow[]; defaults: WorkKind[]; clock: WorkClock; createAction: ReactNode; chips: string[] }) {
  // The server renders "all"; the browser's remembered chip takes over after hydration.
  // A role may open a list, such as Packaging, whose rows never reach its queue; that is no filter.
  const filters = CHIPS.filter(name => chips.includes(name) && (name === "all" || defaults.includes(name)));
  const [chip, pick] = useRememberedChoice<string>("mgr-work-filter", filters, "all");
  const workHrefs = Object.fromEntries(Object.entries(WORK_HREFS).filter(([name]) => chips.includes(name)));
  return <WorkView model={{ ...workFromQuery(rows, defaults, clock), workChips: filters, workHrefs }} chip={chip} onChip={pick} createAction={createAction} />;
}
