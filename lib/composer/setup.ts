// lib/composer/setup.ts — opens the selected Ask MGR conversation or, on first
// open, restores the latest conversation or creates the first one. A
// timeout bounds the whole load, so a stalled request ends in the panel's
// failure state with Try again instead of an endless opening message (#1105).
import type { UIMessage } from "ai";
import { MAX_HISTORY_MESSAGES } from "@/lib/chat/model-messages";

/** A text turn from get_chat_history with recentTurns: it never returns result rows. */
type StoredMessage = { id: string; role: "user" | "assistant"; content: string };
export type ChatSummary = { id: string; title: string; created_at: string };
type SetupRun = (name: string, input: unknown, requestId: string | undefined, signal: AbortSignal) => Promise<unknown>;

/** What the panel says while setup runs, beside its pulsing bar. */
export const COMPOSER_SETUP_ACTIVITY = "Opening your conversation… You can type once it opens.";
/** How long the panel waits for setup before showing the failure and Try again. */
export const COMPOSER_SETUP_TIMEOUT_MS = 15_000;
export const COMPOSER_SETUP_TIMEOUT_MESSAGE = "Ask MGR could not start. Check your connection, then try again.";

/** `selectedId` loads only that chat's newest text turns without listing or creating.
 *  `createRequest` holds the create_chat_conversation request id. The caller
 *  keeps one holder across retries, so a create that committed after a timeout
 *  is not repeated. The caller aborts `signal` when a newer load replaces this one. */
export async function loadComposerSetup(run: SetupRun, createRequest: { current: string | undefined }, signal: AbortSignal, selectedId?: string) {
  const timeout = AbortSignal.timeout(COMPOSER_SETUP_TIMEOUT_MS);
  // command() given a signal does not send its data-changed event on failure
  // (lib/commands/client.ts). That is safe: the event only refreshes the cached
  // screen reads in lib/commands/query-cache.ts, and no chat data is cached there.
  const requestSignal = AbortSignal.any([signal, timeout]);
  try {
    let conversations: ChatSummary[] | undefined;
    let conversationId = selectedId;
    if (!conversationId) {
      conversations = await run("list_chat_conversations", {}, undefined, requestSignal) as ChatSummary[];
      if (!conversations[0]) {
        const created = await run("create_chat_conversation", { title: "MGR conversation" }, createRequest.current ??= crypto.randomUUID(), requestSignal) as ChatSummary;
        return { conversations: [created], conversationId: created.id, messages: [] as UIMessage[] };
      }
      conversationId = conversations[0].id;
    }
    // Only the newest text turns, the same window the model sees, so the load does not grow with the conversation (#1169).
    const history = await run("get_chat_history", { conversationId, recentTurns: MAX_HISTORY_MESSAGES }, undefined, requestSignal) as { messages: StoredMessage[] };
    const messages = history.messages.map((message) => ({
      id: message.id, role: message.role, parts: [{ type: "text", text: message.content }],
    })) as UIMessage[];
    return { conversations, conversationId, messages };
  } catch (cause) {
    // A timeout can surface as a TimeoutError or, mid-body, as command()'s
    // "MGR did not answer". So the clock decides: any failure after it ran out is a timeout.
    if (timeout.aborted) throw new Error(COMPOSER_SETUP_TIMEOUT_MESSAGE, { cause });
    throw cause;
  }
}
