// app/(app)/settings/fractional-quantities-form.tsx — the Admin switch that lets
// orders take fractions of a case. Flipping it saves.
"use client";

import { E } from "@/components/mgr/e";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { useCommandAction } from "@/lib/commands/use-command-form";

export function FractionalQuantitiesForm({ current }: { current: boolean }) {
  const { busy, error, run } = useCommandAction();
  return <div>
    {E.row("Allow fractional quantities",
      "Orders, picks and shipments can use part of a case, such as 2.5. Kegs are always whole.",
      E.sw(current, "Allow fractional quantities", enabled => { void run("set_fractional_order_quantities", { enabled }); }, busy))}
    <CommandFormMessage error={error} />
  </div>;
}
