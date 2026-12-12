// components/mgr/views/not-found.tsx — Not found: what happened and one way back,
// drawn as a button like No access's.
import { E } from "@/components/mgr/e";

export function NotFoundView({ message, backLabel, backHref = "#", backTo }: {
  message: string;
  backLabel: string;
  backHref?: string;
  backTo?: string;
}) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      <h1 className="text-xl font-semibold">Not found</h1>
      <p className="text-muted-foreground">{message}</p>
      {E.btn(backLabel, "p", backHref, undefined, { "data-to": backTo })}
    </div>
  );
}
