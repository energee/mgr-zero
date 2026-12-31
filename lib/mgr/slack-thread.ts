// lib/mgr/slack-thread.ts — the web link to one Slack thread, from its channel and root timestamp.
export const slackThreadHref = (channel: string, thread: string) => `https://slack.com/archives/${channel}/p${thread.replace(".", "")}`;
