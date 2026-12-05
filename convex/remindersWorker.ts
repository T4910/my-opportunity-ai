"use node";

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

async function runDaily(ctx: ActionCtx, force: boolean): Promise<number> {
  const chatId = Number(optionalEnv("TELEGRAM_OWNER_CHAT_ID") ?? NaN);
  if (!Number.isFinite(chatId)) return 0;
  const now = Date.now();
  const batch = await ctx.runMutation(internal.reminders.claimDaily, { now, force });
  if (!batch) return 0;
  const siteUrl = optionalEnv("SITE_URL")?.replace(/\/+$/, "") ?? "";
  const messages: Array<OutgoingMessage> = [
    ...batch.reminders.map((r) => formatReminder(r, siteUrl, now)),
    ...batch.followUps.map((o) => formatFollowUp(o, siteUrl)),
  ];
  const digest = batch.digest ? formatDigest(batch.digest, now) : null;
  if (digest) messages.unshift(digest);
  if (messages.length === 0) return 0;
  // One failed message must not stop the rest.
  await runApp(
    ctx,
    Effect.gen(function* () {
      const notifier = yield* Notifier;
      yield* Effect.forEach(messages, (m) => notifier.send(chatId, m).pipe(Effect.ignore), { discard: true });
    }),
  );
  return messages.length;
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
  handler: async (ctx) => ({ sent: await runDaily(ctx, true) }),
});
