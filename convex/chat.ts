/**
 * General chat storage and entry points (web and Telegram). The reply itself
 * is written by chatWorker.ts → pipeline/chat.ts.
 */
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { ownerMutation, ownerQuery } from "./lib/owner";
import { parseMemoryPayload, profilePatch } from "./model/memory";
import { fillPlaceholders, placeholderValues } from "./model/placeholders";
import { compileProfile, emptyProfile } from "./model/profile";
import { statusSummary } from "./model/lookup";
import { formatDate } from "./model/telegram";
import type { ChatContext } from "./pipeline/chat";
import { loadProfile } from "./vault";
import { logError } from "./failures";
import { MAX_ATTACHMENTS, MAX_FILE_BYTES, READABLE_TYPES, fileKind } from "./model/files";

const MAX_MESSAGE_CHARS = 8_000;
const TITLE_CHARS = 60;
const MESSAGES_SHOWN = 100;
/** A reply takes well under a minute; one still pending after this has a dead worker. */
export const STALE_REPLY_MS = 10 * 60 * 1000;
const STALE_REPLY_ERROR = "No reply (the worker stopped); send your message again";

type Channel = Doc<"chatThreads">["channel"];

// ---- context for the pipeline -------------------------------------------------

function storiesText(stories: ReadonlyArray<Doc<"stories">>): string {
  return stories
    .map(
      (s) =>
        `## ${s.title}${s.prompt ? ` (answers: ${s.prompt})` : ""}\nSituation: ${s.situation}\nTask: ${s.task}\nAction: ${s.action}\nResult: ${s.result}`,
    )
    .join("\n\n");
}

/**
 * Every opportunity with where the owner stands ("You applied on…", "I told
 * you you're ineligible…"), so the chat can answer "have I applied to X?".
 */
function opportunitiesText(rows: ReadonlyArray<Doc<"opportunities">>): string {
  return [...rows]
    .sort((a, b) => b.statusChangedAt - a.statusChangedAt)
    .slice(0, 80)
    .map(
      (o) =>
        `- ${o.title}${o.organization ? ` — ${o.organization}` : ""}${o.deadline ? ` (due ${formatDate(o.deadline)})` : ""}: ${statusSummary(o)}`,
    )
    .join("\n");
}

async function threadMessages(ctx: Pick<QueryCtx, "db">, threadId: Id<"chatThreads">) {
  return ctx.db
    .query("chatMessages")
    .withIndex("by_thread", (q) => q.eq("threadId", threadId))
    .collect();
}

export const context = internalQuery({
  args: { threadId: v.id("chatThreads") },
  handler: async (ctx, { threadId }): Promise<ChatContext> => {
    const thread = await ctx.db.get(threadId);
    if (!thread) throw new ConvexError({ code: "NOT_FOUND" as const, message: "Chat thread not found" });
    const profile = await loadProfile(ctx);
    const documents = await ctx.db.query("documents").collect();
    const stories = await ctx.db.query("stories").collect();
    const sources = await ctx.db.query("linkedSources").collect();
    const referees = await ctx.db.query("referees").collect();
    const opportunities = await ctx.db.query("opportunities").order("desc").take(200);
    // Only messages after the summary are read; compacted history stays on disk.
    const after = thread.summarizedThrough ?? -1;
    const messages = (
      await ctx.db
        .query("chatMessages")
        .withIndex("by_thread", (q) => q.eq("threadId", threadId).gt("_creationTime", after))
        .collect()
    )
      .filter((m) => !m.pending && m.error === null)
      .map((m) => ({
        id: m._id,
        role: m.role,
        content: m.content,
        createdAt: m._creationTime,
        attachments: (m.attachments ?? []).map((a) => ({
          storageId: a.storageId,
          name: a.name,
          mimeType: a.mimeType,
          text: a.text,
          error: a.error,
        })),
      }));
    return {
      profile: compileProfile({ profile, documents, stories, sources }),
      stories: storiesText(stories),
      opportunities: opportunitiesText(opportunities),
      summary: thread.summary,
      summarizedThrough: thread.summarizedThrough,
      messages,
      placeholders: placeholderValues(profile, referees),
    };
  },
});

export const finishReply = internalMutation({
  args: {
    messageId: v.id("chatMessages"),
    content: v.string(),
    flags: v.array(v.string()),
    error: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { messageId, ...reply }) => {
    const message = await ctx.db.get(messageId);
    if (!message) return null;
    await ctx.db.patch(messageId, { ...reply, pending: false });
    await ctx.db.patch(message.threadId, { updatedAt: Date.now() });
    if (reply.error)
      await logError(ctx, { scope: "task:chat", label: "chat reply", kind: "failed", message: reply.error });
    return null;
  },
});

/** Closes replies whose worker died. Runs every few minutes from crons.ts. */
export const closeStaleReplies = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const pending = await ctx.db
      .query("chatMessages")
      .withIndex("by_pending", (q) => q.eq("pending", true))
      .collect();
    const stale = pending.filter((m) => now - m._creationTime >= STALE_REPLY_MS);
    for (const m of stale) await ctx.db.patch(m._id, { pending: false, error: STALE_REPLY_ERROR });
    if (stale.length)
      await logError(ctx, { scope: "task:chat", label: "chat reply", kind: "stopped", message: STALE_REPLY_ERROR });
    return stale.length;
  },
});

const memoryKind = v.union(
  v.literal("story"),
  v.literal("skill"),
  v.literal("test"),
  v.literal("award"),
  v.literal("experience"),
  v.literal("note"),
);

export const addSuggestions = internalMutation({
  args: {
    threadId: v.id("chatThreads"),
    suggestions: v.array(v.object({ kind: memoryKind, summary: v.string(), payload: v.string() })),
  },
  handler: async (ctx, { threadId, suggestions }) => {
    const pending = await ctx.db
      .query("memorySuggestions")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
    const created: Array<{ id: string; summary: string }> = [];
    for (const s of suggestions) {
      if (pending.some((p) => p.kind === s.kind && p.payload === s.payload)) continue;
      const id = await ctx.db.insert("memorySuggestions", { threadId, ...s, status: "pending" });
      created.push({ id, summary: s.summary });
    }
    return created;
  },
});

/**
 * Saves a compaction only if nobody compacted since it started
 * (`expectedThrough` is the watermark it read), so a slow compaction can't
 * overwrite a newer summary. Returns whether it was saved.
 */
export const saveSummary = internalMutation({
  args: {
    threadId: v.id("chatThreads"),
    summary: v.string(),
    through: v.number(),
    expectedThrough: v.union(v.number(), v.null()),
  },
  handler: async (ctx, { threadId, summary, through, expectedThrough }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread || thread.summarizedThrough !== expectedThrough) return false;
    if (expectedThrough !== null && through <= expectedThrough) return false;
    await ctx.db.patch(threadId, { summary, summarizedThrough: through });
    return true;
  },
});

export const addUsage = internalMutation({
  args: {
    threadId: v.id("chatThreads"),
    records: v.array(
      v.object({
        model: v.string(),
        promptTokens: v.number(),
        completionTokens: v.number(),
        cost: v.union(v.number(), v.null()),
      }),
    ),
  },
  handler: async (ctx, { threadId, records }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread || records.length === 0) return;
    const u = thread.usage ?? { calls: 0, promptTokens: 0, completionTokens: 0, cost: 0, unpricedCalls: 0 };
    for (const r of records) {
      u.calls += 1;
      u.promptTokens += r.promptTokens;
      u.completionTokens += r.completionTokens;
      if (r.cost === null) u.unpricedCalls += 1;
      else u.cost += r.cost;
    }
    await ctx.db.patch(threadId, { usage: u });
  },
});

// ---- sending -----------------------------------------------------------------

async function createThread(ctx: MutationCtx, channel: Channel, firstMessage: string) {
  const title = firstMessage.replace(/\s+/g, " ").trim().slice(0, TITLE_CHARS) || "New chat";
  return ctx.db.insert("chatThreads", {
    title,
    channel,
    summary: null,
    summarizedThrough: null,
    updatedAt: Date.now(),
  });
}

type NewAttachment = { storageId: Id<"_storage">; name: string };

/** Checks uploaded files (size, readable type) and records them; rejected uploads are deleted. */
async function acceptAttachments(ctx: MutationCtx, files: ReadonlyArray<NewAttachment>) {
  if (files.length > MAX_ATTACHMENTS)
    throw new ConvexError({ code: "INVALID" as const, message: `Attach up to ${MAX_ATTACHMENTS} files at a time` });
  const accepted = [];
  for (const f of files) {
    const meta = await ctx.db.system.get(f.storageId);
    if (!meta) throw new ConvexError({ code: "NOT_FOUND" as const, message: `Upload not found: ${f.name}` });
    const mimeType = meta.contentType ?? "application/octet-stream";
    const problem =
      meta.size > MAX_FILE_BYTES
        ? `${f.name} is over 15 MB`
        : fileKind(mimeType) === null
          ? `${f.name} can't be read; attach ${READABLE_TYPES}`
          : null;
    if (problem) throw new ConvexError({ code: "INVALID" as const, message: problem });
    accepted.push({
      storageId: f.storageId,
      name: f.name.slice(0, 200),
      mimeType,
      size: meta.size,
      text: null,
      error: null,
    });
  }
  return accepted;
}

/** Saves the user message and a pending reply, then schedules the worker. */
async function enqueueMessage(
  ctx: MutationCtx,
  input: {
    threadId: Id<"chatThreads"> | null;
    channel: Channel;
    text: string;
    telegramChatId: number | null;
    attachments?: ReadonlyArray<NewAttachment>;
  },
) {
  const text = input.text.trim().slice(0, MAX_MESSAGE_CHARS);
  const files = input.attachments ?? [];
  if (!text && files.length === 0) throw new ConvexError({ code: "INVALID" as const, message: "Type a message" });
  let threadId: Id<"chatThreads">;
  if (input.threadId) {
    const existingId = input.threadId;
    threadId = existingId;
    const thread = await ctx.db.get(existingId);
    if (!thread) throw new ConvexError({ code: "NOT_FOUND" as const, message: "Chat thread not found" });
    // The pending reply is always the newest message, so only that one is read.
    const last = await ctx.db
      .query("chatMessages")
      .withIndex("by_thread", (q) => q.eq("threadId", existingId))
      .order("desc")
      .first();
    if (last?.pending) {
      if (Date.now() - last._creationTime < STALE_REPLY_MS)
        throw new ConvexError({ code: "BUSY" as const, message: "Wait for the reply to the last message" });
      // The worker died without closing its reply; close it so the thread moves on.
      await ctx.db.patch(last._id, { pending: false, error: STALE_REPLY_ERROR });
    }
  } else {
    threadId = await createThread(ctx, input.channel, text || files.map((f) => f.name).join(", "));
  }
  const attachments = await acceptAttachments(ctx, files);
  await ctx.db.insert("chatMessages", {
    threadId,
    role: "user",
    content: text,
    pending: false,
    error: null,
    ...(attachments.length ? { attachments } : {}),
  });
  const messageId = await ctx.db.insert("chatMessages", {
    threadId,
    role: "assistant",
    content: "",
    pending: true,
    error: null,
  });
  await ctx.db.patch(threadId, { updatedAt: Date.now() });
  await ctx.scheduler.runAfter(0, internal.chatWorker.reply, {
    threadId,
    messageId,
    telegramChatId: input.telegramChatId,
  });
  return threadId;
}

export const send = ownerMutation({
  args: {
    threadId: v.union(v.id("chatThreads"), v.null()),
    text: v.string(),
    attachments: v.optional(v.array(v.object({ storageId: v.id("_storage"), name: v.string() }))),
  },
  handler: async (ctx, { threadId, text, attachments }) =>
    enqueueMessage(ctx, { threadId, channel: "web", text, telegramChatId: null, attachments }),
});

/** What was read from an attachment (or why it couldn't be), so it's read only once. */
export const saveAttachmentText = internalMutation({
  args: {
    messageId: v.id("chatMessages"),
    storageId: v.id("_storage"),
    text: v.union(v.string(), v.null()),
    error: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { messageId, storageId, text, error }) => {
    const m = await ctx.db.get(messageId);
    if (!m?.attachments) return;
    await ctx.db.patch(messageId, {
      attachments: m.attachments.map((a) => (a.storageId === storageId ? { ...a, text, error } : a)),
    });
  },
});

async function latestTelegramThread(ctx: Pick<QueryCtx, "db">) {
  return ctx.db
    .query("chatThreads")
    .withIndex("by_channel_updatedAt", (q) => q.eq("channel", "telegram"))
    .order("desc")
    .first();
}

/** Telegram has one running thread; /new starts another. */
export const sendFromTelegram = internalMutation({
  args: { chatId: v.number(), text: v.string() },
  handler: async (ctx, { chatId, text }) => {
    const thread = await latestTelegramThread(ctx);
    return enqueueMessage(ctx, { threadId: thread?._id ?? null, channel: "telegram", text, telegramChatId: chatId });
  },
});

export const newTelegramThread = internalMutation({
  args: {},
  handler: async (ctx) => createThread(ctx, "telegram", "New chat"),
});

export const telegramThread = internalQuery({
  args: {},
  handler: async (ctx) => (await latestTelegramThread(ctx))?._id ?? null,
});

// ---- web reads ----------------------------------------------------------------

export const threads = ownerQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query("chatThreads").collect();
    return rows
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 50)
      .map((t) => ({
        _id: t._id,
        title: t.title,
        channel: t.channel,
        updatedAt: t.updatedAt,
        compacted: t.summary !== null,
      }));
  },
});

export const messages = ownerQuery({
  args: { threadId: v.id("chatThreads") },
  handler: async (ctx, { threadId }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread) return null;
    return {
      thread: {
        _id: thread._id,
        title: thread.title,
        summary: thread.summary,
        summarizedThrough: thread.summarizedThrough,
        channel: thread.channel,
        usage: thread.usage ?? null,
      },
      // The latest messages only; older ones live on in the thread summary.
      messages: await Promise.all(
        (
          await ctx.db
            .query("chatMessages")
            .withIndex("by_thread", (q) => q.eq("threadId", threadId))
            .order("desc")
            .take(MESSAGES_SHOWN)
        )
          .reverse()
          .map(async (m) => ({
            ...m,
            attachments: await Promise.all(
              (m.attachments ?? []).map(async (a) => ({
                name: a.name,
                mimeType: a.mimeType,
                size: a.size,
                read: a.text !== null,
                error: a.error,
                url: await ctx.storage.getUrl(a.storageId),
              })),
            ),
          })),
      ),
    };
  },
});

/** The whole thread for download. Placeholders stay as they are: sensitive values never leave in an export. */
export const exportThread = ownerQuery({
  args: { threadId: v.id("chatThreads") },
  handler: async (ctx, { threadId }) => {
    const thread = await ctx.db.get(threadId);
    if (!thread) return null;
    const messages = await ctx.db
      .query("chatMessages")
      .withIndex("by_thread", (q) => q.eq("threadId", threadId))
      .collect();
    return {
      title: thread.title,
      messages: messages
        .filter((m) => !m.pending && !m.error)
        .map((m) => ({ role: m.role, content: m.content, createdAt: m._creationTime })),
    };
  },
});

/** A reply with placeholders filled in, for copying. Owner only; never sent to a model. */
export const filledMessage = ownerQuery({
  args: { messageId: v.id("chatMessages") },
  handler: async (ctx, { messageId }) => {
    const message = await ctx.db.get(messageId);
    if (!message) return null;
    const values = placeholderValues(await loadProfile(ctx), await ctx.db.query("referees").collect());
    return fillPlaceholders(message.content, values);
  },
});

export const removeThread = ownerMutation({
  args: { threadId: v.id("chatThreads") },
  handler: async (ctx, { threadId }) => {
    for (const m of await threadMessages(ctx, threadId)) await ctx.db.delete(m._id);
    if (await ctx.db.get(threadId)) await ctx.db.delete(threadId);
  },
});

// ---- memory suggestions ---------------------------------------------------------

export async function pendingSuggestionRows(ctx: Pick<QueryCtx, "db">) {
  return ctx.db
    .query("memorySuggestions")
    .withIndex("by_status", (q) => q.eq("status", "pending"))
    .collect();
}

export const pendingSuggestions = ownerQuery({
  args: {},
  handler: async (ctx) => pendingSuggestionRows(ctx),
});

export const pendingSuggestionsInternal = internalQuery({
  args: {},
  handler: async (ctx) => (await pendingSuggestionRows(ctx)).map((s) => ({ id: s._id, summary: s.summary })),
});

/** Accept saves to the vault; reject just closes it. Returns a short outcome for the user. */
async function resolve(ctx: MutationCtx, id: Id<"memorySuggestions">, accept: boolean): Promise<string> {
  const suggestion = await ctx.db.get(id);
  if (!suggestion || suggestion.status !== "pending") return "Already handled.";
  if (!accept) {
    await ctx.db.patch(id, { status: "rejected" });
    return "Not saved.";
  }
  const memory = parseMemoryPayload(suggestion.kind, suggestion.payload);
  if (!memory) {
    await ctx.db.patch(id, { status: "rejected" });
    return "That suggestion was malformed, so I dropped it.";
  }
  if (memory.kind === "story") {
    await ctx.db.insert("stories", { ...memory.value, tags: [...memory.value.tags] });
  } else {
    const row = await ctx.db.query("profile").first();
    const profile = row ? (({ _id, _creationTime, ...rest }) => rest)(row) : emptyProfile();
    const patch = profilePatch(profile, memory);
    if (patch) {
      if (row) await ctx.db.patch(row._id, patch);
      else await ctx.db.insert("profile", { ...profile, ...patch });
    }
  }
  await ctx.db.patch(id, { status: "accepted" });
  return `Saved: ${suggestion.summary}`;
}

export const resolveSuggestion = ownerMutation({
  args: { id: v.id("memorySuggestions"), accept: v.boolean() },
  handler: async (ctx, { id, accept }) => resolve(ctx, id, accept),
});

export const resolveSuggestionInternal = internalMutation({
  args: { id: v.string(), accept: v.boolean() },
  handler: async (ctx, { id, accept }) => {
    const normalized = ctx.db.normalizeId("memorySuggestions", id);
    return normalized ? resolve(ctx, normalized, accept) : "That suggestion no longer exists.";
  },
});

// ---- saving outputs -------------------------------------------------------------

export const messageForDocument = internalQuery({
  args: { messageId: v.id("chatMessages") },
  handler: async (ctx, { messageId }) => {
    const message = await ctx.db.get(messageId);
    if (!message || message.role !== "assistant" || message.pending || !message.content) return null;
    const thread = await ctx.db.get(message.threadId);
    const values = placeholderValues(await loadProfile(ctx), await ctx.db.query("referees").collect());
    return { title: thread?.title ?? "Chat output", text: fillPlaceholders(message.content, values).text };
  },
});

export const insertGeneratedDocument = internalMutation({
  args: { storageId: v.id("_storage"), title: v.string(), fileName: v.string(), text: v.string() },
  handler: async (ctx, { storageId, title, fileName, text }) => {
    const meta = await ctx.db.system.get(storageId);
    return ctx.db.insert("documents", {
      storageId,
      kind: "generated",
      title,
      track: null,
      fileName,
      mimeType: "text/markdown",
      size: meta?.size ?? text.length,
      text,
      summary: null,
    });
  },
});
