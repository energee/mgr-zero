import { Children, createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { NOTIFICATION_REASON_LABEL } from "../lib/chat/contracts";
import { personalChatPreferences } from "../lib/mgr/fixtures/chat";
import { CHAT_PREVIEW_FIXTURES } from "../lib/chat/preview-fixtures";
import { chatSettingIsSaved, type ChatSettingSave } from "../lib/mgr/chat-save-feedback";
import { ChatDisconnectView, ChatLinkedPeopleView, ChatLinkConsentView, ChatHealthView, ChatSettingsView, ChatPersonalPreferencesView, ChatQuietHoursView, ChatSettingsFieldsView } from "../components/mgr/views/chat";
import { SCREENS } from "../components/mgr/screens";
import { personalQuietHoursReason, breweryQuietHoursReason } from "../lib/chat/quiet-hours";
import { chatConnected, chatRecovery } from "../lib/mgr/fixtures/chat";

it("derives quiet-hours readiness from the saved window and timezone, including reverts", () => {
  const initial = { start: "22:00", end: "06:00", timezone: "America/New_York" };
  expect(personalQuietHoursReason(initial, initial)).toBeTruthy();
  expect(personalQuietHoursReason({ ...initial, end: "07:00" }, initial)).toBeNull();
  expect(personalQuietHoursReason({ ...initial, timezone: "UTC" }, initial)).toBeNull();
  expect(personalQuietHoursReason({ ...initial }, initial)).toBeTruthy();
  expect(breweryQuietHoursReason(initial, initial)).toBeTruthy();
  expect(breweryQuietHoursReason({ ...initial, start: "", end: "" }, initial)).toBeNull();
  expect(breweryQuietHoursReason({ ...initial }, initial)).toBeTruthy();
});

it("names the missing or equal quiet-hours time in the footer, not only under End (#1501)", () => {
  const initial = { start: "22:00", end: "06:00", timezone: "America/New_York" };
  expect(personalQuietHoursReason({ ...initial, end: "22:00" }, initial)).toBe("Still needed: an end time different from the start.");
  expect(personalQuietHoursReason({ ...initial, end: "" }, initial)).toBe("Still needed: an end time.");
  expect(personalQuietHoursReason({ ...initial, start: "" }, initial)).toBe("Still needed: a start time.");
  expect(breweryQuietHoursReason({ start: "22:00", end: "22:00" }, initial)).toBe("Still needed: an end time different from the start.");
});

it("withholds pristine personal quiet hours with an accessible reason", () => {
  const html = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences: personalChatPreferences }));
  const button = html.match(/<button\b[^>]*>Save my quiet hours<\/button>/)?.[0];
  expect(button).toContain('disabled=""');
  const reasonId = /aria-describedby="([^"]+)"/.exec(button!)?.[1];
  expect(reasonId).toBeDefined();
  expect(html).toContain(`<p id="${reasonId}"`);
});

it("guards pristine personal quiet-hours submission even when the form submit event fires", () => {
  const onSaveQuiet = vi.fn();
  let view: ReactElement<{ children: ReactNode }>;
  function Capture() {
    view = ChatPersonalPreferencesView({ preferences: personalChatPreferences, onSaveQuiet });
    return view;
  }
  renderToStaticMarkup(createElement(Capture));
  const form = Children.toArray(view!.props.children).find(child => (child as ReactElement).type === "form") as ReactElement<{ onSubmit: (event: { preventDefault: () => void }) => void }>;
  form.props.onSubmit({ preventDefault: vi.fn() });
  expect(onSaveQuiet).not.toHaveBeenCalled();
});

it("withholds pristine brewery quiet hours in the shared settings fields", () => {
  const html = renderToStaticMarkup(createElement(ChatSettingsFieldsView, {
    installation: chatConnected.installation!, timezone: "America/New_York",
    start: "21:00", end: "06:00", channels: null, channel: "",
  }));
  const button = html.match(/<button\b[^>]*>[^<]*<\/button>/g)?.find(button => button.includes("Save brewery quiet hours"));
  expect(button).toContain('disabled=""');
  const reasonId = /aria-describedby="([^"]+)"/.exec(button!)?.[1];
  expect(reasonId).toBeDefined();
  expect(html).toContain(`<p id="${reasonId}"`);
});

it("guards brewery quiet-hours submits for pristine, invalid, busy and changed drafts", () => {
  const initial = { start: "21:00", end: "06:00" };
  for (const [start, end, busy, expected] of [
    ["21:00", "06:00", false, 0], ["22:00", "", false, 0], ["22:00", "22:00", false, 0],
    ["22:00", "06:00", true, 0], ["22:00", "06:00", false, 1], ["", "", false, 1],
  ] as const) {
    const onSave = vi.fn();
    let form: ReactElement<{ onSubmit: (event: { preventDefault: () => void }) => void }>;
    function Capture() {
      form = ChatQuietHoursView({ start, end, initial, timezone: "UTC", busy, onChange: vi.fn(), onSave });
      return form;
    }
    renderToStaticMarkup(createElement(Capture));
    form!.props.onSubmit({ preventDefault: vi.fn() });
    expect(onSave).toHaveBeenCalledTimes(expected);
  }
});

// #1509 owner decision: Brewery details owns Reading overdue after, because it
// drives Today as well as Slack. Chat shows the value and links there.
it("shows reading cadence read-only on Chat, linked to Brewery details (#1509)", () => {
  const markup = renderToStaticMarkup(SCREENS.find(screen => screen.name === "Chat settings")!.body);
  expect(markup).not.toContain('aria-label="Reading overdue after (hours)"');
  expect(markup).not.toContain("Save reading cadence");
  expect(markup).toContain("Reading overdue after");
  expect(markup).toContain("24 hours · set in Brewery details");
  const live = renderToStaticMarkup(createElement(ChatSettingsView, { health: chatConnected, timezone: "UTC", readingDueHours: 36, backHref: "/settings", fields: null, delivery: null }));
  expect(live).toMatch(/<a[^>]*href="\/settings"[^>]*>[\s\S]*?Reading overdue after[\s\S]*?36 hours · set in Brewery details/);
});

it("preserves personal notification reasons before linking and gates taproom quiet hours", () => {
  const html = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences: { preferences: [{ reason: "pick_due", enabled: true }], quietStart: null, quietEnd: null, timezone: "America/New_York", link: null, installationActive: true, breweryQuietHours: null }, canSetQuietHours: false }));
  expect(html).toContain("Pick due");
  expect(html).toContain("Link MGR account");
  expect(html).not.toContain("Save my quiet hours");
  expect(html).not.toContain("Unlink my Slack");
});

it("announces Saved only after success and preserves saving and error feedback", () => {
  const props = { preferences: personalChatPreferences, saved: true };
  const saved = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, props));
  expect(saved).toMatch(/role="status"[^>]*aria-live="polite"[^>]*>Saved</);
  const initial = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences: personalChatPreferences }));
  expect(initial).not.toContain(">Saved<");
  const pending = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { ...props, busy: true }));
  expect(pending).toContain("Saving…");
  expect(pending).not.toContain(">Saved<");
  const failed = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { ...props, error: "The result is uncertain. Check your saved request." }));
  expect(failed).not.toContain(">Saved<");
  expect(failed).toContain("The result is uncertain. Check your saved request.");
});

it.each([
  [{ name: "set_notification_destination", channel: "private-a" }, { name: "set_notification_destination", channel: "private-b" }],
  [{ name: "set_brewery_quiet_hours", start: "21:00", end: "06:00" }, { name: "set_brewery_quiet_hours", start: "22:00", end: "06:00" }],
  [{ name: "set_personal_quiet_hours", start: "21:00", end: "06:00", timezone: "America/New_York" }, { name: "set_personal_quiet_hours", start: "21:00", end: "06:00", timezone: "America/Chicago" }],
] satisfies [ChatSettingSave, ChatSettingSave][])("confirms only matching saved values for $0.name", (saved, edited) => {
  expect(chatSettingIsSaved(saved, saved)).toBe(true);
  expect(chatSettingIsSaved(saved, edited)).toBe(false);
  expect(chatSettingIsSaved(saved, { ...saved })).toBe(true);
  expect(chatSettingIsSaved(null, saved)).toBe(false);
  const unrelated: ChatSettingSave = saved.name === "set_brewery_quiet_hours"
    ? { name: "set_notification_destination", channel: "private-a" }
    : { name: "set_brewery_quiet_hours", start: "21:00", end: "06:00" };
  expect(chatSettingIsSaved(unrelated, saved)).toBe(false);
});

it("never lets a reminder save confirm an unsaved personal quiet-hours draft", () => {
  const preferences = { ...personalChatPreferences, quietStart: "22:00", quietEnd: "07:00" };
  const reminderSaved = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences, saved: true }));
  expect(reminderSaved).toContain(">Saved<");
  expect(reminderSaved.match(/<form\b[\s\S]*?<\/form>/)?.[0]).not.toContain(">Saved<");

  const savedQuiet: ChatSettingSave = { name: "set_personal_quiet_hours", start: "22:00", end: "07:00", timezone: preferences.timezone };
  const renderQuiet = (quietStart: string, error?: string) => renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences: { ...preferences, quietStart }, savedQuiet, error }));
  expect(renderQuiet("22:00").match(/<form\b[\s\S]*?<\/form>/)?.[0]).toContain(">Saved<");
  expect(renderQuiet("23:00")).not.toContain(">Saved<");
  expect(renderQuiet("22:00", "The result is uncertain.")).not.toContain(">Saved<");
  expect(renderQuiet("22:00")).toContain(">Saved<");
});

it("shares disconnected settings without inventing connection data or allowing unconfigured OAuth", () => {
  const html = renderToStaticMarkup(createElement(ChatSettingsView, { health: { installation: null, queue: {}, lastCallback: null, lastDelivery: null, destinations: [], linkedCount: 0 }, configured: false, timezone: "America/New_York", readingDueHours: 24 }));
  expect(html).toContain("Not connected");
  expect(html).toContain("Connect Slack");
  expect(html).toContain("disabled");
  expect(html).not.toContain("Save operations channel");
  expect(html).not.toContain('href="/');
});

it("distinguishes stopped delivery from incomplete credential cleanup", () => {
  const html = renderToStaticMarkup(createElement(ChatDisconnectView, { cleanupPending: true, busy: true, error: "Cleanup unavailable" }));
  expect(html).toContain("Slack delivery has stopped");
  expect(html).toContain("Retry credential cleanup");
  expect(html).toContain("Cleanup unavailable");
  expect(html).toContain("disabled");
  expect(html).toContain("Stays: MGR work");
});

it("keeps Slack recovery fail-closed and reports actual queue counters", () => {
  const html = renderToStaticMarkup(createElement(ChatHealthView, { health: { ...chatConnected, queue: { queued: 0, retrying: 2 } }, configured: false }));
  expect(html).toContain("2 deliveries");
  const stopped = renderToStaticMarkup(createElement(ChatHealthView, { health: { installation: null, queue: { queued: 0, retrying: 2 }, lastCallback: null, lastDelivery: null, destinations: [], linkedCount: 0 }, configured: false }));
  // Never connected: nothing was stopped, and the button leads to connecting.
  expect(stopped).toContain("Slack is not connected yet");
  expect(stopped).not.toContain("stopped");
  expect(stopped).toContain(">Connect Slack<");
  expect(stopped).not.toContain(">Manage delivery<");
  expect(stopped).toContain("None yet");
  const disabled = renderToStaticMarkup(createElement(ChatHealthView, { health: { ...chatConnected, installation: { ...chatConnected.installation!, state: "disabled" } } }));
  expect(disabled).toContain("Slack delivery is stopped");
  expect(disabled).toContain(">Manage delivery<");
  expect(stopped).not.toContain(">Disable integration<");
  expect(stopped).not.toContain(">Reauthorize Slack<");
});

// #1509 owner decision: raw queue states mean nothing before Slack is connected.
it("hides Health's queue states until Slack is connected (#1509)", () => {
  const queue = { sent: 0, leased: 0, queued: 0, retrying: 0, terminal: 0 };
  const disconnected = renderToStaticMarkup(createElement(ChatHealthView, { health: { installation: null, queue, lastCallback: null, lastDelivery: null, destinations: [], linkedCount: 0 } }));
  expect(disconnected).not.toContain("deliveries");
  expect(disconnected).not.toMatch(/>(sent|leased|queued|retrying|terminal)</);
  const connected = renderToStaticMarkup(createElement(ChatHealthView, { health: { ...chatConnected, queue } }));
  expect(connected).toContain("0 deliveries");
});

it("requires an actual link intent before showing identity consent", () => {
  expect(renderToStaticMarkup(createElement(ChatLinkConsentView, {}))).not.toContain(">Link accounts<");
  const html = renderToStaticMarkup(createElement(ChatLinkConsentView, { intent: { brewery: "Actual brewery", mgrIdentity: "Actual MGR user", slackIdentity: "Actual Slack user", workspace: "Actual workspace", expiresAt: "2026-09-12T12:00:00Z" } }));
  for (const value of ["Actual brewery", "Actual MGR user", "Actual Slack user", "Actual workspace"]) expect(html).toContain(value);
  expect(html).toContain('data-variant="irreversible"');
  expect(html).not.toContain('href="/');
});

it("keeps real linked identities and unlink errors without fixture paths", () => {
  const html = renderToStaticMarkup(createElement(ChatLinkedPeopleView, { people: [{ id: "real-link", name: "Actual user", roles: ["brewer"], slackIdentity: "U123", linkedAt: "2026-09-12T02:00:00Z" }], timeZone: "America/New_York", busy: true, error: "Permission changed" }));
  expect(html).toContain("Slack U123");
  expect(html).toContain("linked Sep 11, 2026");
  expect(html).toContain("Permission changed");
  expect(html).toContain("disabled");
  expect(html).not.toContain('href="/');
});

it("shows every linked staff role rather than selecting a primary role", () => {
  const html = renderToStaticMarkup(createElement(ChatLinkedPeopleView, { people: [{ id: "multi", name: "Multi-role staff", roles: ["sales", "brewer"], slackIdentity: "U456", linkedAt: "2026-10-16" }], timeZone: "America/New_York" }));
  expect(html).toContain("sales, brewer");
  expect(html).toContain("Slack U456");
});

// A server element placed among a client view's siblings reaches the client as
// a lazy Flight chunk, so the view's static-children check cannot mark it and
// React warns "Check the top-level render call using <ChatSettingsView>" (#493).
it("keys every element the chat settings page hands ChatSettingsView", () => {
  const page = readFileSync("app/(app)/settings/chat/page.tsx", "utf8");
  for (const slot of ["connection", "fields", "delivery"]) {
    const element = page.match(new RegExp(`${slot}=\\{[^<]*<(\\w+)([^>]*)>`));
    expect(element, slot).not.toBeNull();
    expect(element![2], `${slot} <${element![1]}>`).toMatch(/\bkey=/);
  }
});

// #1146: staff read sentence-case reasons, the same words Slack's own
// preferences dialog uses, and plain instructions without developer terms.
it("labels each personal reason in plain words with no repeated sublabel", () => {
  const html = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences: personalChatPreferences }));
  for (const { reason } of personalChatPreferences.preferences) {
    expect(html).toContain(`aria-label="${NOTIFICATION_REASON_LABEL[reason]}"`);
    // The raw reason id with spaces ("pick due") must never be drawn as a label.
    const rawReasonText = reason.replaceAll("_", " ");
    expect(html).not.toMatch(new RegExp(`[>"]${rawReasonText}[<"]`));
  }
  expect(html).not.toContain("Personal reminders<");
  expect(html).not.toContain("App Home");
});

// #1208: the link steps wait for the brewery's Slack installation to be
// active, which the preferences query reports, not the server env check.
it("does not send staff to link Slack until the brewery's Slack is connected", () => {
  const unlinked = { ...personalChatPreferences, link: null };
  const available = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences: { ...unlinked, installationActive: true } }));
  expect(available).toContain("Link MGR account");
  const unavailable = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences: { ...unlinked, installationActive: false } }));
  expect(unavailable).not.toContain("Link MGR account");
  expect(unavailable).toContain("Slack isn’t connected for your brewery yet.");
  expect(unavailable).toContain("aria-label=\"Pick due\"");
});

// #1208: staff read the brewery quiet hours they fall back to, whether or not
// their role can set its own.
it("shows the brewery quiet hours read-only to every role", () => {
  const quiet = { ...personalChatPreferences, breweryQuietHours: { start: "22:00:00", end: "07:00:00", timezone: "America/Chicago" } };
  for (const canSetQuietHours of [true, false]) {
    const html = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences: quiet, canSetQuietHours }));
    expect(html).toContain("Brewery quiet hours");
    expect(html).toContain("10:00 PM – 7:00 AM · 9 hours · Central Time (America/Chicago)");
  }
  const off = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences: { ...personalChatPreferences, breweryQuietHours: null } }));
  expect(off).toMatch(/Brewery quiet hours.*Off/);
});

// The "All preview states" picker renders only when NODE_ENV is "development";
// vitest runs with NODE_ENV "test", so this checks what staff see.
it("omits fixture wording and the dev-only state picker from Chat settings", () => {
  const html = renderToStaticMarkup(createElement(ChatSettingsView, { health: chatConnected, timezone: "America/New_York", readingDueHours: 24, previewFixtures: CHAT_PREVIEW_FIXTURES }));
  expect(html).toContain("Sample data");
  expect(html).not.toMatch(/fixture|server setup|All preview states/i);
  expect(html).not.toContain(">Chat notifications<");
});

// #1509 owner decision: the four-tab sample preview waits for a connected Slack.
it("hides the Sample data preview until Slack is connected (#1509)", () => {
  const html = renderToStaticMarkup(createElement(ChatSettingsView, { health: { installation: null, queue: {}, lastCallback: null, lastDelivery: null, destinations: [], linkedCount: 0 }, configured: false, timezone: "America/New_York", readingDueHours: 24, previewFixtures: CHAT_PREVIEW_FIXTURES }));
  expect(html).not.toContain("Sample data");
  expect(html).not.toContain("Preview surfaces");
  expect(html).toContain("Connect Slack");
});

it.each([
  { quietStart: "22:00", quietEnd: null, timezone: "America/New_York", message: "Choose an end time" },
  { quietStart: null, quietEnd: "06:00", timezone: "America/New_York", message: "Choose a start time" },
  { quietStart: "22:00", quietEnd: "22:00", timezone: "America/New_York", message: "End must differ from start" },
  { quietStart: "22:00", quietEnd: "06:00", timezone: "Mars/Phobos", message: "Choose a valid timezone" },
])("explains invalid personal quiet hours: $message", ({ message, ...quiet }) => {
  const html = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences: { ...personalChatPreferences, ...quiet } }));
  expect(html).toContain(message);
  expect(html).toMatch(/<button\b[^>]*\sdisabled=""[^>]*>Save my quiet hours<\/button>/);
  if (quiet.timezone !== "Mars/Phobos") expect(html).toContain('aria-invalid="true"');
});

it.each([
  { quietStart: "22:00", quietEnd: "06:00" },
  { quietStart: null, quietEnd: null },
])("accepts overnight personal quiet hours and following the brewery window but withholds unchanged saves", quiet => {
  const html = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences: { ...personalChatPreferences, ...quiet } }));
  const button = html.match(/<button\b[^>]*>Save my quiet hours<\/button>/)?.[0];
  expect(button).toBeDefined();
  expect(button).toContain('disabled=""');
});

it.each([
  { start: "22:00", end: "", message: "Choose an end time" },
  { start: "", end: "06:00", message: "Choose a start time" },
  { start: "22:00", end: "22:00", message: "End must differ from start" },
])("explains invalid brewery quiet hours: $message", ({ message, ...quiet }) => {
  const html = renderToStaticMarkup(createElement(ChatQuietHoursView, { ...quiet, timezone: "America/New_York" }));
  expect(html).toContain(message);
  expect(html).toMatch(/<button\b[^>]*\sdisabled=""[^>]*>Save brewery quiet hours<\/button>/);
});

it("offers a searchable timezone picker with the saved timezone and busy state", () => {
  const preferences = { ...personalChatPreferences, timezone: "UTC" };
  const html = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences }));
  expect(html).toMatch(/<input[^>]*role="combobox"[^>]*>/);
  expect(html).toContain('value="UTC"');
  // The icon-only button that opens the list needs a name (#1501).
  expect(html).toMatch(/<button\b[^>]*aria-label="Show options"/);
  const busy = renderToStaticMarkup(createElement(ChatPersonalPreferencesView, { preferences, busy: true }));
  expect(busy).toMatch(/<input(?=[^>]*role="combobox")(?=[^>]*disabled)[^>]*>/);
});

it("words the Slack installation state like the other connections, not as the stored value", () => {
  const settings = renderToStaticMarkup(createElement(ChatSettingsView, { health: chatRecovery, timezone: "America/New_York", readingDueHours: 24 }));
  expect(settings).toContain("Needs reauthorization");
  expect(settings).not.toContain("needs reauthorization");
  const health = renderToStaticMarkup(createElement(ChatHealthView, { health: chatRecovery }));
  expect(health).toContain("Needs reauthorization");
  expect(health).not.toContain("needs reauthorization");
});
