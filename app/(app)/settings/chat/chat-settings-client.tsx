// Shared settings controls bind only the existing authorized commands here.
"use client";

import { Fragment, useId, useState } from "react";

import { useRouter } from "next/navigation";
import { useCommandAction } from "@/lib/commands/use-command-form";
import type { ChatHealth, ChatLinkIntent, ChatPreferences, ChatLinkedPerson, SlackBotSettings } from "@/lib/commands/chat";
import { formatDateTime } from "@/lib/date-format";
import { plural } from "@/lib/mgr/plural";
import { slackThreadHref } from "@/lib/mgr/slack-thread";
import type { ChatSettingSave } from "@/lib/mgr/chat-save-feedback";
import { ChatConnectionView, ChatDisableView, ChatDisconnectView, ChatLinkedPeopleView, ChatLinkConsentView, ChatSettingsFieldsView, ChatDeliveryView, ChatPersonalPreferencesView } from "@/components/mgr/views/chat";
import { PosRouteSheet as ChatRouteSheet } from "@/components/mgr/views/pos-controls";
import { E } from "@/components/mgr/e";
import { Button } from "@/components/ui/button";
import { FieldGroup } from "@/components/ui/field";
import { CommandFormMessage } from "@/components/mgr/command-form";
import { ConfirmDeleteControl } from "@/components/mgr/views/confirm-delete";
import { SettingsSaveStatus } from "@/components/mgr/settings-save-status";

export function SlackBotControls({ settings, configured, agentConfigured, defaultChannel, timeZone }: { settings: SlackBotSettings; configured: boolean; agentConfigured: boolean; defaultChannel: string; timeZone: string }) {
  const id = useId();
  const action = useCommandAction();
  const [saved, setSaved] = useState(settings);
  const [channel, setChannel] = useState(settings.channel ?? defaultChannel);
  const connected = saved.channel !== null;
  const unanswered = settings.unanswered.length;
  const validChannel = /^[CG][A-Z0-9]{7,20}(?![\s\S])/.test(channel);
  const save = (next: { connected: boolean; channel: string; repliesEnabled: boolean; agentEnabled: boolean }) =>
    action.run("set_slack_bot_settings", next, data => {
      const settings = data as SlackBotSettings;
      setSaved(settings);
      if (!settings.channel) setChannel(defaultChannel);
    });
  return <section aria-label="MGR channel bot" className="flex flex-col gap-3">
    {E.fld("MGR channel bot", connected ? `Connected · ${saved.channel}` : "Not connected",
      E.help("Separate from the Slack notifications app. Once connected, admin agents can read this channel. No tokens are entered here.", "About the MGR channel bot"))}
    {!configured && !connected && E.note("The MGR channel bot isn’t available for your brewery yet. Ask MGR support to turn it on.")}
    {(configured || connected) && <>
      {!configured && E.note("The MGR channel bot is not configured for this brewery. Connection and channel changes are unavailable; you can still turn it off or disconnect.", "alert")}
      <FieldGroup>
        {E.edit("Slack channel ID", channel, "text", undefined, {
          id: `${id}-channel`, onChange: setChannel, disabled: action.busy || !configured,
          required: true, maxLength: 21, pattern: "[CG][A-Z0-9]{7,20}", autoComplete: "off",
          placeholder: "C0123456789",
          error: channel && !validChannel ? "Enter a channel ID starting with C or G and 7–20 uppercase letters or digits." : undefined,
          note: "Use the channel ID from Slack’s channel details, not its name or URL.",
        })}
      </FieldGroup>
      <div className="flex flex-wrap gap-2">
        {configured && <Button disabled={action.busy || !validChannel || (connected && channel === saved.channel)} onClick={() => save({ connected: true, channel, repliesEnabled: saved.repliesEnabled, agentEnabled: saved.agentEnabled })}>{connected ? "Save bot channel" : "Connect MGR bot"}</Button>}
        {connected && <ConfirmDeleteControl title="Disconnect MGR bot" busy={action.busy} error={action.error} busyLabel="Disconnecting…"
          onDelete={() => save({ connected: false, channel: "", repliesEnabled: false, agentEnabled: false })}
          name={<>Disconnect the MGR bot from <strong>{saved.channel}</strong>? It stops reading the channel and replying, and automatic Claude work is cancelled.</>}
          warning={configured ? "To undo, connect the bot again. Its switches start off, and it will not read messages sent while it was disconnected." : "The bot is not configured for this brewery, so it cannot be connected again here."} />}
      </div>
    </>}
    {settings.channel && unanswered > 0 && <>
      {E.note(saved.repliesEnabled
        ? `Claude did not answer ${plural(unanswered, "request")} in the last 7 days. Check Changes to approve first. Then ask again in the thread, or do the work in MGR.`
        : `Bot replies are off. ${plural(unanswered, "request")} from the last 7 days ${unanswered === 1 ? "has" : "have"} no answer. Check Changes to approve first. Then open each thread and do the work in MGR.`, "alert")}
      {settings.unanswered.map(({ thread, askedAt }) => <Fragment key={thread}>
        {E.row(`Asked ${formatDateTime(askedAt, timeZone)}`, <a href={slackThreadHref(settings.channel!, thread)} target="_blank" rel="noopener noreferrer" className="underline">View Slack thread</a>)}
      </Fragment>)}
    </>}
    {connected && <>
      {E.row("Bot replies and reactions", "When off, agents can still read messages.", E.sw(saved.repliesEnabled, "Bot replies and reactions", repliesEnabled => save({ connected: true, channel: saved.channel!, repliesEnabled, agentEnabled: saved.agentEnabled }), action.busy || (!configured && !saved.repliesEnabled)))}
      {E.row("Automatic Claude agent", "Send messages to Claude after 10 seconds of quiet.", E.sw(saved.agentEnabled, "Automatic Claude agent", agentEnabled => save({ connected: true, channel: saved.channel!, repliesEnabled: saved.repliesEnabled, agentEnabled }), action.busy || (!agentConfigured && !saved.agentEnabled)))}
      {agentConfigured ? E.info("Claude can propose changes. You approve them in MGR. Turn this off to stop automatic work.") : E.note("Automatic Claude processing is not configured.", "alert")}
    </>}
    <SettingsSaveStatus busy={action.busy} saved={action.succeeded === "set_slack_bot_settings"} error={action.error} />
    <CommandFormMessage error={action.error} />
  </section>;
}

export function ChatConnectionAction({ installationId, configured }: { installationId?: string; configured: boolean }) {
  const action = useCommandAction();
  return <ChatConnectionView configured={configured} reauthorize={Boolean(installationId)} busy={action.busy} error={action.error} onConnect={() => void action.run(installationId ? "begin_chat_reauthorization" : "begin_chat_installation",
      installationId ? { installationId } : {}, data => { location.assign((data as { authorizeUrl: string }).authorizeUrl); })} />;
}

/** `channels` and `channel` are what the page read: the eligible private
 *  channels (null when they could not load) and the saved operations channel.
 *  Picking a channel saves it at once and puts the old one back if the save fails (#1509). */
export function ChatSettingsControls({ installation, timezone, configured, channels: loaded, channel: savedChannel }: { installation: NonNullable<ChatHealth["installation"]>; timezone: string; configured: boolean; channels: { id: string; name: string }[] | null; channel: string }) {
  const action = useCommandAction();
  const [channels, setChannels] = useState(loaded);
  const [channel, setChannel] = useState(savedChannel);
  const [start, setStart] = useState(installation.quietStart?.slice(0, 5) ?? "");
  const [end, setEnd] = useState(installation.quietEnd?.slice(0, 5) ?? "");
  const [saved, setSaved] = useState<ChatSettingSave | null>(null);
  return <ChatSettingsFieldsView installation={installation} timezone={timezone} start={start} end={end} channels={channels} channel={channel} configured={configured} busy={action.busy} saved={action.succeeded === saved?.name ? saved : null} error={action.error}
    onLoadChannels={() => void action.run("list_chat_channels", { installationId: installation.id }, data => setChannels(data as { id: string; name: string }[]), { durable: false })}
    onChannel={next => {
      if (action.busy || next === channel) return;
      setChannel(next);
      void action.run("set_notification_destination", { installationId: installation.id, externalDestinationId: next }, () => setSaved({ name: "set_notification_destination", channel: next }))
        .then(ok => { if (!ok) setChannel(channel); });
    }}
    onQuietChange={(start, end) => { setStart(start); setEnd(end); }}
    onSaveQuiet={(start, end) => void action.run("set_brewery_quiet_hours", { installationId: installation.id, start: start || null, end: end || null }, () => setSaved({ name: "set_brewery_quiet_hours", start, end }))}
    delivery={null}
  />;
}

export function ChatPersonalPreferences({ preferences, canSetQuietHours = true, back, backHref }: { preferences: ChatPreferences; canSetQuietHours?: boolean; back: string; backHref: string }) {
  const action = useCommandAction();
  const [savedQuiet, setSavedQuiet] = useState<ChatSettingSave | null>(null);
  return <ChatPersonalPreferencesView preferences={preferences} canSetQuietHours={canSetQuietHours} back={back} backHref={backHref} busy={action.busy} saved={action.succeeded === "set_notification_preference" || action.succeeded === "set_notification_destination"} savedQuiet={action.succeeded === savedQuiet?.name ? savedQuiet : null} error={action.error}
    onUnlink={linkId => action.run("unlink_chat_user", { linkId }, undefined, { target: linkId })}
    onPreference={(reason, enabled) => void action.run("set_notification_preference", { reason, enabled }, undefined, { target: reason })}
    onDestination={(reason, personalDestinationId) => void action.run("set_notification_destination", { reason, personalDestinationId }, undefined, { target: reason })}
    onSaveQuiet={(start, end, timezone) => void action.run("set_personal_quiet_hours", { start: start || null, end: end || null, timezone }, () => setSavedQuiet({ name: "set_personal_quiet_hours", start, end, timezone }))}
  />;
}

export function ChatLinkConsent({ proof, intent }: { proof: string; intent: ChatLinkIntent }) {
  const action = useCommandAction(), router = useRouter();
  return <ChatLinkConsentView intent={intent} backHref="/settings/chat/preferences" busy={action.busy} error={action.error} onLink={() => void action.run("consume_chat_link_proof", { proof }, () => router.push("/settings/chat/preferences?linked=1"), { durable: false })} />;
}

export function ChatDisconnect({ installationId, cleanupPending = false }: { installationId: string; cleanupPending?: boolean }) {
  const action = useCommandAction(), router = useRouter();
  const [pending, setPending] = useState(cleanupPending);
  return <ChatRouteSheet title="Disconnect Slack" backHref="/settings/chat" busy={action.busy}><ChatDisconnectView cleanupPending={pending} busy={action.busy} error={action.error} onDisconnect={() => void action.run("disconnect_chat_installation", { installationId }, (data) => {
      if ((data as { credentialDeleted: boolean }).credentialDeleted) router.push("/settings/chat"); else setPending(true);
    })} /></ChatRouteSheet>;
}

export function ChatLinkedPeople({ people, timeZone }: { people: ChatLinkedPerson[]; timeZone: string }) {
  const action = useCommandAction();
  return <ChatLinkedPeopleView people={people} timeZone={timeZone} busy={action.busy} error={action.error} onUnlink={linkId => action.run("unlink_chat_user", { linkId }, undefined, { target: linkId })} />;
}

export function ChatDisable({ installationId }: { installationId: string }) {
  const action = useCommandAction();
  return <ChatDisableView busy={action.busy} error={action.error} onDisable={() => void action.run("disable_chat_installation", { installationId })} />;
}

export function ChatDelivery({ installationId, enabled }: { installationId: string; enabled: boolean }) {
  const action = useCommandAction();
  return <ChatDeliveryView enabled={enabled} busy={action.busy} error={action.error} onDisable={() => void action.run("disable_chat_installation", { installationId })} />;
}
