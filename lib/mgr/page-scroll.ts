// lib/mgr/page-scroll.ts — where a page stands in the shell's scroll box. Pages scroll inside #main, not in the window,
// and #main stays mounted from page to page. So the browser does not restore it on Back, and Next.js cannot bring a page
// to the top when the page's outermost element is `display: contents`. The shell does both (#2752).
import { useEffect, useLayoutEffect, useRef } from "react";

/** Where a page opens: the place saved on its history entry (Back), else the top. Null leaves a `#` target to Next.js. */
export function openingScrollTop(historyState: unknown, hash: string): number | null {
  const saved = (historyState as { pageScrollTop?: unknown } | null)?.pageScrollTop;
  if (typeof saved === "number") return saved;
  return hash ? null : 0;
}

/** Saves the place on the current history entry, so Back returns to it. The shell calls it for every press of a link or
 *  button; call it yourself only before a `router.push` that follows neither, such as Enter on a search result. */
export function rememberPageScroll() {
  const page = document.getElementById("main");
  if (page) history.replaceState({ ...history.state, pageScrollTop: page.scrollTop }, "");
}

/** Whether the browser loaded this document by a reload. It stays true until the next load. */
const isReload = () => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";

/** Places each page as its path changes, and saves the place whenever a link or button is pressed: many buttons open a
 *  page once their save is through. A change of filter or an open sheet changes only the query, so the page stays where
 *  it was. */
export function usePageScroll(pathname: string) {
  const loaded = useRef(false);
  useLayoutEffect(() => {
    // A reload opens at the top, where a form says what it restored, so the place saved by an earlier press goes.
    if (!loaded.current && isReload()) history.replaceState({ ...history.state, pageScrollTop: undefined }, "");
    loaded.current = true;
    const page = document.getElementById("main");
    const top = openingScrollTop(history.state, location.hash);
    if (page && top !== null) page.scrollTop = top;
  }, [pathname]);
  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (event.target instanceof Element && event.target.closest("a[href], button")) rememberPageScroll();
    }
    // On the document: the desktop sidebar's links are outside the scroll box.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
}
