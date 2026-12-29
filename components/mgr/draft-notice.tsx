// components/mgr/draft-notice.tsx — says what became of a form's entries kept in the browser tab (New order, Ship, Brew day, Close packaging run).
import type { ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";

/** A note with Start over once entries were restored; an alert when they could not be. */
export function DraftNotice({ onStartOver, children }: { onStartOver?: () => void; children: ReactNode }) {
  return E.info(<>{children} {onStartOver && <Button type="button" variant="ghost" size="sm" onClick={onStartOver}>Start over</Button>}</>, onStartOver ? "note" : "alert");
}
