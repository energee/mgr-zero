// app/(app)/work/work-list.tsx — full-list destinations and the separate queue.
// Only an explicit queue filter is remembered per browser under mgr-work-filter.
"use client";

import { useEffect, type ReactNode } from "react";
import { WorkView } from "@/components/mgr/views/work";
import { workFromQuery, type WorkClock } from "@/lib/mgr/work-view";
import { useRememberedChoice } from "@/lib/mgr/remembered-choice";
import type { WorkKind, WorkRow } from "@/lib/commands/landings";

export function WorkList({ rows, defaults, clock, createAction, chips }: { rows: WorkRow[]; defaults: WorkKind[]; clock: WorkClock; createAction: ReactNode; chips: string[] }) {
  // The server renders "all"; the browser's remembered chip takes over after hydration.
  // A role may open a list, such as Packaging, whose rows never reach its queue; that is no filter.
  const model = workFromQuery(rows, defaults, clock, chips);
  const [chip, pick] = useRememberedChoice<string>("mgr-work-filter", model.workChips, "all");
  // Back restores the document, but Work scrolls inside the persistent shell.
  // Keep the position on this history entry, not on subsequent visits to Work.
  useEffect(() => {
    const page = document.getElementById("main")!;
    const top = (history.state as { workScrollTop?: number } | null)?.workScrollTop;
    if (typeof top === "number") page.scrollTop = top;
    function remember(event: MouseEvent) {
      if (event.target instanceof Element && event.target.closest("a[href]")) {
        history.replaceState({ ...history.state, workScrollTop: page.scrollTop }, "");
      }
    }
    // The desktop sidebar lives outside the scrolling page.
    document.addEventListener("click", remember, true);
    return () => document.removeEventListener("click", remember, true);
  }, []);
  return <WorkView model={model} chip={chip} onChip={pick} createAction={createAction} />;
}
