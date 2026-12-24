// components/mgr/views/not-found.tsx — Not found: what happened and one way back,
// drawn as a button like No access's.
import { E } from "@/components/mgr/e";

export function NotFoundView({ message, backLabel, backHref = "#" }: {
  message: string;
  backLabel: string;
  backHref?: string;
}) {
  return (
    <div className="flex flex-col gap-2 text-sm">
      {E.hd("Not found")}
      <p className="text-muted-foreground">{message}</p>
      {E.btn(backLabel, "p", backHref)}
    </div>
  );
}
