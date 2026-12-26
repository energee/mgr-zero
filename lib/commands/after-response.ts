// lib/commands/after-response.ts — runs a command's follow-up work once its response is out.
import { after } from "next/server";

/** Outside a request scope (scripts) after() throws and the task is skipped, so give it only work whose loss is safe. */
export function afterResponse(task: () => Promise<unknown>) {
  try { after(task); } catch { /* no request scope */ }
}
