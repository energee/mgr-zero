"use client";
// components/mgr/refresh-on-return.tsx — reads the page again when its tab becomes visible, so a list
// left open on a desk or phone does not show old work. No timer: an open tab makes no requests on its own.
// Leave it out while an order sheet is open: changed lines remount the sheet's editor, which drops unsaved edits.
import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function RefreshOnReturn() {
  const router = useRouter();
  useEffect(() => {
    // Offline, a failed refresh makes Next reload the page, which would lose the list on screen.
    const visible = () => { if (document.visibilityState === "visible" && navigator.onLine) router.refresh(); };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [router]);
  return null;
}
