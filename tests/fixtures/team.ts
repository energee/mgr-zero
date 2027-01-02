import type { TeamViewModel } from "@/lib/mgr/team-view";

export const teamRoster: TeamViewModel = {
  rows: [
    { key: "maria", title: "Maria Alvarez <maria@demobrewing.com>", detail: "Admin", you: true },
    { key: "dave", title: "Dave Chen <dave@demobrewing.com>", detail: "Brewer" },
    { key: "ted", title: "Ted <ted@demobrewing.com>", detail: "Sales" },
    { key: "sam", title: "Sam Ortiz <sam@demobrewing.com>", detail: "Warehouse" },
  ],
  invitations: [
    { key: "invite-jo", email: "jo@demobrewing.com", detail: "Taproom · Invited by email · sent Oct 21, 2026", expired: false },
  ],
};
