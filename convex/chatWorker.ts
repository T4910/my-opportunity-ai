"use node";

import { v } from "convex/values";
import { Cause, Effect } from "effect";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ownerAction } from "./lib/owner";
import { formatChatReply } from "./model/telegram";
import { escapeHtml } from "./model/text";
import { compactThreadCharged, replyInThread } from "./pipeline/chat";
import { Notifier } from "./services/Notifier";
import { runApp } from "./services/runtime";

const sendAll = (chatId: number | null, messages: ReturnType<typeof formatChatReply>) =>
  Effect.gen(function* () {
    if (chatId === null) return;
    const notifier = yield* Notifier;
    for (const m of messages) yield* notifier.send(chatId, m).pipe(Effect.ignore);
  });

export const reply = internalAction({
  args: {
    threadId: v.id("chatThreads"),
    messageId: v.id("chatMessages"),
    telegramChatId: v.union(v.number(), v.null()),
  },
  handler: async (ctx, { threadId, messageId, telegramChatId }) => {
    await runApp(
      ctx,
      replyInThread(threadId, messageId).pipe(
        Effect.flatMap((result) => sendAll(telegramChatId, formatChatReply(result))),
        // The pipeline has already recorded the failure on the message; this tells Telegram.
        Effect.catchCause((cause) => {
          const error = Cause.squash(cause);
          const reason = error instanceof Error ? error.message : String(error);
          return sendAll(telegramChatId, [{ text: `❌ No reply: ${escapeHtml(reason)}`, buttons: [] }]);
        }),
      ),
    );
  },
});

export const compact = internalAction({
  args: { threadId: v.id("chatThreads"), telegramChatId: v.union(v.number(), v.null()) },
  handler: async (ctx, { threadId, telegramChatId }) => {
    await runApp(
      ctx,
      compactThreadCharged(threadId).pipe(
        Effect.map((done) => (done ? "🗜 Compacted. I'll continue from a summary." : "Nothing to compact yet.")),
        Effect.catch((error) => Effect.succeed(`❌ Couldn't compact: ${error.message}`)),
        Effect.flatMap((text) => sendAll(telegramChatId, [{ text, buttons: [] }])),
      ),
    );
  },
});

/** Compacts from the web page and says what happened. */
export const compactNow = ownerAction({
  args: { threadId: v.id("chatThreads") },
  handler: async (ctx, { threadId }): Promise<string> =>
    runApp(
      ctx,
      compactThreadCharged(threadId).pipe(
        Effect.map((done) =>
          done
            ? "Compacted: older messages are now a summary the model reads instead."
            : "Nothing to compact yet: the last 6 messages always stay as they are.",
        ),
        Effect.catch((error) => Effect.succeed(`Couldn't compact: ${error.message}`)),
      ),
    ),
});

/** Saves an assistant reply (placeholders filled) as a Markdown document in the vault. */
export const saveAsDocument = ownerAction({
  args: { messageId: v.id("chatMessages") },
  // Explicit types: inferring through `internal` from a public function is circular.
  handler: async (ctx, { messageId }): Promise<Id<"documents">> => {
    const message: { title: string; text: string } | null = await ctx.runQuery(internal.chat.messageForDocument, {
      messageId,
    });
    if (!message) throw new Error("Only finished replies can be saved");
    const fileName = `${
      message.title
        .replace(/[^\w\- ]+/g, "")
        .trim()
        .replace(/\s+/g, "-")
        .slice(0, 50) || "chat-output"
    }.md`;
    const storageId = await ctx.storage.store(new Blob([message.text], { type: "text/markdown" }));
    return ctx.runMutation(internal.chat.insertGeneratedDocument, {
      storageId,
      title: message.title,
      fileName,
      text: message.text,
    });
  },
});
