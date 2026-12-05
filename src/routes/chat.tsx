import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { errorMessage, useOwnerAction, useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { CopyButton } from "#/components/ApplicationPanel";
import { Button } from "#/components/ui/button";
import { Textarea } from "#/components/ui/textarea";
import { Empty, Loading, Section } from "#/components/ui-bits";
import { cn } from "#/lib/utils";

type Message = Doc<"chatMessages">;

function ThreadList({ current }: { current: Id<"chatThreads"> | undefined }) {
  const threads = useOwnerQuery(api.chat.threads, {});
  const navigate = useNavigate();
  return (
    <nav className="space-y-1">
      <button
        type="button"
        className={cn("meta block w-full text-left hover:text-foreground", !current && "text-foreground")}
        onClick={() => void navigate({ to: "/chat", search: {} })}
      >
        + new chat
      </button>
      {threads?.map((t) => (
        <button
          key={t._id}
          type="button"
          className={cn(
            "block w-full truncate rounded-sm px-1 py-0.5 text-left text-sm hover:bg-card",
            t._id === current && "bg-card",
          )}
          onClick={() => void navigate({ to: "/chat", search: { thread: t._id } })}
          title={t.title}
        >
          {t.channel === "telegram" ? "✈ " : ""}
          {t.title}
        </button>
      ))}
    </nav>
  );
}

function AssistantActions({ message }: { message: Message }) {
  const filled = useOwnerQuery(api.chat.filledMessage, { messageId: message._id });
  const save = useOwnerAction(api.chatWorker.saveAsDocument);
  const [status, setStatus] = useState<string | null>(null);
  return (
    <div className="mt-1 flex flex-wrap items-center gap-3">
      {filled && <CopyButton value={filled.text} />}
      <button
        type="button"
        className="meta hover:text-foreground"
        onClick={() =>
          void save({ messageId: message._id })
            .then(() => setStatus("saved to documents"))
            .catch((e) => setStatus(errorMessage(e)))
        }
      >
        save as document
      </button>
      {filled && filled.missing.length > 0 && (
        <span className="meta text-warn">missing in profile: {filled.missing.join(", ")}</span>
      )}
      {status && <span className="meta">{status}</span>}
    </div>
  );
}

function MessageView({ message }: { message: Message }) {
  const mine = message.role === "user";
  return (
    <div className={cn("max-w-[85%]", mine ? "ml-auto" : "")}>
      <div className={cn("rounded-sm border p-3 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]", mine ? "bg-card" : "bg-background")}>
        {message.pending ? (
          <span className="meta">thinking…</span>
        ) : message.error ? (
          <span className="text-bad">No reply: {message.error}</span>
        ) : (
          message.content
        )}
      </div>
      {!mine && !message.pending && !message.error && (
        <>
          {message.flags && message.flags.length > 0 && (
            <p className="meta mt-1 text-warn">writing check: {message.flags.join("; ")}</p>
          )}
          <AssistantActions message={message} />
        </>
      )}
    </div>
  );
}

function MemoryInbox() {
  const pending = useOwnerQuery(api.chat.pendingSuggestions, {});
  const resolve = useOwnerMutation(api.chat.resolveSuggestion);
  if (!pending || pending.length === 0) return null;
  return (
    <Section title="Remember these?">
      <ul className="divide-y">
        {pending.map((s) => (
          <li key={s._id} className="flex items-center justify-between gap-3 py-2 text-sm">
            <span>
              <span className="label-caps mr-2">{s.kind}</span>
              {s.summary}
            </span>
            <span className="flex shrink-0 gap-3">
              <button
                type="button"
                className="meta hover:text-good"
                onClick={() => void resolve({ id: s._id, accept: true })}
              >
                save
              </button>
              <button
                type="button"
                className="meta hover:text-bad"
                onClick={() => void resolve({ id: s._id, accept: false })}
              >
                dismiss
              </button>
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function ChatPage() {
  const { thread } = Route.useSearch();
  const threadId = thread as Id<"chatThreads"> | undefined;
  const navigate = useNavigate();
  const data = useOwnerQuery(api.chat.messages, threadId ? { threadId } : "skip");
  const send = useOwnerMutation(api.chat.send);
  const compact = useOwnerMutation(api.chat.compact);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const busy = data?.messages.some((m) => m.pending) ?? false;

  useEffect(() => bottom.current?.scrollIntoView({ block: "end" }), [data?.messages.length, busy]);

  async function onSend() {
    if (!text.trim()) return;
    setError(null);
    try {
      const id = await send({ threadId: threadId ?? null, text });
      setText("");
      if (id !== threadId) await navigate({ to: "/chat", search: { thread: id } });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const visible = data?.messages ?? [];
  const compactedThrough = data?.thread.summarizedThrough ?? null;

  return (
    <div className="grid gap-6 md:grid-cols-[14rem_1fr]">
      <aside className="md:border-r md:pr-4">
        <ThreadList current={threadId} />
      </aside>
      <div className="min-w-0 space-y-4">
        <MemoryInbox />
        {threadId && data === undefined ? (
          <Loading />
        ) : threadId && data === null ? (
          <Empty>Chat not found.</Empty>
        ) : visible.length === 0 ? (
          <Empty>
            Ask anything: draft the recommendation letter you were asked to write yourself, practise an interview
            answer, compare programmes.
          </Empty>
        ) : (
          <div className="space-y-3">
            {visible.map((m) => (
              <div key={m._id}>
                {compactedThrough !== null && m._creationTime === compactedThrough && (
                  <p className="meta my-2 text-center">— earlier messages are summarised —</p>
                )}
                <MessageView message={m} />
              </div>
            ))}
            <div ref={bottom} />
          </div>
        )}
        <div className="sticky bottom-0 space-y-2 border-t bg-background py-3">
          <Textarea
            rows={3}
            placeholder="Message…  (Ctrl+Enter to send)"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void onSend();
            }}
          />
          <div className="flex items-center justify-end gap-3">
            {error && <span className="meta text-bad">{error}</span>}
            {threadId && (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void compact({ threadId })}>
                Compact
              </Button>
            )}
            <Button size="sm" disabled={busy || !text.trim()} onClick={() => void onSend()}>
              {busy ? "waiting…" : "Send"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export const Route = createFileRoute("/chat")({
  validateSearch: (search: Record<string, unknown>): { thread?: string } =>
    typeof search.thread === "string" ? { thread: search.thread } : {},
  component: ChatPage,
});
