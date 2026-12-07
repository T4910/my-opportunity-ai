"use node";

/**
 * Runs one checklist pass (pipeline/checklist.ts) and saves it. The weekly run
 * tells the owner on Telegram when it added something; a failed run is shown
 * on the tab and the next run tries again.
 */
import { v } from "convex/values";
import { Effect } from "effect";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { optionalEnv } from "./lib/env";
import { buildChecklist } from "./pipeline/checklist";
import { Notifier } from "./services/Notifier";
import { runApp } from "./services/runtime";

export const build = internalAction({
  args: { trigger: v.union(v.literal("manual"), v.literal("cron")) },
  handler: async (ctx, { trigger }) => {
    const context = await ctx.runQuery(internal.checklist.context, {});
    const outcome = await runApp(
      ctx,
      buildChecklist(context).pipe(
        Effect.map((result) => ({ ok: true as const, result })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, error: error.message })),
      ),
    ).catch((error: unknown) => ({
      ok: false as const,
      error: error instanceof Error ? error.message : String(error),
    }));

    if (!outcome.ok) {
      await ctx.runMutation(internal.checklist.fail, { error: outcome.error });
      return;
    }
    const saved = await ctx.runMutation(internal.checklist.save, outcome.result);

    const chatId = Number(optionalEnv("TELEGRAM_OWNER_CHAT_ID") ?? Number.NaN);
    if (trigger !== "cron" || saved.added === 0 || !Number.isFinite(chatId)) return;
    const siteUrl = optionalEnv("SITE_URL")?.replace(/\/+$/, "") ?? "";
    const text = `📋 Your checklist has ${saved.added} new ${saved.added === 1 ? "task" : "tasks"} from the reviewer.${
      siteUrl ? `\n<a href="${siteUrl}/opportunities?view=checklist">[Open the checklist]</a>` : ""
    }`;
    await runApp(
      ctx,
      Effect.gen(function* () {
        const notifier = yield* Notifier;
        yield* notifier.send(chatId, { text, buttons: [] });
      }).pipe(Effect.catch((e) => Effect.logError(`telegram send failed: ${e.message}`))),
    ).catch(() => undefined);
  },
});
