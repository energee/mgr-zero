// lib/mgr/page-scroll.ts — where a page stands in the shell's scroll box. Pages scroll inside #main, not in the window,
// and #main stays mounted from page to page. So the browser does not restore it on Back, and Next.js cannot bring a page
// to the top when the page's outermost element is `display: contents`. The shell does both (#2752).
import { useEffect, useLayoutEffect } from "react";

/** Where a page opens: the place saved on its history entry (Back), else the top. Null leaves a `#` target to Next.js. */
export function openingScrollTop(historyState: unknown, hash: string): number | null {
  const saved = (historyState as { pageScrollTop?: unknown } | null)?.pageScrollTop;
  if (typeof saved === "number") return saved;
  return hash ? null : 0;
}

/** Saves the place on the current history entry, so Back returns to it. Call it before leaving the page. */
export function rememberPageScroll() {
  const page = document.getElementById("main");
  if (page) history.replaceState({ ...history.state, pageScrollTop: page.scrollTop }, "");
}

/** Places each page as its path changes, and saves the place whenever a link is followed. A change of filter or an open
 *  sheet changes only the query, so the page stays where it was. */
export function usePageScroll(pathname: string) {
  useLayoutEffect(() => {
    const page = document.getElementById("main");
    const top = openingScrollTop(history.state, location.hash);
    if (page && top !== null) page.scrollTop = top;
  }, [pathname]);
  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (event.target instanceof Element && event.target.closest("a[href]")) rememberPageScroll();
    }
    // On the document: the desktop sidebar's links are outside the scroll box.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
}
