import { Streamdown } from "streamdown";
import { E } from "@/components/mgr/e";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty";
import { ComposerActivity } from "@/components/mgr/views/composer";

// A reply can quote untrusted record text, so an image or link could carry brewery data
// out in its URL. A link keeps its text.
const DISALLOWED_ELEMENTS = ["img", "a"];

export type ComposerConversationMessage = { id: string; role: "user" | "assistant"; content: string };

export function ComposerConversationView({ messages, activity, error, onRetry, onNewChat, onSetupRetry, chats, conversationId, onSelect }: {
  chats?: { value: string; label: string }[];
  conversationId?: string;
  onSelect?: (id: string) => void;
  messages: ComposerConversationMessage[];
  activity?: string;
  error?: string;
  onRetry?: () => void;
  onNewChat?: () => void;
  onSetupRetry?: () => void;
}) {
  return (
    <section aria-label="MGR conversation" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-1 py-2 print:hidden">
        <p className="w-full text-xs text-muted-foreground">Answers use your brewery data and permissions.</p>
        {chats?.length ? <div className="min-w-0 flex-1">
          {E.pick("Recent chats", conversationId ?? "", chats, { hideLabel: true, displayValue: "Recent chats", placeholder: "Recent chats", disabled: !onSelect, onChange: onSelect })}
        </div> : null}
        <Button type="button" size="sm" variant="ghost" disabled={!onSetupRetry && !onNewChat} onClick={onSetupRetry ?? onNewChat}>{onSetupRetry ? "Retry setup" : "New chat"}</Button>
      </header>
      <div role="log" aria-live="polite" className="flex min-h-40 flex-1 flex-col gap-4 overflow-y-auto px-1 py-3">
        {messages.length === 0 && !activity && !error && <Empty className="p-3">
          <EmptyHeader>
            <EmptyDescription className="flex flex-col gap-2">
              <p>Ask about inventory, orders, or production.</p>
              <p>Nothing is recorded until you confirm it.</p>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>}
        {messages.map((message) => <div key={message.id} className={message.role === "user" ? "ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground" : "max-w-[90%] text-sm"}><span className="sr-only">{message.role === "user" ? "You" : "MGR"}: </span>{message.role === "assistant" ? <Streamdown disallowedElements={DISALLOWED_ELEMENTS} unwrapDisallowed>{message.content}</Streamdown> : message.content}</div>)}
        {!activity && !error && messages.at(-1)?.role === "user" && <p role="status" className="text-sm text-muted-foreground">No MGR response was saved for this message. Send it again.</p>}
        {activity && <ComposerActivity>{activity}</ComposerActivity>}
        {error && <Alert><AlertDescription className="flex flex-wrap items-center justify-between gap-3"><span>{error}</span>{onRetry && <Button type="button" size="sm" variant="outline" onClick={onRetry}>Try again</Button>}</AlertDescription></Alert>}
      </div>
    </section>
  );
}
