"use node";

/**
 * Runs one review (pipeline/review.ts) and reports it. A failed review is
 * recorded in failures.ts and retried on its schedule.
 *
 * Telegram: a review started from Telegram replies there; one the cron or a
 * retry ran is sent only when something changed (readiness, a next deadline).
 */
import { v } from "convex/values";
import { Effect } from "effect";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { optionalEnv } from "./lib/env";
import { formatReview, type OutgoingMessage } from "./model/telegram";
import { escapeHtml, truncate } from "./model/text";
import { attemptsOf } from "./pipeline/intake";
import { RETRY_BUTTONS } from "./pipeline/intakeRun";
import { reviewOpportunity } from "./pipeline/review";
import { Notifier } from "./services/Notifier";
import { runApp } from "./services/runtime";

const ownerChatId = () => {
  const id = Number(optionalEnv("TELEGRAM_OWNER_CHAT_ID") ?? Number.NaN);
  return Number.isFinite(id) ? id : null;
};

export const review = internalAction({
  args: {
    opportunityId: v.id("opportunities"),
    telegramChatId: v.union(v.number(), v.null()),
    trigger: v.union(v.literal("cron"), v.literal("manual"), v.literal("retry")),
  },
  handler: async (ctx, { opportunityId, telegramChatId, trigger }) => {
    const context = await ctx.runQuery(internal.reviews.context, { id: opportunityId });
    if (!context) return;
    const siteUrl = optionalEnv("SITE_URL")?.replace(/\/+$/, "") ?? "";
    const send = (chatId: number | null, message: OutgoingMessage) =>
      chatId === null
        ? Promise.resolve()
        : runApp(
            ctx,
            Effect.gen(function* () {
              const notifier = yield* Notifier;
              yield* notifier.send(chatId, message);
            }).pipe(Effect.catch((e) => Effect.logError(`telegram send failed: ${e.message}`))),
          ).catch(() => undefined);

    const outcome = await runApp(
      ctx,
      reviewOpportunity(context).pipe(
        Effect.map((result) => ({ ok: true as const, result })),
        Effect.catch((error) =>
          Effect.succeed({ ok: false as const, error: error.message, attempts: attemptsOf(error) }),
        ),
      ),
    ).catch((error: unknown) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : String(error),
      attempts: [] as Array<{ key: string; outcome: string }>,
    }));

    if (!outcome.ok) {
      await ctx.runMutation(internal.reviews.fail, {
        id: opportunityId,
        error: outcome.error,
        attempts: outcome.attempts,
        telegramChatId,
      });
      if (trigger === "manual")
        await send(telegramChatId, {
          text: `❌ Couldn't review <b>${escapeHtml(context.opportunity.title)}</b>: ${escapeHtml(truncate(outcome.error, 400))}\nI'll try again automatically; /retry shows what's waiting.`,
          buttons: RETRY_BUTTONS,
        });
      return;
    }

    const saved = await ctx.runMutation(internal.reviews.save, { id: opportunityId, review: outcome.result });
    if (!saved) return;
    const card = { id: opportunityId, title: saved.title, organization: saved.organization };
    if (trigger === "manual" || (trigger === "retry" && telegramChatId !== null)) {
      await send(telegramChatId, formatReview(card, outcome.result, siteUrl));
    } else if (saved.news.length) {
      await send(
        ownerChatId(),
        formatReview(card, outcome.result, siteUrl, `🧭 Review update (${saved.news.join(", ")})`),
      );
    }
  },
});
