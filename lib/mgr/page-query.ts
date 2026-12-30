// Staff server pages use the registry's permissions, including for bookmarked
// detail URLs. API callers retain the ordinary CommandError response. Each read
// logs its time (lib/server-timing.ts), since a page cannot send Server-Timing.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { canRun, CommandError, getCommandDefinition, runCommand, type Ctx } from "@/lib/commands/registry";
import { deniedHref } from "./denied";
import { sentenceCase } from "./labels";
import { navTitle } from "./nav";
import { logServerTiming, timeStage, type Stages } from "@/lib/server-timing";

function missingRoles(ctx: Ctx, name: string) {
  if (canRun(ctx, name)) return;
  const roles = getCommandDefinition(name)?.roles;
  return typeof roles === "string" ? [roles] : roles;
}

export function requirePagePermission(ctx: Ctx, name: string, resource?: string) {
  const needs = missingRoles(ctx, name);
  if (needs) redirect(deniedHref(resource ?? sentenceCase(name.replace(/^(get|list)_/, "")), needs));
}

/** The proxy sets x-mgr-path. Use it for the title only, never for the permission:
 *  two reads on the same page can require different roles. */
export async function runPageQuery(name: string, input: unknown, ctx: Ctx, resource?: string) {
  const needs = missingRoles(ctx, name);
  if (needs) {
    const path = (await headers()).get("x-mgr-path")?.split("?")[0];
    redirect(deniedHref(resource ?? (path ? navTitle(path) : "this page"), needs));
  }
  const stages: Stages = {};
  try {
    return await timeStage(stages, name, () => runCommand(name, input, ctx));
  } finally {
    logServerTiming(stages);
  }
}

/** An enrichment read: permission still redirects, but a failed command
 *  leaves the page without that section rather than without the page. */
export async function optionalPageQuery<T>(name: string, input: unknown, ctx: Ctx): Promise<T | undefined> {
  try {
    return await runPageQuery(name, input, ctx) as T;
  } catch (e) {
    if (!(e instanceof CommandError)) throw e;
    console.error(name, e.message);
    return undefined;
  }
}
