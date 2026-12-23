import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { endMasquerade, startMasquerade } from "@/app/(auth)/masquerade/actions";
import { EntrySurface } from "@/components/mgr/entry-surface";
import { MasqueradeSubmit } from "@/components/mgr/masquerade-controls";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { getRequestIdentity } from "@/lib/auth/request-context";
import { searchMasqueradeUsers } from "@/lib/auth/masquerade";
import { hasMasquerade } from "@/lib/auth/masquerade-cookie";
import { staffRolesLabel } from "@/lib/mgr/labels";

export const metadata = { title: "Switch user" };

export default async function MasqueradePage({ searchParams }: {
  searchParams: Promise<{ q?: string | string[]; error?: string | string[] }>;
}) {
  // Recovery must work even when a revoked or expired target can no longer resolve an identity.
  if (await hasMasquerade()) {
    return <EntrySurface>
      <h1 className="text-lg font-semibold">Return to your own account</h1>
      <p className="text-sm text-muted-foreground">Exit switch user before choosing another person. Sessions end after 30 minutes.</p>
      <form action={endMasquerade}>
        <MasqueradeSubmit label="Return to own account" busy="Exiting…" />
      </form>
    </EntrySurface>;
  }

  const identity = await getRequestIdentity();
  if (!identity) redirect("/login");
  if (!identity.canMasquerade) notFound();
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.trim() : "";
  const users = await searchMasqueradeUsers(q);

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-3xl flex-col gap-4 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">Switch user</h1>
        <Button variant="outline" asChild><Link prefetch={false} href="/">Back to MGR</Link></Button>
      </header>
      <p className="text-sm text-muted-foreground">Choose a person and their brewery or customer account. You will use their permissions for up to 30 minutes. Changes are real and attributed to both of you.</p>
      {params.error === "unavailable" && <Alert variant="destructive"><AlertDescription>This person or membership is no longer available. Search again and choose a current membership.</AlertDescription></Alert>}
      <form action="/masquerade" method="get">
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="masquerade-search">Find a person</FieldLabel>
            <div className="flex gap-2">
              <Input id="masquerade-search" name="q" type="search" defaultValue={q} placeholder="Name, email, brewery or account" className="min-w-0" />
              <Button type="submit">Search</Button>
            </div>
          </Field>
        </FieldGroup>
      </form>
      <p className="text-sm text-muted-foreground" role="status">{users.length ? "Showing up to 40 memberships. Narrow your search to find someone else." : "No matching people. Try a different search."}</p>
      {users.length > 0 && <ul className="flex flex-col divide-y rounded-lg border">
        {users.map(user => <li key={`${user.userId}:${user.breweryId ?? ""}:${user.customerId ?? ""}`} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            {user.name && <p className="break-words font-medium">{user.name}</p>}
            <p className="break-words text-sm">{user.email}</p>
            <p className="break-words text-sm text-muted-foreground">{[user.customerName, user.breweryName].filter(Boolean).join(" · ") || "No brewery or customer account"}</p>
            {user.roles.length > 0 && <p className="text-sm text-muted-foreground">{staffRolesLabel(user.roles)}</p>}
          </div>
          <form action={startMasquerade} className="shrink-0">
            <input type="hidden" name="userId" value={user.userId} />
            <input type="hidden" name="breweryId" value={user.breweryId ?? ""} />
            <input type="hidden" name="customerId" value={user.customerId ?? ""} />
            <MasqueradeSubmit label="Switch user" busy="Switching…" className="w-full sm:w-auto" aria-label={`Switch to ${user.email}${user.customerName ? ` at ${user.customerName}` : ""}${user.breweryName ? ` · ${user.breweryName}` : ""}`} />
          </form>
        </li>)}
      </ul>}
    </main>
  );
}
