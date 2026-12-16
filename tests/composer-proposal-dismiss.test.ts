// #1422: live proposal dismissal hides only that preview and never records it.
import type * as React from "react";
import type * as CommandClient from "@/lib/commands/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import { ComposerProposalView } from "@/components/mgr/views/composer";
import { ComposerConversationView } from "@/components/mgr/views/composer-conversation";

const state = vi.hoisted(() => ({ cursor: 0, values: [] as unknown[], messages: [] as UIMessage[] }));
vi.mock("react", async original => ({
  ...await original<typeof React>(),
  useEffect: () => {},
  useLayoutEffect: (effect: () => void) => effect(),
  useCallback: (callback: unknown) => callback,
  useMemo: (factory: () => unknown) => factory(),
  useRef: (initial: unknown) => {
    const index = state.cursor++;
    if (!(index in state.values)) state.values[index] = { current: initial };
    return state.values[index];
  },
  useSyncExternalStore: () => true,
  useState: (initial: unknown) => {
    const index = state.cursor++;
    if (!(index in state.values)) state.values[index] = typeof initial === "function" ? initial() : initial;
    return [state.values[index], (value: unknown) => { state.values[index] = typeof value === "function" ? value(state.values[index]) : value; }];
  },
}));
vi.mock("@ai-sdk/react", () => ({ useChat: () => ({
  messages: state.messages, status: "ready",
  setMessages: vi.fn(), clearError: vi.fn(), stop: vi.fn(),
}) }));
vi.mock("@/lib/brewery-provider", () => ({
  useBrewery: () => "brewery",
  useCommandContext: () => ({ actorId: "actor", breweryId: "brewery" }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/commands/client", async original => ({ ...await original<typeof CommandClient>(), command: vi.fn() }));
import { command } from "@/lib/commands/client";
import ComposerConversation from "@/components/mgr/composer-conversation";
import { readRecoveries } from "@/lib/commands/recovery";

type ProposalElement = React.ReactElement<React.ComponentProps<typeof ComposerProposalView>>;
const firstToken = "11111111-1111-4111-8111-111111111111";
const secondToken = "22222222-2222-4222-8222-222222222222";
function proposalMessage(previewToken: string): UIMessage {
  return {
    id: previewToken, role: "assistant", parts: [
      { type: "text", text: "Review this movement." },
      { type: "tool-record_movement", toolCallId: previewToken, state: "output-available", input: {}, output: {
        status: "awaiting_confirmation",
        proposal: {
          name: "record_movement", previewToken,
          input: { skuId: firstToken, locationId: firstToken, binId: firstToken, qty: -1, type: "loss" },
          effects: [{ label: "Proposed loss", qty: "-1" }], warnings: [],
        },
      } },
    ],
  };
}
function render(open = true) {
  state.cursor = 0;
  const tree = ComposerConversation({ chatConfigured: true, open, onOpenChange: vi.fn(), focusRequest: 0, outboxCount: 0, onOutbox: vi.fn() });
  const children = tree.props.children as React.ReactNode[];
  return {
    proposal: children.find(child => typeof child === "object" && child !== null && "type" in child && child.type === ComposerProposalView) as ProposalElement | undefined,
    conversation: children.find(child => typeof child === "object" && child !== null && "type" in child && child.type === ComposerConversationView) as React.ReactElement<React.ComponentProps<typeof ComposerConversationView>>,
  };
}
beforeEach(() => {
  state.values = ["conversation"];
  state.messages = [proposalMessage(firstToken)];
  vi.clearAllMocks();
  const values = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal("location", { pathname: "/inventory" });
});
afterEach(() => vi.unstubAllGlobals());

it("dismisses the current preview without a command and keeps it dismissed when chat reopens", () => {
  const proposal = render().proposal;
  expect(proposal).toBeDefined();
  expect(proposal?.props.onCommit).toBeTypeOf("function");
  expect(proposal?.props.onDismiss).toBeTypeOf("function");
  proposal?.props.onDismiss?.();
  expect(render().proposal).toBeUndefined();
  expect(render(false).proposal).toBeUndefined();
  expect(render().proposal).toBeUndefined();
  expect(render().conversation.props.messages).toEqual([{ id: firstToken, role: "assistant", content: "Review this movement." }]);
  expect(command).not.toHaveBeenCalled();
});

it("retries the same movement identity after a lost confirmation, not another write", async () => {
  vi.mocked(command).mockRejectedValueOnce(new Error("Response lost")).mockResolvedValueOnce({ id: "movement" });
  render().proposal!.props.onCommit!();
  await vi.waitFor(() => expect(render().conversation.props.onRetry).toBeDefined());
  render().conversation.props.onRetry!();
  await vi.waitFor(() => expect(render().proposal).toBeUndefined());
  const [first, retry] = vi.mocked(command).mock.calls;
  expect(first[3]).toBe(firstToken);
  expect(retry).toEqual(first);
  expect(readRecoveries(sessionStorage, { actorId: "actor", breweryId: "brewery" })).toEqual([]);
});

it("keeps a lost movement recoverable after dismissal and refuses a second preview over it", async () => {
  vi.mocked(command).mockRejectedValueOnce(new Error("Response lost"));
  render().proposal!.props.onCommit!();
  await vi.waitFor(() => expect(render().conversation.props.onRetry).toBeDefined());
  render().proposal!.props.onDismiss!();
  state.messages = [proposalMessage(secondToken)];
  render().proposal!.props.onCommit!();
  await vi.waitFor(() => expect(render().conversation.props.error).toContain("Retry saved request"));
  expect(command).toHaveBeenCalledTimes(1);
  expect(readRecoveries(sessionStorage, { actorId: "actor", breweryId: "brewery" })).toMatchObject([{
    requestId: firstToken, provenance: { origin: "chat", conversationId: "conversation", previewToken: firstToken },
  }]);
});

it("cannot retry a dismissed or replaced movement through a stale chat error", async () => {
  vi.mocked(command).mockRejectedValueOnce(new Error("Response lost"));
  render().proposal!.props.onCommit!();
  await vi.waitFor(() => expect(render().conversation.props.onRetry).toBeDefined());
  const staleRetry = render().conversation.props.onRetry!;
  render().proposal!.props.onDismiss!();
  expect(render().conversation.props.onRetry).toBeUndefined();
  staleRetry();
  state.messages = [proposalMessage(secondToken)];
  expect(render().conversation.props.onRetry).toBeUndefined();
  staleRetry();
  await Promise.resolve();
  expect(command).toHaveBeenCalledTimes(1);
});
it("does not commit an old preview through a detached action after a new preview arrives", async () => {
  const staleCommit = render().proposal!.props.onCommit!;
  state.messages = [proposalMessage(secondToken)];
  render();
  staleCommit();
  await Promise.resolve();
  expect(command).not.toHaveBeenCalled();
});

it("does not create a new conversation in the same tick as a movement commit", async () => {
  const { promise, resolve } = Promise.withResolvers<{ id: string }>();
  vi.mocked(command).mockReturnValueOnce(promise);
  const controls = render();
  controls.proposal!.props.onCommit!();
  controls.conversation.props.onNewChat!();
  resolve({ id: "movement" });
  await vi.waitFor(() => expect(render().proposal).toBeUndefined());
  expect(command).toHaveBeenCalledTimes(1);
  expect(vi.mocked(command).mock.calls[0][1]).toBe("record_movement");
});

it("reuses a failed new-chat identity and freezes movement actions until it answers", async () => {
  const { promise, resolve } = Promise.withResolvers<{ id: string }>();
  vi.mocked(command).mockRejectedValueOnce(new Error("response lost")).mockReturnValueOnce(promise);
  render().conversation.props.onNewChat!();
  await vi.waitFor(() => expect(render().conversation.props.onRetry).toBeDefined());
  render().conversation.props.onRetry!();
  expect(render().proposal!.props.locked).toBe(true);
  render().proposal!.props.onCommit!();
  resolve({ id: "new-conversation" });
  await vi.waitFor(() => expect(render().proposal!.props.locked).toBe(false));
  const calls = vi.mocked(command).mock.calls;
  expect(calls).toHaveLength(2);
  expect(calls[0][1]).toBe("create_chat_conversation");
  expect(calls[1]).toEqual(calls[0]);
});

it("shows a later preview even when it proposes identical movement fields", () => {
  render().proposal?.props.onDismiss?.();
  expect(render().proposal).toBeUndefined();
  state.messages = [...state.messages, proposalMessage(secondToken)];
  const proposal = render().proposal;
  expect(proposal).toBeDefined();
  expect(new URL(proposal!.props.openHref!, "https://mgr.test").searchParams.get("movementHandoff")).toBe(secondToken);
  expect(proposal?.props.onCommit).toBeTypeOf("function");
  expect(command).not.toHaveBeenCalled();
});
