/**
 * Telegram webhook.
 *
 * The HTTP action authenticates the request (secret header + owner chat id),
 * then a single mutation dedupes the update and schedules the work. Telegram
 * gets a 200 within milliseconds; research happens in the scheduled action,
 * which is also what sends "Researching…" (so that message proves the
 * background job actually started).
 */
import { v } from "convex/values";
import { httpAction, internalMutation, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { timingSafeEqual } from "./lib/crypto";
import { optionalEnv } from "./lib/env";
import { parseUpdate, type TgUpdate } from "./model/telegram";
import { enqueueIntake } from "./runs";

async function alreadySeen(ctx: MutationCtx, updateId: number): Promise<boolean> {
  const seen = await ctx.db
    .query("telegramUpdates")
    .withIndex("by_updateId", (q) => q.eq("updateId", updateId))
    .unique();
  if (seen) return true;
  await ctx.db.insert("telegramUpdates", { updateId });
  return false;
}

export const receiveIntake = internalMutation({
  args: {
    updateId: v.number(),
    chatId: v.number(),
    text: v.string(),
    telegramFileId: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { updateId, chatId, text, telegramFileId }) => {
    if (await alreadySeen(ctx, updateId)) return null;
    return enqueueIntake(ctx, {
      source: "telegram",
      text,
      telegramChatId: chatId,
      telegramFileId,
      imageStorageId: null,
    });
  },
});

export const receiveOther = internalMutation({
  args: { updateId: v.number(), update: v.any() },
  handler: async (ctx, { updateId, update }) => {
    if (await alreadySeen(ctx, updateId)) return;
    await ctx.scheduler.runAfter(0, internal.telegramWorker.handleUpdate, { update });
  },
});

export const pruneUpdates = internalMutation({
  args: { keep: v.number() },
  handler: async (ctx, { keep }) => {
    const rows = await ctx.db.query("telegramUpdates").order("desc").collect();
    for (const row of rows.slice(keep)) await ctx.db.delete(row._id);
  },
});

async function sendPlain(chatId: number, text: string) {
  const token = optionalEnv("TELEGRAM_BOT_TOKEN");
  if (!token) return;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text }),
  }).catch(() => undefined);
}

export const webhook = httpAction(async (ctx, request) => {
  const expected = optionalEnv("TELEGRAM_WEBHOOK_SECRET");
  const given = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  if (!expected || !timingSafeEqual(given, expected)) return new Response("forbidden", { status: 403 });

  let update: TgUpdate;
  try {
    update = (await request.json()) as TgUpdate;
  } catch {
    return new Response("bad request", { status: 400 });
  }
  if (typeof update?.update_id !== "number") return new Response("ok");

  const inbound = parseUpdate(update);
  const owner = Number(optionalEnv("TELEGRAM_OWNER_CHAT_ID"));
  // Messages from anyone else are dropped silently; the bot is private.
  if (inbound.chatId === null || inbound.chatId !== owner) return new Response("ok");

  try {
    if (inbound.type === "intake") {
      await ctx.runMutation(internal.telegram.receiveIntake, {
        updateId: update.update_id,
        chatId: inbound.chatId,
        text: inbound.text,
        telegramFileId: inbound.imageFileId,
      });
    } else if (inbound.type !== "ignored") {
      await ctx.runMutation(internal.telegram.receiveOther, { updateId: update.update_id, update });
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await sendPlain(inbound.chatId, `❌ Couldn't start: ${reason.slice(0, 300)}`);
  }
  // Always 200 so Telegram does not redeliver an update we already handled.
  return new Response("ok");
});
