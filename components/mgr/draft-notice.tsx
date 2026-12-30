// components/mgr/draft-notice.tsx — says what became of a form's entries kept in the browser tab (the lib/mgr/*-draft.ts files).
import { useEffect, useRef, type ReactNode } from "react";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";

/** Brings a message into view when it appears: Back returns to the place the page was left at, which can be far below
 *  the message. Not `whileTyping`: a message that appears under someone's hands must not move the page. */
export function InView({ whileTyping = false, children }: { whileTyping?: boolean; children: ReactNode }) {
  const message = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!whileTyping) message.current?.scrollIntoView({ block: "nearest" }); }, [whileTyping]);
  return <div ref={message}>{children}</div>;
}

/** A note with Start over once entries were restored; an alert when they could not be. */
export function DraftNotice({ onStartOver, whileTyping, children }: { onStartOver?: () => void; whileTyping?: boolean; children: ReactNode }) {
  return <InView whileTyping={whileTyping}>{E.info(<>{children} {onStartOver && <Button type="button" variant="ghost" size="sm" onClick={onStartOver}>Start over</Button>}</>, onStartOver ? "note" : "alert")}</InView>;
}
