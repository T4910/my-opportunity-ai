/**
 * The general chat: one reply per user message, with the vault and tracked
 * opportunities as context, the writing check for pieces of writing, memory
 * suggestions the user confirms, and compaction of long threads.
 *
 * Sensitive values never reach the model: the compiled profile leaves them
 * out, user messages pass through `redactSensitive` before prompting, and the
 * Llm boundary redacts every request again.
 */
import { Cause, Context, Effect, Layer } from "effect";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { MEMORY_FORMATS, parseMemoryPayload, type MemoryKind } from "../model/memory";
import { PLACEHOLDER_HELP, redactSensitive } from "../model/placeholders";
import { CHAT_SYSTEM, COMPACT_SYSTEM } from "../model/prompts";
import { ChatReply } from "../model/schemas";
import { extractUrls, truncate } from "../model/text";
import { WRITING_RULES } from "../model/unslop";
import { StoreError } from "../services/errors";
import { Llm, type LlmMessage } from "../services/Llm";
import { UsageSink, type UsageRecord } from "../services/Usage";
import { Web } from "../services/Web";
import { toBase64 } from "../lib/crypto";
import { polish } from "./apply";
import { readFile, type FileData } from "./readFile";
import { attachmentBlock } from "../model/files";

/** Messages after the summary that are sent verbatim. */
export const HISTORY_LIMIT = 24;
/** When this many messages pile up after the summary, older ones are compacted. */
export const AUTO_COMPACT_AT = 30;
/** Messages kept verbatim after compacting. */
export const KEEP_AFTER_COMPACT = 6;
const PAGE_CHARS = 8_000;
const MAX_MEMORY = 3;

export type ChatAttachment = {
  storageId: Id<"_storage">;
  name: string;
  mimeType: string;
  text: string | null;
  error: string | null;
};

export type ChatHistoryMessage = {
  id: Id<"chatMessages">;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  attachments: ReadonlyArray<ChatAttachment>;
};

export type ChatContext = {
  profile: string;
  stories: string;
  opportunities: string;
  summary: string | null;
  /** The summary's watermark when this context was read; compaction checks it hasn't moved. */
  summarizedThrough: number | null;
  /** Finished messages after the summary, oldest first. */
  messages: ReadonlyArray<ChatHistoryMessage>;
  /** Sensitive values by placeholder name; used only to redact. */
  placeholders: Record<string, string>;
};

export type NewSuggestion = { kind: MemoryKind; summary: string; payload: string };

export class ChatRepo extends Context.Service<
  ChatRepo,
  {
    context(threadId: Id<"chatThreads">): Effect.Effect<ChatContext, StoreError>;
    finishReply(
      messageId: Id<"chatMessages">,
      reply: { content: string; flags: Array<string>; error: string | null },
    ): Effect.Effect<void, StoreError>;
    addSuggestions(
      threadId: Id<"chatThreads">,
      suggestions: ReadonlyArray<NewSuggestion>,
    ): Effect.Effect<Array<{ id: string; summary: string }>, StoreError>;
    /** False when another compaction got there first. */
    saveSummary(
      threadId: Id<"chatThreads">,
      summary: string,
      through: number,
      expectedThrough: number | null,
    ): Effect.Effect<boolean, StoreError>;
    addUsage(threadId: Id<"chatThreads">, records: ReadonlyArray<UsageRecord>): Effect.Effect<void, StoreError>;
    /** An attachment's bytes, base64. */
    fileData(attachment: ChatAttachment): Effect.Effect<FileData, StoreError>;
    /** Keeps what was read from an attachment, so it is read once. */
    saveAttachmentText(
      messageId: Id<"chatMessages">,
      storageId: Id<"_storage">,
      result: { text: string | null; error: string | null },
    ): Effect.Effect<void, StoreError>;
  }
>()("opportunitist/pipeline/ChatRepo") {
  static fromActionCtx(ctx: Pick<ActionCtx, "runQuery" | "runMutation" | "storage">): Layer.Layer<ChatRepo> {
    const call = <A>(label: string, f: () => Promise<A>): Effect.Effect<A, StoreError> =>
      Effect.tryPromise({ try: f, catch: (cause) => new StoreError({ message: `${label} failed`, cause }) });
    return Layer.succeed(
      ChatRepo,
      ChatRepo.of({
        context: (threadId) =>
          call<ChatContext>("chatContext", () => ctx.runQuery(internal.chat.context, { threadId })),
        finishReply: (messageId, reply) =>
          call<null>("finishReply", () => ctx.runMutation(internal.chat.finishReply, { messageId, ...reply })),
        addSuggestions: (threadId, suggestions) =>
          call<Array<{ id: string; summary: string }>>("addSuggestions", () =>
            ctx.runMutation(internal.chat.addSuggestions, { threadId, suggestions: [...suggestions] }),
          ),
        saveSummary: (threadId, summary, through, expectedThrough) =>
          call<boolean>("saveSummary", () =>
            ctx.runMutation(internal.chat.saveSummary, { threadId, summary, through, expectedThrough }),
          ),
        addUsage: (threadId, records) =>
          call<null>("addUsage", () => ctx.runMutation(internal.chat.addUsage, { threadId, records: [...records] })),
        fileData: (a) =>
          call<FileData>("fileData", async () => {
            const blob = await ctx.storage.get(a.storageId);
            if (!blob) throw new Error(`${a.name} is no longer stored`);
            return { name: a.name, mimeType: a.mimeType, base64: toBase64(new Uint8Array(await blob.arrayBuffer())) };
          }),
        saveAttachmentText: (messageId, storageId, result) =>
          call<null>("saveAttachmentText", () =>
            ctx.runMutation(internal.chat.saveAttachmentText, { messageId, storageId, ...result }),
          ),
      }),
    );
  }
}

function systemPrompt(c: ChatContext): string {
  return [
    CHAT_SYSTEM,
    WRITING_RULES,
    PLACEHOLDER_HELP,
    MEMORY_FORMATS,
    `<profile>\n${c.profile || "(empty profile)"}\n</profile>`,
    c.stories && `<stories>\n${c.stories}\n</stories>`,
    c.opportunities && `<tracked_opportunities>\n${c.opportunities}\n</tracked_opportunities>`,
    c.summary && `<earlier_in_this_conversation>\n${c.summary}\n</earlier_in_this_conversation>`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Reads the attachments not read yet (normally just the latest message's), keeping the result. */
const readAttachments = Effect.fn("readAttachments")(function* (messages: ReadonlyArray<ChatHistoryMessage>) {
  const repo = yield* ChatRepo;
  return yield* Effect.forEach(messages, (m) =>
    Effect.gen(function* () {
      const attachments = yield* Effect.forEach(
        m.attachments,
        (a) =>
          a.text !== null || a.error !== null
            ? Effect.succeed(a)
            : repo.fileData(a).pipe(
                Effect.flatMap(readFile),
                Effect.map((text) => ({ text, error: null })),
                Effect.catch((e) => Effect.succeed({ text: null, error: truncate(e.message, 200) })),
                Effect.tap((result) => repo.saveAttachmentText(m.id, a.storageId, result).pipe(Effect.ignore)),
                Effect.map((result) => ({ ...a, ...result })),
              ),
        { concurrency: 2 },
      );
      return { ...m, attachments };
    }),
  );
});

/** Reads the first link in the latest user message, if any, so the model can discuss it. */
const linkedPage = Effect.fn("linkedPage")(function* (text: string) {
  const web = yield* Web;
  const url = extractUrls(text)[0];
  if (!url) return null;
  const page = yield* web.fetchPage(url).pipe(Effect.option);
  return page._tag === "Some"
    ? `<linked_page url="${page.value.url}">\n${truncate(page.value.text, PAGE_CHARS)}\n</linked_page>`
    : `<linked_page url="${url}">(could not be fetched)</linked_page>`;
});

/** Runs `effect` collecting model usage, then adds it to the thread's totals (also on failure). */
const charged = <A, E, R>(threadId: Id<"chatThreads">, effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const repo = yield* ChatRepo;
    const records: Array<UsageRecord> = [];
    return yield* effect.pipe(
      Effect.provideService(UsageSink, UsageSink.of({ record: (u) => void records.push(u) })),
      Effect.ensuring(
        Effect.suspend(() => (records.length ? repo.addUsage(threadId, records) : Effect.void)).pipe(Effect.ignore),
      ),
    );
  });

function causeMessage(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
}

export type ChatResult = {
  content: string;
  flags: Array<string>;
  suggestions: Array<{ id: string; summary: string }>;
};

/** Writes the reply to the pending assistant message; on failure, records the error there. */
export const replyInThread = Effect.fn("replyInThread")(function* (
  threadId: Id<"chatThreads">,
  messageId: Id<"chatMessages">,
) {
  const repo = yield* ChatRepo;
  const llm = yield* Llm;

  const work = Effect.gen(function* () {
    const c = yield* repo.context(threadId);
    const history = yield* readAttachments(c.messages.slice(-HISTORY_LIMIT));
    const last = history.at(-1);
    const page = last?.role === "user" ? yield* linkedPage(last.content) : null;
    const messages: Array<LlmMessage> = history.map((m, i) => ({
      role: m.role,
      content: [
        redactSensitive(m.content || "(sent files only)", c.placeholders),
        ...m.attachments.map((a) => `\n\n${redactSensitive(attachmentBlock(a), c.placeholders)}`),
        i === history.length - 1 && page ? `\n\n${page}` : "",
      ].join(""),
    }));

    const reply = yield* llm.structured("chat", ChatReply, { system: systemPrompt(c), messages });
    const polished = reply.isWriting ? yield* polish(reply.reply) : { text: reply.reply.trim(), flags: [] };
    const valid = reply.memory
      .filter((m) => m.summary.trim() && parseMemoryPayload(m.kind, m.payload) !== null)
      .slice(0, MAX_MEMORY);
    const suggestions = valid.length ? yield* repo.addSuggestions(threadId, valid) : [];
    yield* repo.finishReply(messageId, { content: polished.text, flags: polished.flags, error: null });
    return {
      result: { content: polished.text, flags: polished.flags, suggestions } satisfies ChatResult,
      compact: c.messages.length >= AUTO_COMPACT_AT,
    };
  });

  // tapCause, not tapError: a defect must also close the reply, or the thread
  // would refuse new messages until the stale-reply sweep runs.
  const done = yield* charged(threadId, work).pipe(
    Effect.tapCause((cause) =>
      repo.finishReply(messageId, { content: "", flags: [], error: causeMessage(cause) }).pipe(Effect.ignore),
    ),
  );
  // Outside that boundary: the reply is saved, so a failed compaction is only
  // logged and never rewrites it. The next long reply tries again.
  if (done.compact)
    yield* compactThreadCharged(threadId).pipe(
      Effect.catchCause((cause) => Effect.logWarning(`auto-compaction failed: ${causeMessage(cause)}`)),
    );
  return done.result;
});

/**
 * Folds everything but the last few messages into the thread summary.
 * Returns false when there is too little to compact.
 */
export const compactThread = Effect.fn("compactThread")(function* (threadId: Id<"chatThreads">) {
  const repo = yield* ChatRepo;
  const llm = yield* Llm;
  const c = yield* repo.context(threadId);
  const older = c.messages.slice(0, -KEEP_AFTER_COMPACT);
  if (older.length === 0) return false;
  const transcript = older
    .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${redactSensitive(m.content, c.placeholders)}`)
    .join("\n\n");
  const summary = yield* llm.text("chat", {
    system: COMPACT_SYSTEM,
    messages: [
      {
        role: "user",
        content: [
          c.summary && `<previous_summary>\n${c.summary}\n</previous_summary>`,
          `<conversation>\n${transcript}\n</conversation>`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
    ],
  });
  return yield* repo.saveSummary(threadId, summary.trim(), older.at(-1)!.createdAt, c.summarizedThrough);
});

/** `compactThread`, with its model usage added to the thread. */
export const compactThreadCharged = (threadId: Id<"chatThreads">) => charged(threadId, compactThread(threadId));
