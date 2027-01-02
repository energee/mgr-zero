// app/(app)/page.tsx — Today: the role-filtered work list from get_today. The row verb is the action and opens the item's href; an order
// row opens the order sheet (?order=, OrderSheetFromAddress) from anywhere else
// on its line; the role's quick actions (todayActions) sit above the rows. An admin on a
// brewery without both a location and a brand sees the First-run checklist (first-run.tsx) instead.
// Admin and Sales also see a notice when QuickBooks needs reconnecting or invoices wait to be sent there.
// Screens stay fixtures: nothing here imports SCREENS.
import { E } from "@/components/mgr/e";
import { RefreshOnReturn } from "@/components/mgr/refresh-on-return";
import { TodayView } from "@/components/mgr/views/today";
import { getActiveBrewery } from "@/lib/brewery";
import { buildContext } from "@/lib/commands/context";
import { optionalPageQuery, runPageQuery as runCommand } from "@/lib/mgr/page-query";
import type { TodayItem } from "@/lib/commands/today";
import { todayActions, toTodayViewProps } from "@/lib/mgr/today-view";
import "@/lib/commands/all";
import { FirstRunChecklist, type FirstRun } from "./first-run";
import { firstRunNeedsSetup } from "@/lib/mgr/administration-workflow";
import { taproomTodayRows } from "@/lib/mgr/taproom-today";
import type { TapInterval } from "@/lib/mgr/tap-board-state";
import { hasAnyRole, onlyRoles } from "@/lib/mgr/roles";
import type { QboHealth } from "@/lib/mgr/accounting-view";
import type { Ctx } from "@/lib/commands/registry";
import { navTitle } from "@/lib/mgr/nav";
import { plural } from "@/lib/mgr/plural";
import { proposalsNotice, type ProposalNoticeRow } from "@/lib/mgr/proposal-view";
import { ORDER_SHEET_PARAM, sheetId } from "@/lib/mgr/order-sheet";
import { OrderSheetFromAddress } from "./orders/order-sheet";

export const metadata = { title: navTitle("/") };

/** Pushing to QuickBooks is manual, so Today says what waits for the people who push. A failed read leaves the row out. */
async function quickBooksNotice(ctx: Ctx) {
  if (!hasAnyRole(ctx.roles, ["admin", "sales"])) return null;
  const health = await optionalPageQuery<QboHealth>("get_qbo_connection", {}, ctx);
  if (health?.state === "recovery_required") return hasAnyRole(ctx.roles, ["admin"])
    ? E.nav("Reconnect QuickBooks", "Nothing is sent until you reconnect", "w", undefined, "/settings/accounting")
    : E.row("QuickBooks needs reconnecting", "Nothing is sent until an Admin reconnects it", "", "w");
  if (!health?.connected) return null;
  // Counted only for a connected brewery: without QuickBooks every invoice ever written is unsent.
  const unsent = await optionalPageQuery<{ total: number }>("list_invoices", { status: "unsent", page: 1, limit: 1 }, ctx);
  if (!unsent?.total) return null;
  return E.nav(`${plural(unsent.total, "invoice")} not sent to QuickBooks`, "Credit memos included", "", undefined, "/invoices?status=unsent");
}

export default async function TodayPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const brewery = await getActiveBrewery();
  const ctx = await buildContext(brewery.id);
  // Admin reads Today alongside the first-run state, not after it; a new brewery's Today is empty and cheap.
  const [state, adminItems] = brewery.roles.includes("admin")
    ? await Promise.all([runCommand("get_first_run_state", {}, ctx) as Promise<FirstRun>, runCommand("get_today", {}, ctx) as Promise<TodayItem[]>])
    : [null, null];
  if (state && firstRunNeedsSetup(state)) return <FirstRunChecklist brewery={brewery.name} state={state} />;
  const proposalNotice = (proposals: ProposalNoticeRow[]) => {
    const summary = proposalsNotice(proposals);
    return {
      notice: summary && E.nav(summary.title, summary.source, "", undefined, "/proposals"),
      noticeWaiting: summary?.waiting,
    };
  };
  if (onlyRoles(brewery.roles, ["taproom"])) {
    const locations = (await runCommand("list_locations", { use: "taproom" }, ctx)) as { id: string; name: string }[];
    if (locations.length === 0) {
      return (
        <TodayView
          model={toTodayViewProps({ empty: { title: "No taproom location is available" }, emptyVerb: "Taproom stock", rows: [] })}
          emptyAction={E.btn("Taproom stock", "g", "/beer")}
        />
      );
    }
    const [taprooms, proposals] = await Promise.all([
      Promise.all(locations.map(async (location) => {
        const [open, counts, report] = await Promise.all([
          runCommand("list_open_taps", { locationId: location.id }, ctx) as Promise<TapInterval[]>,
          runCommand("list_taproom_counts", { locationId: location.id }, ctx) as Promise<{ counted_on: string; created_at: string }[]>,
          runCommand("get_taproom_variance", { locationId: location.id, weeks: 4 }, ctx) as Promise<{ as_of: string; reason: string | null; rows: { variance_bbl: number | null }[]; periods: { coverage_complete: boolean; reason: string | null }[] }>,
        ]);
        return taproomTodayRows(location, open, counts, report, brewery.timeZone);
      })),
      runCommand("list_agent_proposals", {}, ctx) as Promise<ProposalNoticeRow[]>,
    ]);
    return (
      <>
        <TodayView model={toTodayViewProps({ taproom: taprooms.flat() })} linkRows {...proposalNotice(proposals)} />
        <RefreshOnReturn />
      </>
    );
  }
  const [items, proposals, quickBooks] = await Promise.all([
    adminItems ?? runCommand("get_today", {}, ctx) as Promise<TodayItem[]>,
    runCommand("list_agent_proposals", {}, ctx) as Promise<ProposalNoticeRow[]>,
    quickBooksNotice(ctx),
  ]);
  const sheet = sheetId((await searchParams)[ORDER_SHEET_PARAM]);
  return (
    <>
      <TodayView model={toTodayViewProps({ items, timeZone: brewery.timeZone, roles: brewery.roles, actions: todayActions(brewery.roles) })} linkRows
        {...proposalNotice(proposals)} quickBooks={quickBooks} />
      {sheet ? <OrderSheetFromAddress id={sheet} /> : <RefreshOnReturn />}
    </>
  );
}
