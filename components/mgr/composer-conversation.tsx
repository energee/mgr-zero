"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useCommandContext } from "@/lib/brewery-provider";
import { ComposerConversationView } from "@/components/mgr/views/composer-conversation";
import { ComposerProposalView } from "@/components/mgr/views/composer";
import { ComposerStripView } from "@/components/mgr/views/composer-strip";
import { command } from "@/lib/commands/client";
import { useCommandAction } from "@/lib/commands/use-command-form";
import { composerMessageText, latestComposerProposal } from "@/lib/chat/messages";
import { blockedChatKey, CHAT_FAILURES, readBlockedChat, readChatFailure, rememberBlockedChat } from "@/lib/chat/failure";
import { COMPOSER_SETUP_ACTIVITY, loadComposerSetup, type ChatSummary } from "@/lib/composer/setup";
import { formatDateTime } from "@/lib/date-format";
import { movementFormHref } from "@/lib/composer/state";

function subscribeConnection(changed: () => void) {
  addEventListener("online", changed); addEventListener("offline", changed);
  return () => { removeEventListener("online", changed); removeEventListener("offline", changed); };
}
const connectionSnapshot = () => navigator.onLine;
const serverConnectionSnapshot = () => true;
/** Read lazily: the readBlockedChat/rememberBlockedChat try/catch covers this access too. */
const tabStorage = () => sessionStorage;

export default function ComposerConversation({ timeZone, chatConfigured, open, onOpenChange, focusRequest, outboxCount, onOutbox, children }: {
  timeZone: string;
  chatConfigured: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  focusRequest: number;
  outboxCount: number;
  onOutbox?: () => void;
  children?: ReactNode;
}) {
  const expectedContext = useCommandContext();
  const breweryId = expectedContext.breweryId ?? "";
  const online = useSyncExternalStore(subscribeConnection, connectionSnapshot, serverConnectionSnapshot);
  const [conversationId, setConversationId] = useState<string>();
  const [initialMessages, setInitialMessages] = useState<UIMessage[]>([]);
  const [conversations, setConversations] = useState<ChatSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const chats = useMemo(() => conversations.map((chat, index) => ({
    value: chat.id, label: `${index + 1}. ${formatDateTime(chat.created_at, timeZone)} · ${chat.title}`,
  })), [conversations, timeZone]);
  const [prompt, setPrompt] = useState("");
  // Setup and new-chat failures carry their own retry. Movement recovery uses
  // the shared durable command lifecycle below.
  const [failure, setFailure] = useState<{ message: string; retry: () => void }>();
  const failed = (cause: unknown, fallback: string, retry: () => void) =>
    setFailure({ message: cause instanceof Error ? cause.message : fallback, retry });
  const [receipt, setReceipt] = useState<string>();
  const [dismissedPreviewToken, setDismissedPreviewToken] = useState<string>();
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const focusedRequest = useRef(0);
  // The latest setup load's controller. Starting another (Retry setup, Try
  // again) aborts it, so a replaced load stops its requests and drops its
  // response. Keep it across panel closes, but not an effect remount.
  const latestSetup = useRef<AbortController>(undefined);
  // One create_chat_conversation identity for every setup attempt, so a retry
  // after a timeout cannot create a second conversation.
  const setupConversationRequest = useRef<string>(undefined);
  const newConversationRequest = useRef<string>(undefined);
  const creatingConversation = useRef(false);
  const committingRequest = useRef(false);
  const currentPreview = useRef<string>(undefined);
  const movement = useCommandAction();
  const [attemptedPreview, setAttemptedPreview] = useState<string>();
  const [creating, setCreating] = useState(false);
  const committing = movement.busy;
  const busy = committing || creating;
  const transport = useMemo(() => new DefaultChatTransport({
    api: "/api/chat",
    prepareSendMessagesRequest: ({ id, messages }) => ({ body: {
      id, breweryId, expectedContext: { actorId: expectedContext.actorId, breweryId }, message: messages.findLast((message) => message.role === "user"),
    } }),
  }), [breweryId, expectedContext.actorId]);
  const { messages, sendMessage, regenerate, stop, status, error, clearError } = useChat({ id: conversationId, messages: initialMessages, generateId: () => crypto.randomUUID(), transport });
  const streaming = status === "submitted" || status === "streaming";
  const sending = useRef(false);
  const activeId = useRef(conversationId);
  useLayoutEffect(() => { activeId.current = conversationId; }, [conversationId]);

  function resetThread() {
    activeId.current = undefined;
    currentPreview.current = undefined;
    setReceipt(undefined);
    setDismissedPreviewToken(undefined);
    setAttemptedPreview(undefined);
    setFailure(undefined);
  }

  // New chat: a separate private conversation, opened in the panel.
  async function newChat() {
    if (creatingConversation.current || committingRequest.current || sending.current || streaming) return;
    creatingConversation.current = true;
    setCreating(true);
    latestSetup.current?.abort();
    setFailure(undefined);
    try {
      const requestId = newConversationRequest.current ??= crypto.randomUUID();
      const conversation = await command(breweryId, "create_chat_conversation", { title: "MGR conversation" }, requestId, expectedContext) as ChatSummary;
      newConversationRequest.current = undefined;
      resetThread();
      setConversations(previous => [conversation, ...previous.slice(0, 49)]);
      setInitialMessages([]);
      setConversationId(conversation.id);
      onOpenChange(true);
    } catch (cause) { failed(cause, "Composer unavailable", () => void newChat()); }
    finally { creatingConversation.current = false; setCreating(false); }
  }

  // Restores (or creates) the server-owned conversation for this actor/brewery
  // scope. Named so Try again can re-run the load that failed (#329) rather
  // than only regenerating the last AI turn. loadComposerSetup's timeout ends
  // a stalled load in that same failure (#1105).
  // `signal` aborts when a newer load replaces this one.
  async function loadSetup(signal: AbortSignal, id?: string) {
    try {
      const setup = await loadComposerSetup((name, input, requestId, requestSignal) => command(breweryId, name, input, requestId, expectedContext, undefined, requestSignal), setupConversationRequest, signal, id);
      if (signal.aborted) return;
      if (setup.conversations) setConversations(setup.conversations);
      setInitialMessages(setup.messages);
      setConversationId(setup.conversationId);
    } catch (cause) { if (!signal.aborted) failed(cause, "Composer unavailable", () => reloadSetup(id)); }
  }

  useEffect(() => () => {
    latestSetup.current?.abort();
    latestSetup.current = undefined;
  }, []);

  // Starts a setup load and supersedes the one in flight.
  function reloadSetup(id?: string) {
    if (creatingConversation.current || committingRequest.current || sending.current || streaming) return;
    latestSetup.current?.abort();
    const load = latestSetup.current = new AbortController();
    resetThread();
    setPrompt("");
    setSelectedId(id);
    setConversationId(undefined);
    setInitialMessages([]);
    void loadSetup(load.signal, id);
  }

  function retry() {
    if (activeId.current !== conversationId || sending.current) return;
    if (movementFailure) { void commitProposal(); return; }
    if (failure) { failure.retry(); return; }
    if (error && readChatFailure(error, online).retryable && online) {
      clearError();
      sending.current = true;
      void regenerate().finally(() => { sending.current = false; });
    }
  }

  useEffect(() => {
    if (!chatConfigured || !open || latestSetup.current) return;
    reloadSetup();
    // One restore per mount, only when the panel is needed. The app layout
    // keys Composer by actor/brewery/roles, so a new scope remounts it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, breweryId, expectedContext.actorId, chatConfigured]);

  useEffect(() => {
    // The shortcut may precede both the lazy chunk and the enabled input.
    if (!open || !conversationId || focusRequest === focusedRequest.current) return;
    const frame = requestAnimationFrame(() => {
      promptRef.current?.focus();
      focusedRequest.current = focusRequest;
    });
    return () => cancelAnimationFrame(frame);
  }, [open, conversationId, focusRequest]);

  // A rejected proposal comes back as proposalError with nothing to commit. It
  // gets its own alert, not the conversation's Try again, which regenerates
  // the last AI turn rather than retrying the proposal.
  const { proposal, error: proposalError } = latestComposerProposal(messages);
  const activeProposal = proposal && !receipt && proposal.previewToken !== dismissedPreviewToken ? proposal : undefined;
  useLayoutEffect(() => { currentPreview.current = activeProposal?.previewToken; }, [activeProposal?.previewToken]);
  const movementFailure = activeProposal && attemptedPreview === activeProposal.previewToken ? movement.error : undefined;
  const transcript = messages.map((message) => ({ id: message.id, role: message.role === "user" ? "user" as const : "assistant" as const, content: composerMessageText(message) })).filter((message) => message.content);
  // conversationId is set only after mount, so sessionStorage is defined here.
  const blockKey = conversationId ? blockedChatKey(expectedContext.actorId ?? "", breweryId, conversationId) : undefined;
  const restoredBlock = useMemo(() => blockKey ? readBlockedChat(tabStorage, blockKey) : undefined, [blockKey]);
  const requestFailure = error ? readChatFailure(error) : restoredBlock;
  const requestFailureCode = requestFailure?.code;
  useEffect(() => {
    if (error && blockKey && requestFailureCode) rememberBlockedChat(tabStorage, blockKey, { code: requestFailureCode });
  }, [error, blockKey, requestFailureCode]);
  let chatFailure: { message: string; retryable: boolean } | undefined = requestFailure;
  if (!online) chatFailure = CHAT_FAILURES.offline;
  if (!chatConfigured) chatFailure = CHAT_FAILURES.not_configured;
  const chatBlocked = !chatConfigured || !online || requestFailure?.code === "not_configured" || requestFailure?.code === "provider_access";
  const errorMessage = !chatConfigured || !online ? chatFailure?.message : movementFailure ?? failure?.message ?? chatFailure?.message;

  async function commitProposal() {
    if (!activeProposal || currentPreview.current !== activeProposal.previewToken || committingRequest.current || creatingConversation.current || !conversationId) return;
    committingRequest.current = true;
    setFailure(undefined);
    const { name, input, previewToken } = activeProposal;
    setAttemptedPreview(previewToken);
    // Save the exact preview and chat provenance before transport. The shared
    // recovery panel can replay it even after a reload drops the proposal.
    try {
      await movement.run(name, input, data => {
        const result = data as { id?: string };
        setReceipt(result.id ? `Recorded · ${result.id}` : "Recorded");
      }, { requestId: previewToken, provenance: { origin: "chat", conversationId, previewToken }, refresh: false });
    } finally { committingRequest.current = false; }
  }

  return <>
    <ComposerConversationView messages={transcript} chats={chats} conversationId={conversationId}
      onSelect={chatConfigured && !busy && !streaming ? reloadSetup : undefined}
      onSetupRetry={chatConfigured && !conversationId ? () => reloadSetup(selectedId) : undefined}
      activity={chatConfigured && !conversationId && !failure && online ? COMPOSER_SETUP_ACTIVITY : status === "submitted" ? "Thinking…" : status === "streaming" ? "Responding…" : undefined}
      error={errorMessage} onRetry={chatConfigured && online && !busy && !streaming && (movementFailure || failure || error && chatFailure?.retryable) ? retry : undefined}
      onNewChat={chatConfigured && !busy && !streaming ? () => void newChat() : undefined} />
    {proposalError && <p role="alert" className="rounded-md border border-destructive/40 bg-card p-3 text-sm">{proposalError}</p>}
    {activeProposal && <ComposerProposalView effects={activeProposal.effects} warnings={activeProposal.warnings} openHref={movementFormHref(activeProposal.input, activeProposal.previewToken)} onOpen={() => onOpenChange(false)} onDismiss={() => { currentPreview.current = undefined; setDismissedPreviewToken(activeProposal.previewToken); }} onCommit={() => void commitProposal()} committing={committing} locked={busy} />}
    {receipt && <p role="status" className="rounded-md border bg-card p-3 text-sm font-medium">{receipt}</p>}
    {children}
    <ComposerStripView actions={[{ value: "attention", label: "What needs attention?" }, { value: "inventory", label: "Check inventory" }, { value: "movement", label: "Record a movement" }]} onAction={(value) => setPrompt(value === "attention" ? "What needs my attention today?" : value === "inventory" ? "What inventory is available?" : "Help me record an inventory movement.")} onOutbox={onOutbox} outboxCount={outboxCount} promptRef={promptRef} value={prompt} onChange={setPrompt} onSubmit={(text) => {
      if (!conversationId || activeId.current !== conversationId || chatBlocked || streaming || sending.current || committingRequest.current || creatingConversation.current) return;
      setPrompt(""); setReceipt(undefined);
      sending.current = true;
      void sendMessage({ text }).finally(() => { sending.current = false; });
    }} disabled={!conversationId || chatBlocked || streaming || busy} disabledReason={chatBlocked ? chatFailure?.message : undefined} streaming={streaming} onStop={stop} />
  </>;
}
