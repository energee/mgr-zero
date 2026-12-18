"use server";

import { redirect, RedirectType } from "next/navigation";
import { beginMasquerade, stopMasquerade } from "@/lib/auth/masquerade";

export async function startMasquerade(form: FormData): Promise<void> {
  const userId = String(form.get("userId") ?? "");
  const breweryId = String(form.get("breweryId") ?? "") || null;
  const customerId = String(form.get("customerId") ?? "") || null;
  if (!await beginMasquerade({ userId, breweryId, customerId })) {
    redirect("/masquerade?error=unavailable", RedirectType.replace);
  }
  if (customerId) redirect("/portal", RedirectType.replace);
  redirect(breweryId ? "/" : "/no-membership", RedirectType.replace);
}

export async function endMasquerade(): Promise<void> {
  await stopMasquerade();
  redirect("/", RedirectType.replace);
}
