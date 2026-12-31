// #760: destructive and irreversible actions open the shared confirm sheet
// (ConfirmDeleteControl) instead of running their command on one click. A
// static render shows only the sheet trigger (aria-haspopup="dialog"); the
// command lives in onDelete, which runs from the sheet's confirm button.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push() {}, refresh() {} }), usePathname: () => "/" }));
import { SlackBotControls } from "../app/(app)/settings/chat/chat-settings-client";
import { BreweryProvider } from "../lib/brewery-provider";
import { ConfirmDeleteControl } from "../components/mgr/views/confirm-delete";
import { ChatLinkedPeopleView, ChatPersonalPreferencesView } from "../components/mgr/views/chat";
import { ConnectedAgentsView } from "../components/mgr/views/connected-agents";
import { SquareLocationsView } from "../components/mgr/views/pos";
import { linkedChatPeople, personalChatPreferences } from "./fixtures/chat";
import { FileSnapshotForm } from "../components/mgr/views/file-snapshot";
import { PendingInvitationActionsView, TeamMemberView } from "../components/mgr/views/team-controls";
import { DeleteShipToControl } from "../components/mgr/views/delete-ship-to";
import { RevokePortalUserControl } from "../components/mgr/views/revoke-portal-user";
import { DeletePriceGroupControl, PriceGroupView } from "../components/mgr/views/price-group";
import { BinView } from "../components/mgr/views/bin";
import { DeleteChannelControl } from "../components/mgr/views/delete-channel";
import { priceGroupTwo } from "./fixtures/pricing";
import { toPriceGroupViewProps } from "../lib/mgr/price-group-view";
import { binCold } from "./fixtures/locations";
import { toBinViewProps } from "../lib/mgr/bin-view";
import { MonthlyComplianceView } from "../components/mgr/views/monthly-compliance";
import { monthlyComplianceAugust } from "./fixtures/monthly-compliance";
import { toMonthlyComplianceViewProps } from "../lib/mgr/monthly-compliance-view";

const buttons = (html: string) => html.match(/<button[^>]*>.*?<\/button>/g) ?? [];
const DISABLED = /\sdisabled=""/;

describe("ConfirmDeleteControl", () => {
  it("renders only a dialog trigger, so the command waits for the confirm step", () => {
    const onDelete = vi.fn(async () => true);
    const html = renderToStaticMarkup(createElement(ConfirmDeleteControl, { title: "Delete Wholesale", triggerLabel: "Delete", name: "Delete it?", warning: "Refused when in use.", onDelete }));
    const [trigger, ...rest] = buttons(html);
    expect(rest).toEqual([]);
    expect(trigger).toContain('aria-haspopup="dialog"');
    // The visible verb stays short; the accessible name names the row.
    expect(trigger).toContain('aria-label="Delete Wholesale"');
    expect(trigger).toMatch(/>Delete<\/button>$/);
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("keeps customer row removals quiet and names the specific ship-to or invitation", () => {
    for (const [control, name] of [
      [createElement(DeleteShipToControl, { name: "Main St bar" }), "Delete Main St bar"],
      [createElement(PendingInvitationActionsView, { email: "buyer@example.com" }), "Cancel invitation for buyer@example.com"],
      [createElement(RevokePortalUserControl, { name: "buyer@example.com" }), "Remove access for buyer@example.com"],
    ] as const) {
      const html = renderToStaticMarkup(control);
      const trigger = buttons(html).find(button => button.includes(`aria-label="${name}"`));
      expect(trigger).toContain('data-variant="ghost"');
      expect(trigger).toContain('aria-haspopup="dialog"');
      expect(html).not.toContain('data-variant="destructive"');
    }
  });

  it("draws an irreversible tone and holds the trigger closed beside the reason it names (#1122)", () => {
    const html = renderToStaticMarkup(createElement(ConfirmDeleteControl, { title: "Save filed snapshot", tone: "irreversible", reason: "Save is off: Kegs do not balance.", name: "File it?", warning: "Once." }));
    const [trigger] = buttons(html);
    expect(trigger).toContain('data-variant="irreversible"');
    expect(trigger).toMatch(DISABLED);
    const describedBy = trigger?.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(html).toMatch(new RegExp(`<p id="${describedBy}"[^>]*>Save is off: Kegs do not balance\\.</p>`));
  });
});

describe("Save filed snapshot", () => {
  it("uses the shared confirm control", () => {
    const html = renderToStaticMarkup(createElement(MonthlyComplianceView, { model: toMonthlyComplianceViewProps(monthlyComplianceAugust) }));
    const save = buttons(html).find(button => button.includes("Save filed snapshot"));
    expect(save).toContain('aria-haspopup="dialog"');
    expect(save).toContain('data-variant="irreversible"');
    const live = readFileSync("app/(app)/compliance/[period]/file-button.tsx", "utf8");
    expect(live).toMatch(/<FileSnapshotForm\b/);
    expect(live).toMatch(/onFile=\{\(\) => run\("file_compliance_report"/);
    expect(live).not.toMatch(/<Input\b|<Label\b/);
  });

  it("opens while nothing blocks it, and the sheet says MGR does not file with TTB", () => {
    const html = renderToStaticMarkup(createElement(FileSnapshotForm, { reason: null }));
    const [save] = buttons(html);
    expect(save).toContain('aria-haspopup="dialog"');
    expect(save).not.toMatch(DISABLED);
    // The closed sheet renders no body, so the copy is read from the warning prop itself.
    expect(readFileSync("components/mgr/views/file-snapshot.tsx", "utf8")).toMatch(/warning="This does not file with TTB or the state; file there yourself first\./);
  });
});

it("Remove member confirms before revoke_staff", () => {
  const onRemove = vi.fn(async () => true);
  const html = renderToStaticMarkup(createElement(TeamMemberView, { name: "Dave Chen <dave@example.com>", savedRoles: ["brewer"], onRemove }));
  const remove = buttons(html).find(button => button.includes("Remove Dave Chen"));
  expect(remove).toContain('aria-haspopup="dialog"');
  expect(onRemove).not.toHaveBeenCalled();
  expect(readFileSync("app/(app)/settings/team/member-form.tsx", "utf8")).toMatch(/onRemove=\{\(\) => form\.run\("revoke_staff"/);
});

describe("row deletes go through the confirm sheet", () => {
  it("the Price group and Bin views draw confirm triggers, not one-click verbs", () => {
    const group = renderToStaticMarkup(createElement(PriceGroupView, { model: { ...toPriceGroupViewProps(priceGroupTwo), pours: [{ id: "p1", name: "14 oz pour", ounces: "14" }] }, remove: createElement(DeletePriceGroupControl, { group: "Featured" }) }));
    for (const label of ["Remove 14 oz pour", "Delete Featured"]) {
      expect(buttons(group).find(button => button.includes(`aria-label="${label}"`))).toContain('aria-haspopup="dialog"');
    }
    const bin = renderToStaticMarkup(createElement(BinView, { model: toBinViewProps(binCold) }));
    expect(buttons(bin).find(button => button.includes(`aria-label="Remove ${binCold.name}"`))).toContain('aria-haspopup="dialog"');
    const channel = renderToStaticMarkup(createElement(DeleteChannelControl, { name: "Export" }));
    expect(buttons(channel)[0]).toContain('aria-label="Delete Export"');
  });

  it.each([
    ["app/(app)/settings/channels/page.tsx", "delete_sale_channel", /control=\{DeleteChannelControl\} command="delete_sale_channel"/],
    ["app/(portal)/portal/orders/[id]/page.tsx", "portal_discard_draft", /control=\{DiscardDraftControl\} command="portal_discard_draft"/],
    ["app/(app)/pricing/group-form.tsx", "delete_format", /<RemovePourControl[^]*?onDelete=\{\(\) => form\.run\("delete_format"/],
    ["app/(app)/pricing/group-form.tsx", "delete_price_group", /<DeletePriceGroupControl[^]*?onDelete=\{\(\) => form\.run\("delete_price_group"/],
    ["app/(app)/locations/bin-form.tsx", "delete_bin", /<RemoveBinControl[^]*?onDelete=\{\(\) => form\.run\("delete_bin"/],
  ])("%s runs %s only after confirming", (path, command, binding) => {
    const src = readFileSync(path, "utf8");
    expect(src).toMatch(binding);
    expect(src).not.toMatch(new RegExp(`onClick=\\{[^}]*run\\("${command}"`));
  });

  it("names the row on Edit and on a price cell", () => {
    const source = (path: string) => readFileSync(path, "utf8");
    for (const [path, name] of [
      ["locations/bin-form.tsx", "bin.name"], ["settings/channels/channel-form.tsx", "channel.name"], ["vendors/vendor-form.tsx", "vendor.name"],
      ["materials/material-form.tsx", "material.name"], ["kegs/pool-form.tsx", "pool.name"],
    ]) expect(source(`app/(app)/${path}`)).toContain(`editTrigger(${name})`);
    expect(source("app/(app)/customers/ship-to-form.tsx")).toContain("shipTo?.label)");
    expect(source("app/(app)/pricing/barcode-form.tsx")).toContain("editTrigger(`UPC · ${format}`)");
    // The inline price field is named group · format on channel; its visible text is only the amount.
    expect(source("app/(app)/pricing/price-cell-form.tsx")).toMatch(/label=\{`\$\{groupName\} · \$\{formatName\} on \$\{channelName\}`\}/);
    expect(source("components/mgr/views/price-groups.tsx")).toMatch(/<InputGroupInput aria-label=\{label\}/);
    expect(source("components/mgr/command-form.tsx")).toMatch(/aria-label=\{name \? `Edit \$\{name\}`/);
  });
});

it("a server page hands DeleteCommandButton only client-module controls", () => {
  // A function prop from a server component must be a client reference (#760 review).
  for (const file of ["components/mgr/views/delete-channel.tsx", "components/mgr/views/delete-format.tsx", "components/mgr/views/discard-draft.tsx"]) {
    expect(readFileSync(file, "utf8").startsWith('"use client"')).toBe(true);
  }
  expect(readFileSync("app/(app)/settings/channels/page.tsx", "utf8")).toContain('from "@/components/mgr/views/delete-channel"');
});

it("a confirm sheet's trigger shows no stale error before its own attempt", () => {
  const html = renderToStaticMarkup(createElement(ConfirmDeleteControl, { title: "Remove Cold", name: "Remove?", warning: "x", error: "name already exists" }));
  expect(html).not.toContain("name already exists");
  expect(readFileSync("components/mgr/views/confirm-delete.tsx", "utf8")).toContain("error={failed ? error : null}");
});

describe("each connection removal confirms, and says what is lost and how to undo it", () => {
  const confirmTrigger = (html: string, label: string) => buttons(html).find(button => button.includes(`aria-label="${label}"`) || button.includes(`>${label}<`));

  it("retires a Square mapping, unlinks a person's Slack, unlinks one's own and removes an agent only from the sheet", () => {
    const locations = renderToStaticMarkup(createElement(SquareLocationsView, { rows: [{ externalLocationId: "sq", name: "Main bar", mgrLocationId: "taproom" }], locations: [{ id: "taproom", name: "Taproom" }] }));
    expect(confirmTrigger(locations, "Retire mapping for Main bar")).toContain('aria-haspopup="dialog"');
    const people = renderToStaticMarkup(createElement(ChatLinkedPeopleView, { people: linkedChatPeople, timeZone: "UTC" }));
    expect(confirmTrigger(people, "Unlink Avery Stone &lt;avery@example.com&gt;")).toContain('aria-haspopup="dialog"');
    const own = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences: { ...personalChatPreferences, link: { id: "link", external_user_id: "U1" } } }));
    expect(confirmTrigger(own, "Unlink my Slack")).toContain('aria-haspopup="dialog"');
    const agents = renderToStaticMarkup(createElement(ConnectedAgentsView, { agents: [{ clientId: "c1", name: "Claude", connectedOn: "Dec 1" }], remove: vi.fn() }));
    expect(confirmTrigger(agents, "Remove Claude")).toContain('aria-haspopup="dialog"');
  });

  it("offers disconnect only for a previously connected bot if support turns setup off", () => {
    const render = (channel: string | null) => renderToStaticMarkup(createElement(BreweryProvider, { id: "brewery", actorId: "staff" },
      createElement(SlackBotControls, { settings: { channel, repliesEnabled: !!channel, agentEnabled: false, unanswered: [] },
        configured: false, agentConfigured: false, defaultChannel: "", timeZone: "UTC" })));
    expect(render(null)).toContain("Ask MGR support to turn it on.");
    expect(render(null)).not.toMatch(/turn it off|disconnect|Slack channel ID/i);
    const connected = render("C0123456789");
    expect(connected).toContain("Disconnect MGR bot");
    expect(connected).toContain("Bot replies and reactions");
    expect(connected).not.toContain("Save bot channel");
  });

  it("disconnects the MGR bot only from the sheet", () => {
    const settings = { channel: "C0123456789", repliesEnabled: true, agentEnabled: true, unanswered: [] };
    const html = renderToStaticMarkup(createElement(BreweryProvider, { id: "brewery", actorId: "staff" }, createElement(SlackBotControls, { settings, configured: true, agentConfigured: true, defaultChannel: "", timeZone: "UTC" })));
    expect(confirmTrigger(html, "Disconnect MGR bot")).toContain('aria-haspopup="dialog"');
  });

  it("lists the Slack requests Claude did not answer, with a link to each thread", () => {
    const render = (unanswered: { thread: string; askedAt: string }[], repliesEnabled = true) => renderToStaticMarkup(createElement(BreweryProvider, { id: "brewery", actorId: "staff" },
      createElement(SlackBotControls, { settings: { channel: "C0123456789", repliesEnabled, agentEnabled: true, unanswered }, configured: true, agentConfigured: true, defaultChannel: "", timeZone: "America/New_York" })));
    const first = { thread: "1800000000.000001", askedAt: "2026-12-11T20:14:00Z" };
    const html = render([first]);
    expect(html).toContain("Claude did not answer 1 request in the last 7 days. Check Changes to approve first. Then ask again in the thread, or do the work in MGR.");
    expect(html).toContain("Asked Dec 11, 2026, 3:14 PM");
    expect(html).toContain('href="https://slack.com/archives/C0123456789/p1800000000000001"');
    expect(render([])).not.toContain("Claude did not answer");

    // With replies off the bot cannot answer in the thread, so nobody is told to ask there again.
    const off = render([first], false);
    expect(off).toContain("Bot replies are off. 1 request from the last 7 days has no answer. Check Changes to approve first. Then open each thread and do the work in MGR.");
    expect(off).not.toContain("ask again");
    expect(off).toContain('href="https://slack.com/archives/C0123456789/p1800000000000001"');
    expect(render([first, { ...first, thread: "1800000000.000002" }], false)).toContain("2 requests from the last 7 days have no answer.");
    expect(render([], false)).not.toContain("no answer");
  });

  it("deletes a catalog category only from the sheet", () => {
    const source = readFileSync("components/mgr/views/catalog-categories.tsx", "utf8");
    expect(source).toMatch(/<ConfirmDeleteControl title=\{`Delete \$\{name\}`\}[^]*?onDelete=\{\(\) => onDelete\(name\)\}/);
  });
});
