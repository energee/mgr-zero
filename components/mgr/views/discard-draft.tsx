"use client";

// Portal order page of a draft: confirm, then portal_discard_draft (#2533). Copy
// only; the sheet is ConfirmDeleteControl. Client module so the server page can
// hand it to DeleteCommandButton.
import { ConfirmDeleteControl } from "./confirm-delete";

export function DiscardDraftControl({ name, ...rest }: { name: string; busy?: boolean; error?: string | null; onDelete?: () => Promise<boolean> }) {
  return <ConfirmDeleteControl title="Discard draft" dismissLabel="Keep draft" busyLabel="Discarding…" {...rest}
    name={<>Discard <strong>{name}</strong>? This cannot be undone.</>}
    warning="It stays in Order history as Cancelled and can no longer be edited or placed." />;
}
