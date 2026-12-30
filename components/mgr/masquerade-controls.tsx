"use client";

import { useEffect, type ComponentProps } from "react";
import { useFormStatus } from "react-dom";
import { endMasquerade } from "@/app/(auth)/masquerade/actions";
import { SubmitButton } from "@/components/mgr/submit-button";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

export function MasqueradeSubmit(props: Omit<ComponentProps<typeof SubmitButton>, "submitting">) {
  const { pending } = useFormStatus();
  return <SubmitButton {...props} submitting={pending} aria-busy={pending} />;
}

export function MasqueradeBanner({ email, scope, expiresAt }: {
  email: string;
  scope: string;
  expiresAt: string;
}) {
  useEffect(() => {
    const expiry = Date.parse(expiresAt);
    function leaveExpiredSession() {
      // A fresh document drops identity-scoped client caches without ending a newer session in another tab.
      if (Date.now() >= expiry) window.location.replace("/masquerade");
    }
    const timeout = window.setTimeout(leaveExpiredSession, Math.max(0, expiry - Date.now()));
    window.addEventListener("focus", leaveExpiredSession);
    window.addEventListener("pageshow", leaveExpiredSession);
    document.addEventListener("visibilitychange", leaveExpiredSession);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("focus", leaveExpiredSession);
      window.removeEventListener("pageshow", leaveExpiredSession);
      document.removeEventListener("visibilitychange", leaveExpiredSession);
    };
  }, [expiresAt]);

  return (
    <div className="shrink-0 p-2 print:hidden">
      <Alert variant="destructive" className="border-2">
        <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <AlertTitle className="break-words">Switch user · Acting as {email}</AlertTitle>
            <AlertDescription className="break-words">
              {scope} · Ends at <time dateTime={expiresAt}>{new Date(expiresAt).toISOString().slice(11, 16)} UTC</time>
            </AlertDescription>
          </div>
          <form action={endMasquerade} className="shrink-0">
            <MasqueradeSubmit label="Exit switch user" busy="Exiting…" variant="destructive" className="w-full sm:w-auto" />
          </form>
        </div>
      </Alert>
    </div>
  );
}
