// app/(app)/routes/route-run.tsx — the departed route (screen records Driver
// route and Return route): every stop with its delivered time, Resume on the
// next open stop → Confirm delivery, and Return route → return_route once
// every stop has an outcome.
"use client";

import { E } from "@/components/mgr/e";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { plural } from "@/lib/mgr/plural";

export function ReturnRoute({ routeId, open, reason }: { routeId: string; open: number; reason?: string }) {
  const { busy, error, run } = useCommandAction();
  return (
    <div className="flex flex-col gap-2">
      <CommandFormMessage error={error} />
      {E.pin(E.submit("Return route", {
        type: "button", disabled: busy, onClick: () => run("return_route", { routeId }),
        reason: reason ?? (open > 0 ? `${plural(open, "stop")} still open. Return once every stop has an outcome.` : null),
      }))}
    </div>
  );
}
