// components/mgr/order-sheet-link.tsx — a live record sheet's two ends: a link
// that opens a record over the current list (an order on Today, Work or Orders;
// a customer on Customers) by adding ?<param>=<id> to its address, and the sheet
// that closes by removing it again (lib/mgr/order-sheet.ts says why the address,
// not a route). A form in the sheet marks itself `data-unsaved` while its fields
// differ from what is saved; closing the sheet then asks Discard changes? first (#2530).
"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { CommandForm, CommandFormFooter } from "@/components/mgr/command-form";
import { RecordSheet } from "@/components/mgr/record-sheet";
import { Button } from "@/components/ui/button";
import { sheetHref } from "@/lib/mgr/order-sheet";
import { rowLinkPrefetch } from "@/lib/mgr/row-link-prefetch";

/** scroll={false}: opening the sheet leaves the list where it was scrolled.
 *  The href names a record, so it is not prefetched: a list of rows would
 *  otherwise request its own page once per row (lib/mgr/row-link-prefetch.ts). */
export function SheetLink({ param, id, className, children }: { param: string; id: string; className?: string; children: React.ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const href = sheetHref(pathname, search.toString(), param, id);
  return <Link href={href} prefetch={rowLinkPrefetch(href)} scroll={false} className={className}>{children}</Link>;
}

/** The mark of the form in the sheet (unsavedMark); undefined when nothing is unsaved. */
const unsaved = () => document.querySelector<HTMLElement>("[data-unsaved]")?.dataset.unsaved;

/** Whether going to `url` closes the sheet of record `id` over unsaved changes. A jump within the sheet keeps the id. */
const losesChanges = (url: string, param: string, id: string | null) => unsaved() !== undefined && new URL(url).searchParams.get(param) !== id;

/** What Discard does: `leave` goes where the user was going. */
type Discard = { leave: () => void };
type SetDiscard = (discard: Discard) => void;

/** Opens Discard changes?. While the change is being saved it does nothing, so the sheet stays open until the answer
 *  comes, as every command form does (use-command-form.ts): Discard could not take back what is already sent. */
function askBefore(leave: () => void, setDiscard: SetDiscard) {
  if (unsaved() !== "saving") setDiscard({ leave });
}

/** Stops the browser's Back (a phone's swipe too) from closing the sheet over unsaved changes, and asks instead. It
 *  listens to the Navigation API because `popstate` comes too late: the router hears it first and closes the sheet. In
 *  a browser without that API, Back closes the sheet without asking, as it always has. Chrome also lets a second Back
 *  through when the page was not touched since the first. */
function useAskBeforeBack(param: string, id: string | null, setDiscard: SetDiscard) {
  useEffect(() => {
    function onNavigate(event: NavigateEvent) {
      if (event.navigationType !== "traverse" || !event.cancelable || !losesChanges(event.destination.url, param, id)) return;
      event.preventDefault();
      const { key } = event.destination;
      askBefore(() => { stop(); window.navigation.traverseTo(key); }, setDiscard);
    }
    const stop = () => window.navigation?.removeEventListener("navigate", onNavigate);
    window.navigation?.addEventListener("navigate", onNavigate);
    return stop;
  }, [param, id, setDiscard]);
}

/** Closing replaces the address, so the list's filters stay and Back does not reopen a closed sheet. */
export function AddressSheet({ param, title, children }: { param: string; title: string; children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const id = search.get(param);
  // Discard changes? is open while this is set.
  const [discard, setDiscard] = useState<Discard | null>(null);
  useAskBeforeBack(param, id, setDiscard);
  const close = () => router.replace(sheetHref(pathname, search.toString(), param, null), { scroll: false });
  const keepEditing = () => setDiscard(null);
  /** The link back to the list at the top of the record closes the sheet too, as does any other that leaves the page. */
  function onLink(event: React.MouseEvent) {
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
    if (!link || link.target || event.metaKey || event.ctrlKey || event.shiftKey || !losesChanges(link.href, param, id)) return;
    event.preventDefault();
    event.stopPropagation();
    askBefore(() => router.push(link.href), setDiscard);
  }
  return <>
    <RecordSheet title={title} onClose={() => { if (unsaved()) askBefore(close, setDiscard); else close(); }}>
      <div className="contents" onClickCapture={onLink}>{children}</div>
    </RecordSheet>
    <CommandForm open={discard !== null} onOpenChange={keepEditing} title="Discard changes?">
      <CommandFormFooter>
        <Button type="button" variant="ghost" onClick={keepEditing}>Keep editing</Button>
        <Button type="button" variant="destructive" onClick={() => { keepEditing(); discard?.leave(); }}>Discard</Button>
      </CommandFormFooter>
    </CommandForm>
  </>;
}
