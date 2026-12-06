"use node";

import { ConvexError } from "convex/values";
import { Effect } from "effect";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { ownerAction } from "./lib/owner";
import { optionalEnv } from "./lib/env";
import { formatDigest, formatFollowUp, formatReminder } from "./model/reminders";
import type { OutgoingMessage } from "./model/telegram";
import { Notifier } from "./services/Notifier";
import { runApp } from "./services/runtime";
import type { ActionCtx } from "./_generated/server";

type Delivery = { attempted: number; sent: number };

async function runDaily(ctx: ActionCtx, force: boolean): Promise<Delivery> {
  const chatId = Number(optionalEnv("TELEGRAM_OWNER_CHAT_ID") ?? NaN);
  if (!Number.isFinite(chatId)) return { attempted: 0, sent: 0 };
  const now = Date.now();
  const batch = await ctx.runMutation(internal.reminders.claimDaily, { now, force });
  if (!batch) return { attempted: 0, sent: 0 };
  const siteUrl = optionalEnv("SITE_URL")?.replace(/\/+$/, "") ?? "";
  const messages: Array<OutgoingMessage> = [
    ...batch.reminders.map((r) => formatReminder(r, siteUrl, now)),
    ...batch.followUps.map((o) => formatFollowUp(o, siteUrl)),
  ];
  const digest = batch.digest ? formatDigest(batch.digest, now, siteUrl) : null;
  if (digest) messages.unshift(digest);
  if (messages.length === 0) return { attempted: 0, sent: 0 };
  // One failed message must not stop the rest. Reminders were already logged,
  // so a failed one is not retried (at most once); it is logged instead.
  const sent = await runApp(
    ctx,
    Effect.gen(function* () {
      const notifier = yield* Notifier;
      const results = yield* Effect.forEach(messages, (m) =>
        notifier.send(chatId, m).pipe(
          Effect.as(true),
          Effect.catch((error) => Effect.as(Effect.logError(`reminder not delivered: ${error.message}`), false)),
        ),
      );
      return results.filter(Boolean).length;
    }),
  );
  return { attempted: messages.length, sent };
}

export const tick = internalAction({
  args: {},
  handler: async (ctx) => {
    await runDaily(ctx, false);
  },
});

/** "Send now" on the settings page: runs today's reminders and the digest immediately. */
export const sendNow = ownerAction({
  args: {},
  handler: async (ctx): Promise<Delivery> => {
    // The cron stays quiet without a chat id; a button press says why nothing came.
    if (!Number.isFinite(Number(optionalEnv("TELEGRAM_OWNER_CHAT_ID") ?? NaN)))
      throw new ConvexError({
        code: "NOT_CONFIGURED" as const,
        message: "TELEGRAM_OWNER_CHAT_ID isn't set on the Convex deployment, so there is nowhere to send reminders",
      });
    return runDaily(ctx, true);
  },
});
