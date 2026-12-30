"use client";
// components/mgr/kept-entries.tsx — draws a form whose entries are kept in the browser tab (the lib/mgr/*-draft.ts
// files), and has the page read again before kept entries are restored. Back draws the page from Next.js's cache, so
// the form would otherwise compare them with a copy that misses what someone else saved meanwhile.
import { createContext, use, useLayoutEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { InView } from "@/components/mgr/draft-notice";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { useCommandContext } from "@/lib/brewery-provider";
import { brewDayDraftKey, brewTurnDraftKey } from "@/lib/mgr/brew-day-draft";
import { editDraftKey } from "@/lib/mgr/order-draft";
import { orderLinesDraftKey } from "@/lib/mgr/order-lines-draft";
import { receiveDraftKey } from "@/lib/mgr/receive-draft";
import { recipeDraftKey } from "@/lib/mgr/recipe-draft";
import { shipDraftKey } from "@/lib/mgr/ship-draft";

const DRAFT_KEYS = {
  "edit-draft": editDraftKey, "order-lines": orderLinesDraftKey, ship: shipDraftKey, receive: receiveDraftKey,
  "brew-day": brewDayDraftKey, "brew-turn": brewTurnDraftKey, recipe: recipeDraftKey,
};

const Checked = createContext(true);
/** Whether the page a form is drawn from is current, so entries kept in the tab may be restored over it. */
export const useKeptChecked = () => use(Checked);

/** Whether MGR answers at all. Next.js leaves the page when a refresh fails, and a phone can say it is online on Wi-Fi
 *  that has no internet, so ask for something small first. */
async function answers() {
  try {
    await fetch("/icon.svg", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(10_000) });
    return true;
  } catch { return false; }
}

/** Reads the page again on request. `page` is anything the server gave this page: it is a new object after each read.
 *  "reading" lasts until the new copy is drawn, and "unanswered" until another try. */
export function useFreshPage(page: unknown) {
  const router = useRouter();
  const [asked, setAsked] = useState<{ page: unknown; unanswered: boolean } | null>(null);
  async function read() {
    setAsked({ page, unanswered: false });
    if (await answers()) router.refresh();
    else setAsked({ page, unanswered: true });
  }
  const state = !asked ? "idle" : asked.page !== page ? "fresh" : asked.unanswered ? "unanswered" : "reading";
  return { state, read } as const;
}

/** What a form shows in place of its kept entries until they are checked. The key makes these two messages, so the second
 *  is brought into view too when someone scrolled away while waiting. */
export function UncheckedNotice({ unanswered, onCheckAgain }: { unanswered: boolean; onCheckAgain: () => void }) {
  return <InView key={unanswered ? "unanswered" : "checking"}>{unanswered
    ? E.info(<>What you had entered is still kept in this tab, but it could not be checked because MGR did not answer. <Button type="button" variant="ghost" size="sm" onClick={onCheckAgain}>Check again</Button></>, "alert")
    : E.info("Checking what you had entered against the latest version of this page.")}</InView>;
}

/** Holds the form while kept entries wait for a fresh copy of the page, then draws it again from that copy, and the form
 *  restores or drops them. With nothing kept, the form is ready at once. */
export function KeptEntries({ form, recordId, children }: { form: keyof typeof DRAFT_KEYS; recordId: string; children: ReactNode }) {
  const key = DRAFT_KEYS[form](useCommandContext(), recordId);
  const { state, read } = useFreshPage(children);
  const [nothingKept, setNothingKept] = useState(false);
  const held = state === "reading" || state === "unanswered";
  // Before the first paint, so nobody can save the older copy. Only once: the form keeps its own entries from then on.
  useLayoutEffect(() => {
    function check() {
      let kept = true;
      try { kept = sessionStorage.getItem(key) !== null; } catch { /* The form tries again, and says that they could not be restored. */ }
      if (kept) void read(); else setNothingKept(true);
    }
    check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // With nothing kept, what the form keeps from now on is entered over this copy, and a later refresh may draw it again.
  return <Checked value={state === "fresh" || nothingKept}>
    {held && <UncheckedNotice unanswered={state === "unanswered"} onCheckAgain={() => void read()} />}
    <div key={state === "fresh" ? "fresh" : "opened"} className="contents" inert={held}>{children}</div>
  </Checked>;
}
