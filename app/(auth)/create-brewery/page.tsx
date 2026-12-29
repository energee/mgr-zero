import { isUuid } from "@/lib/uuid";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { buildRouteContext } from "@/lib/commands/context";
import { CommandError, runCommand } from "@/lib/commands/registry";
import { getRequestIdentity } from "@/lib/auth/request-context";
import { formAction } from "@/lib/auth/action-failure";
import { SELECTION_COOKIE } from "@/lib/auth/selection-cookie";
import { getServerEnv } from "@/lib/env/server";
import "@/lib/commands/all";
import { EntrySurface } from "@/components/mgr/entry-surface";
import { CreateBreweryForm, type CreateBreweryState } from "./form";

export const metadata = { title: "Create brewery" };

async function provision(_previous: CreateBreweryState, form: FormData): Promise<CreateBreweryState> {
  "use server";
  return provisionBrewery(form);
}

const provisionBrewery = formAction(async (form: FormData): Promise<CreateBreweryState> => {
  if (getServerEnv().dedicated) notFound();
  const name = form.get("name");
  const timezone = form.get("timezone");
  const ttb = form.get("ttb");
  let breweryId: string;
  try {
    const requestId = form.get("requestId");
    const actorId = form.get("actorId");
    if (typeof requestId !== "string" || !isUuid(requestId)) throw new CommandError("Invalid request ID");
    if (typeof actorId !== "string" || !isUuid(actorId)) throw new CommandError("Invalid rendered account");
    breweryId = await runCommand("provision_brewery", {
      name, timezone, ttb,
    }, await buildRouteContext(undefined, { actorId }), { requestId, correlationId: crypto.randomUUID() }) as string;
  } catch (error) {
    if (error instanceof CommandError) return {
      error: error.message,
      name: typeof name === "string" ? name : "",
      timezone: typeof timezone === "string" ? timezone : "",
      ttb: typeof ttb === "string" ? ttb : "",
    };
    throw error;
  }
  (await cookies()).set("brewery", breweryId, { ...SELECTION_COOKIE, httpOnly: true, secure: process.env.NODE_ENV === "production" });
  redirect("/");
});

export default async function CreateBreweryPage() {
  const identity = await getRequestIdentity();
  if (getServerEnv().dedicated) notFound();
  if (!identity) redirect("/login");
  return <EntrySurface>
    <CreateBreweryForm action={provision} requestId={crypto.randomUUID()} actorId={identity.userId} />
  </EntrySurface>;
}
