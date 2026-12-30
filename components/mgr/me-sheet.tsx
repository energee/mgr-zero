// The header dialog closes on navigation, including links from inside the dialog.
"use client";

import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { logout } from "@/app/(auth)/actions";
import { endMasquerade } from "@/app/(auth)/masquerade/actions";
import { MasqueradeSubmit } from "@/components/mgr/masquerade-controls";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Icon } from "@/components/mgr/icon";
import { guideHrefFor } from "@/lib/mgr/guide-anchors";
import { UserCircleIcon } from "@hugeicons/core-free-icons";

export function MeSheet({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [ownOpen, setOwnOpen] = useState(false);
  // Adjusted during render (React's "derive state from props" pattern), not in an effect.
  const [shownOn, setShownOn] = useState(pathname);
  if (shownOn !== pathname) {
    setShownOn(pathname);
    setOwnOpen(false);
  }
  // Radix's open focus skips links, so it would land on Sign out; start on the title instead.
  const title = useRef<HTMLHeadingElement>(null);
  return (
    <Dialog open={ownOpen} onOpenChange={setOwnOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" aria-label="Me"><Icon icon={UserCircleIcon} />Me</Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[90svh] flex-col sm:max-w-md" onOpenAutoFocus={(e) => { e.preventDefault(); title.current?.focus(); }}>
        <DialogHeader className="shrink-0">
          <DialogTitle ref={title} tabIndex={-1}>Me</DialogTitle>
        </DialogHeader>
        <div className="-mx-4 grid min-h-0 flex-1 gap-4 overflow-y-auto px-4 py-1">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

/** `guide` is the customer guide for this audience. Guide opens the current
 *  page's section of it, as the header "?" does, or its top when the page has none.
 *  The portal's Sign out returns to the portal sign-in page. */
export function MeSheetActions({ guide, canMasquerade = false, masquerading = false }: {
  guide: "/docs/staff-guide" | "/docs/portal-guide";
  canMasquerade?: boolean;
  masquerading?: boolean;
}) {
  const pathname = usePathname();
  return (
    <div className="grid grid-cols-2 gap-2 md:flex md:flex-wrap md:justify-end">
      <Button variant="outline" className="w-full md:w-fit md:self-end" asChild><Link href={guideHrefFor(pathname) ?? guide} target="_blank" rel="noopener noreferrer">Guide<span className="sr-only"> (opens in a new tab)</span></Link></Button>
      {masquerading ? (
        <form action={endMasquerade}>
          <MasqueradeSubmit label="Exit switch user" busy="Exiting…" variant="destructive" className="w-full md:w-fit" />
        </form>
      ) : (
        <>
          {canMasquerade && <Button variant="outline" className="w-full md:w-fit" asChild><Link prefetch={false} href="/masquerade">Switch user</Link></Button>}
          <Button variant="outline" className="w-full md:w-fit md:self-end" asChild><Link href={`/password?next=${encodeURIComponent(pathname)}`}>Change password</Link></Button>
          <form action={logout}>
            {guide === "/docs/portal-guide" && <input type="hidden" name="portal" value="1" />}
            <Button type="submit" variant="destructive" className="w-full md:w-fit md:self-end">Sign out</Button>
          </form>
        </>
      )}
    </div>
  );
}
