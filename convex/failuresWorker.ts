"use node";

/**
 * Retries research for an opportunity saved unscored, and sends failure
 * notices to Telegram. Scheduling lives in failures.ts.
 */
import { v } from "convex/values";
import { Effect } from "effect";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { optionalEnv } from "./lib/env";
import { formatRunResult } from "./model/telegram";
import { attemptsOf, researchAgain } from "./pipeline/intake";
import { Notifier } from "./services/Notifier";
import { runApp } from "./services/runtime";

const ownerChatId = () => {
  const id = Number(optionalEnv("TELEGRAM_OWNER_CHAT_ID") ?? Number.NaN);
  return Number.isFinite(id) ? id : null;
};

export const retryResearch = internalAction({
  args: { failureId: v.id("failures") },
  handler: async (ctx, { failureId }) => {
    const f = await ctx.runQuery(internal.failures.getInternal, { id: failureId });
    if (!f || f.status !== "retrying" || !f.research || !f.opportunityId) return;
    const opportunityId = f.opportunityId;
    const { candidate, intake } = f.research;
    const siteUrl = optionalEnv("SITE_URL")?.replace(/\/+$/, "") ?? "";

    const outcome = await runApp(
      ctx,
      researchAgain(
        candidate,
        {
          text: intake.text,
          // Research reads the message text and the web; the screenshot was only needed to read the post.
          image: null,
          source: intake.source,
          imageStorageId: intake.imageStorageId,
          telegramChatId: f.telegramChatId,
        },
        opportunityId,
      ).pipe(
        Effect.map((card) => ({ ok: true as const, card })),
        Effect.catch((error) =>
          Effect.succeed({ ok: false as const, error: error.message, attempts: attemptsOf(error) }),
        ),
      ),
    ).catch((error: unknown) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : String(error),
      attempts: [],
    }));

    if (!outcome.ok) {
      await ctx.runMutation(internal.failures.retryFailed, {
        failureId,
        error: outcome.error,
        attempts: outcome.attempts,
      });
      return;
    }
    await ctx.runMutation(internal.failures.markResolved, { failureId });
    const chatId = f.telegramChatId ?? ownerChatId();
    if (chatId === null) return;
    const messages = formatRunResult([outcome.card], siteUrl, Date.now());
    await runApp(
      ctx,
      Effect.gen(function* () {
        const notifier = yield* Notifier;
        yield* notifier.send(chatId, { text: "🔁 Research worked on a retry:", buttons: [] });
        for (const message of messages) yield* notifier.send(chatId, message);
      }).pipe(Effect.catch((e) => Effect.logError(`telegram send failed: ${e.message}`))),
    );
  },
});

/** Sends a notice to the given chat, or the owner's. */
export const notify = internalAction({
  args: { chatId: v.union(v.number(), v.null()), text: v.string() },
  handler: async (ctx, { chatId, text }) => {
    const target = chatId ?? ownerChatId();
    if (target === null) return;
    await runApp(
      ctx,
      Effect.gen(function* () {
        const notifier = yield* Notifier;
        yield* notifier.send(target, { text, buttons: [] });
      }).pipe(Effect.catch((e) => Effect.logError(`telegram send failed: ${e.message}`))),
    );
  },
});
