// app/(app)/routes/route-run.tsx — the departed route (screen records Driver
// route and Return route): every stop with its delivered time, Resume on the
// next open stop → Confirm delivery, and Return route → return_route once
// every stop has an outcome.
"use client";

import { Button } from "@/components/ui/button";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function ReturnRoute({ routeId, open, reason }: { routeId: string; open: number; reason?: string }) {
  const { busy, error, run } = useCommandAction();
  return (
    <div className="flex flex-col gap-2">
      <Button className="w-full md:w-fit" disabled={busy || open > 0 || Boolean(reason)} onClick={() => run("return_route", { routeId })}>Return route</Button>
      {reason ? <p className="text-xs text-muted-foreground">{reason}</p> : open > 0 && <p className="text-xs text-muted-foreground">{open} stop{open === 1 ? "" : "s"} still open. Return once every stop has an outcome.</p>}
      <CommandFormMessage error={error} />
    </div>
  );
}
