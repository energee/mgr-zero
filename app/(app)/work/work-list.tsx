// app/(app)/work/work-list.tsx — the Work landing's chip bar and rows. Role
// chips filter rows or link to standalone tasks; only an explicit filter choice
// is remembered per browser under mgr-work-filter.
"use client";

import type { ReactNode } from "react";
import { WorkView } from "@/components/mgr/views/work";
import { WORK_FILTER_CHIPS as CHIPS, WORK_HREFS, workFromQuery, type WorkClock } from "@/lib/mgr/work-view";
import { useRememberedChoice } from "@/lib/mgr/remembered-choice";
import type { WorkKind, WorkRow } from "@/lib/commands/landings";

export function WorkList({ rows, defaults, clock, createAction, chips }: { rows: WorkRow[]; defaults: WorkKind[]; clock: WorkClock; createAction: ReactNode; chips: string[] }) {
  // The server renders "all"; the browser's remembered chip takes over after hydration.
  const [chip, pick] = useRememberedChoice<string>("mgr-work-filter", CHIPS, "all");
  const workHrefs = Object.fromEntries(Object.entries(WORK_HREFS).filter(([name]) => chips.includes(name) && !CHIPS.includes(name)));
  return <WorkView model={{ ...workFromQuery(rows, defaults, clock), workChips: chips.filter(name => CHIPS.includes(name)), workHrefs }} chip={chip} onChip={pick} createAction={createAction} />;
}
