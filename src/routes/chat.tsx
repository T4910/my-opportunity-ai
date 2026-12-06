import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type DragEvent } from "react";
import type { FunctionReturnType } from "convex/server";
import { Paperclip, X } from "lucide-react";
import type { Id } from "../../convex/_generated/dataModel";
import { api } from "../../convex/_generated/api";
import { TextPart } from "@tanstack/ai-react/ui";
import { errorMessage, useOwnerAction, useOwnerMutation, useOwnerQuery, useOwnerQueryOnce } from "#/lib/convex";
import { CopyButton } from "#/components/ApplicationPanel";
import { Button } from "#/components/ui/button";
import { Textarea } from "#/components/ui/textarea";
import { Empty, Item, ItemList, Loading, Section } from "#/components/ui-bits";
import { cn } from "#/lib/utils";

type Message = NonNullable<FunctionReturnType<typeof api.chat.messages>>["messages"][number];
type SentFile = Message["attachments"][number];

/** Mirrors convex/model/files.ts: what the chat can read. */
const ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/heic,application/pdf,text/*,.md,.txt,.csv,.json";
const MAX_FILES = 5;
const MAX_FILE_BYTES = 15 * 1024 * 1024;

const sizeLabel = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Files sent with a message: small previews for images, a named tile for the rest. */
function SentFiles({ files }: { files: ReadonlyArray<SentFile> }) {
  if (files.length === 0) return null;
  return (
    <ul className="mb-2 flex flex-wrap gap-2">
      {files.map((f, i) => (
        <li key={i} className="max-w-full">
          <a
            href={f.url ?? undefined}
            target="_blank"
            rel="noreferrer"
            className="flex max-w-60 items-center gap-2 border bg-background p-1.5 no-underline hover:border-foreground"
            title={f.error ? `Couldn't read it: ${f.error}` : f.name}
          >
            {f.mimeType.startsWith("image/") && f.url ? (
              <img src={f.url} alt="" className="size-10 shrink-0 object-cover" />
            ) : (
              <span className="flex size-10 shrink-0 items-center justify-center border font-mono text-[0.625rem] uppercase text-muted-foreground">
                {f.mimeType === "application/pdf" ? "pdf" : "txt"}
              </span>
            )}
            <span className="min-w-0">
              <span className="block truncate text-xs">{f.name}</span>
              <span className={cn("meta block", f.error && "text-warn")}>
                {f.error ? "couldn't read" : sizeLabel(f.size)}
              </span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

function ThreadList({ current }: { current: Id<"chatThreads"> | undefined }) {
  const threads = useOwnerQuery(api.chat.threads, {});
  const navigate = useNavigate();
  return (
    <nav className="space-y-1">
      <Button
        variant="ghost"
        className={cn(
          "meta w-full justify-center border border-dashed md:justify-start",
          !current && "bg-card text-foreground",
        )}
        onClick={() => void navigate({ to: "/chat", search: {} })}
      >
        + new chat
      </Button>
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
      <div className={cn("rounded-sm border p-3 text-sm [overflow-wrap:anywhere]", mine ? "bg-card" : "bg-background")}>
        {message.pending ? (
          <span className="meta">thinking…</span>
        ) : message.error ? (
          <span className="text-bad">No reply: {message.error}</span>
        ) : mine ? (
          <>
            <SentFiles files={message.attachments} />
            {message.content && <span className="whitespace-pre-wrap">{message.content}</span>}
          </>
        ) : (
          // TanStack AI's Markdown renderer: tables, lists, code. Raw HTML is escaped.
          <TextPart content={message.content} className="chat-md" />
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
      <ItemList>
        {pending.map((s) => (
          <Item
            key={s._id}
            label={s.kind}
            title={s.summary}
            actions={
              <>
                <button
                  type="button"
                  className="hover:text-good"
                  onClick={() => void resolve({ id: s._id, accept: true })}
                >
                  save
                </button>
                <button
                  type="button"
                  className="hover:text-bad"
                  onClick={() => void resolve({ id: s._id, accept: false })}
                >
                  dismiss
                </button>
              </>
            }
          />
        ))}
      </ItemList>
    </Section>
  );
}

type ThreadUsage = {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  cost: number;
  unpricedCalls: number;
} | null;

const compactNumber = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** "12.4k tokens · $0.0031", or "· cost not reported" when no provider gave a price. */
function usageLabel(usage: ThreadUsage): string {
  if (!usage || usage.calls === 0) return "no model calls yet";
  const tokens = `${compactNumber.format(usage.promptTokens + usage.completionTokens)} tokens`;
  if (usage.unpricedCalls === usage.calls) return `${tokens} · cost not reported`;
  const cost = `$${usage.cost < 0.01 ? usage.cost.toFixed(4) : usage.cost.toFixed(2)}`;
  return usage.unpricedCalls > 0 ? `${tokens} · ${cost}+` : `${tokens} · ${cost}`;
}

function usageTitle(usage: ThreadUsage): string {
  if (!usage) return "";
  return [
    `${usage.calls} model calls`,
    `${usage.promptTokens.toLocaleString()} in / ${usage.completionTokens.toLocaleString()} out tokens`,
    usage.unpricedCalls > 0
      ? `${usage.unpricedCalls} calls had no reported cost (free tiers usually don't report one)`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function download(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}

function ThreadBar({
  threadId,
  title,
  channel,
  usage,
}: {
  threadId: Id<"chatThreads">;
  title: string;
  channel: "web" | "telegram";
  usage: ThreadUsage;
}) {
  const navigate = useNavigate();
  const exportThread = useOwnerQueryOnce(api.chat.exportThread);
  const remove = useOwnerMutation(api.chat.removeThread);
  const [error, setError] = useState<string | null>(null);

  async function onDownload() {
    setError(null);
    try {
      const data = await exportThread({ threadId });
      if (!data) return;
      const body = data.messages
        .map((m) => `## ${m.role === "user" ? "You" : "Opportunitist"}\n\n${m.content}`)
        .join("\n\n");
      const slug =
        data.title
          .replace(/[^\w\- ]+/g, "")
          .trim()
          .replace(/\s+/g, "-")
          .slice(0, 50) || "chat";
      download(`${slug}.md`, `# ${data.title}\n\n${body}\n`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function onDelete() {
    if (!window.confirm(`Delete "${title}"? This can't be undone.`)) return;
    try {
      await remove({ threadId });
      await navigate({ to: "/chat", search: {} });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="flex items-center justify-between gap-3 border-b pb-2">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">
          {channel === "telegram" ? "✈ " : ""}
          {title}
        </p>
        <p className="meta" title={usageTitle(usage)}>
          {usageLabel(usage)}
        </p>
      </div>
      {error && <span className="meta text-bad">{error}</span>}
      <div className="flex shrink-0 items-center gap-1 sm:gap-3">
        <button type="button" className="meta hover:text-foreground" onClick={() => void onDownload()}>
          download
        </button>
        <button type="button" className="meta hover:text-bad" onClick={() => void onDelete()}>
          delete
        </button>
      </div>
    </div>
  );
}

function ChatPage() {
  const { thread } = Route.useSearch();
  const threadId = thread as Id<"chatThreads"> | undefined;
  const navigate = useNavigate();
  const data = useOwnerQuery(api.chat.messages, threadId ? { threadId } : "skip");
  const send = useOwnerMutation(api.chat.send);
  const compact = useOwnerAction(api.chatWorker.compactNow);
  const [compacting, setCompacting] = useState(false);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Array<File>>([]);
  const [dragging, setDragging] = useState(false);
  const [sending, setSending] = useState(false);
  const generateUploadUrl = useOwnerMutation(api.vault.generateUploadUrl);
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const busy = data?.messages.some((m) => m.pending) ?? false;

  // Braces matter: newer browsers return a Promise from scrollIntoView, and React
  // would treat a returned value as the effect's cleanup ("destroy is not a function").
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [data?.messages.length, busy]);

  async function onCompact() {
    if (!threadId) return;
    setCompacting(true);
    setNotice(null);
    try {
      setNotice(await compact({ threadId }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCompacting(false);
    }
  }

  function addFiles(list: FileList | ReadonlyArray<File>) {
    const incoming = [...list];
    const tooBig = incoming.find((f) => f.size > MAX_FILE_BYTES);
    if (tooBig) setError(`${tooBig.name} is over 15 MB`);
    const next = [...files, ...incoming.filter((f) => f.size <= MAX_FILE_BYTES)];
    if (next.length > MAX_FILES) setError(`Attach up to ${MAX_FILES} files at a time`);
    setFiles(next.slice(0, MAX_FILES));
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  }

  async function upload(file: File) {
    const url = await generateUploadUrl({});
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": file.type || "application/octet-stream" },
      body: file,
    });
    if (!response.ok) throw new Error(`Couldn't upload ${file.name}`);
    const { storageId } = (await response.json()) as { storageId: Id<"_storage"> };
    return { storageId, name: file.name };
  }

  async function onSend() {
    if (!text.trim() && files.length === 0) return;
    setError(null);
    setSending(true);
    try {
      const attachments = await Promise.all(files.map(upload));
      const id = await send({ threadId: threadId ?? null, text, ...(attachments.length ? { attachments } : {}) });
      setText("");
      setFiles([]);
      if (id !== threadId) await navigate({ to: "/chat", search: { thread: id } });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  }

  const visible = data?.messages ?? [];
  const compactedThrough = data?.thread.summarizedThrough ?? null;

  return (
    // Fills the viewport under the header; only the thread list and the messages scroll.
    <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-4 md:grid-cols-[14rem_minmax(0,1fr)] md:grid-rows-1 md:gap-6">
      <aside className="max-h-28 overflow-y-auto md:max-h-none md:border-r md:pr-4">
        <ThreadList current={threadId} />
      </aside>
      <div className="flex min-h-0 min-w-0 flex-col">
        {data && (
          <ThreadBar
            threadId={data.thread._id}
            title={data.thread.title}
            channel={data.thread.channel}
            usage={data.thread.usage}
          />
        )}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto py-4">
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
        </div>
        <div
          className={cn("chat-composer relative space-y-2 border-t pt-3", dragging && "is-dragging")}
          onDragEnter={(e) => {
            if (e.dataTransfer.types.includes("Files")) setDragging(true);
          }}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) e.preventDefault();
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
          }}
          onDrop={onDrop}
        >
          {dragging && (
            <div className="pointer-events-none absolute inset-0 top-3 z-10 flex items-center justify-center border border-dashed border-foreground bg-background/90 text-sm">
              Drop to attach (images, PDFs, text files)
            </div>
          )}
          {files.length > 0 && (
            <ul className="flex flex-wrap gap-2" aria-label="Files to send">
              {files.map((f, i) => (
                <li key={`${f.name}-${i}`} className="flex max-w-60 items-center gap-2 border bg-card py-1 pr-1 pl-2">
                  <span className="min-w-0">
                    <span className="block truncate text-xs">{f.name}</span>
                    <span className="meta block">{sizeLabel(f.size)}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${f.name}`}
                    className="flex size-7 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
                    onClick={() => setFiles(files.filter((_, j) => j !== i))}
                  >
                    <X className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Textarea
            rows={3}
            placeholder="Message…  (Ctrl+Enter to send; drop or paste files to attach)"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                addFiles(e.clipboardData.files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void onSend();
            }}
          />
          <div className="flex flex-wrap items-center justify-end gap-3">
            <input
              ref={fileInput}
              type="file"
              multiple
              accept={ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <Button
              variant="ghost"
              size="sm"
              className="mr-auto"
              disabled={files.length >= MAX_FILES}
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip className="size-4" />
              Attach
            </Button>
            {error && <span className="meta text-bad">{error}</span>}
            {notice && <span className="meta">{notice}</span>}
            {threadId && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || compacting}
                title="Fold older messages into a summary so long chats stay cheap and focused"
                onClick={() => void onCompact()}
              >
                {compacting ? "compacting…" : "Compact"}
              </Button>
            )}
            <Button
              size="sm"
              disabled={busy || sending || (!text.trim() && files.length === 0)}
              onClick={() => void onSend()}
            >
              {sending ? "uploading…" : busy ? "waiting…" : "Send"}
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
