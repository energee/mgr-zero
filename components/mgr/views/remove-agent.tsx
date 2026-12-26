"use client";

// Me → Agents: confirm, then remove one connected agent (revokeAgent). Client
// module so the server-drawn list can hand it the action.
import { useTransition } from "react";
import { ConfirmDeleteControl } from "./confirm-delete";

export function RemoveAgentControl({ name, clientId, remove }: { name: string; clientId: string; remove?: (form: FormData) => Promise<void> }) {
  const [busy, start] = useTransition();
  return <ConfirmDeleteControl title={`Remove ${name}`} triggerLabel="Remove" size="sm" busy={busy} busyLabel="Removing…"
    onDelete={remove && (async () => {
      const form = new FormData();
      form.set("clientId", clientId);
      // The action always ends in a redirect back to the list, which shows either the shorter list or why it failed.
      // The transition sends a request that never arrived to the page's error screen.
      start(() => remove(form));
      return true;
    })}
    name={<>Remove <strong>{name}</strong>? It stops acting as you at once.</>}
    warning="To use it again, connect it again from the agent." />;
}
