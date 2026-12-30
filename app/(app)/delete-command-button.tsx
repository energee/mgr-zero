"use client";

// Live adapter for a ConfirmDelete-style control: runs one delete or revoke
// command. On success it navigates to `redirect` (the deleted record's list), or
// without one refreshes in place, for removing one row of a page. Its recovery target is the
// input's id values joined with ":", so an unresolved delete blocks only that
// record (see recoveryKey).
import { useRouter } from "next/navigation";
import type { ComponentType } from "react";
import { useCommandAction } from "@/lib/commands/use-command-form";

type ControlProps = { name: string; busy?: boolean; error?: string | null; onDelete?: () => Promise<boolean> };

export function DeleteCommandButton({ control: Control, command, input, name, redirect }: {
  control: ComponentType<ControlProps>; command: string; input: Record<string, string>; name: string; redirect?: string;
}) {
  const router = useRouter();
  const { busy, error, run } = useCommandAction();
  return <Control name={name} busy={busy} error={error} onDelete={() => run(command, input, redirect ? () => router.replace(redirect) : undefined, { target: Object.values(input).join(":") })} />;
}
