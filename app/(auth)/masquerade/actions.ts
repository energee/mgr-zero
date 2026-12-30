"use server";

import { redirect, RedirectType } from "next/navigation";
import { formAction } from "@/lib/auth/action-failure";
import { beginMasquerade, stopMasquerade } from "@/lib/auth/masquerade";

export const startMasquerade = formAction(async (form: FormData): Promise<void> => {
  const userId = String(form.get("userId") ?? "");
  const breweryId = String(form.get("breweryId") ?? "") || null;
  const customerId = String(form.get("customerId") ?? "") || null;
  if (!await beginMasquerade({ userId, breweryId, customerId })) {
    redirect("/masquerade?error=unavailable", RedirectType.replace);
  }
  if (customerId) redirect("/portal", RedirectType.replace);
  redirect(breweryId ? "/" : "/no-membership", RedirectType.replace);
});

export const endMasquerade = formAction(async (): Promise<void> => {
  await stopMasquerade();
  redirect("/", RedirectType.replace);
});
