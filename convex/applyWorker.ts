"use node";

import { v } from "convex/values";
import { Effect } from "effect";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { optionalEnv } from "./lib/env";
import { prepareApplication } from "./pipeline/apply";
import { PREPARE_STARTED, formatPrepared } from "./model/telegram";
import { Notifier } from "./services/Notifier";
import { runApp } from "./services/runtime";

export const processRun = internalAction({
  args: { runId: v.id("runs") },
  handler: async (ctx, { runId }) => {
    const run = await ctx.runMutation(internal.runs.markRunning, { runId });
    if (!run) return;
    const opportunityId = run.opportunityIds[0];
    const chatId = run.telegramChatId;
    const siteUrl = optionalEnv("SITE_URL")?.replace(/\/+$/, "") ?? "";
    const finish = (status: "done" | "failed", error: string | null) =>
      Effect.promise(() =>
        ctx.runMutation(internal.runs.finish, { runId, status, opportunityIds: run.opportunityIds, error }),
      );

    await runApp(
      ctx,
      Effect.gen(function* () {
        const notifier = yield* Notifier;
        const tell = (text: string, buttons: Parameters<typeof notifier.send>[1]["buttons"] = []) =>
          chatId === null ? Effect.void : notifier.send(chatId, { text, buttons }).pipe(Effect.ignore);
        if (!opportunityId) return yield* finish("failed", "No opportunity given");
        yield* tell(PREPARE_STARTED);
        const summary = yield* prepareApplication(opportunityId).pipe(
          Effect.tapError((error) =>
            Effect.andThen(finish("failed", error.message), tell(`❌ Couldn't prepare it: ${error.message}`)),
          ),
        );
        yield* finish("done", null);
        if (chatId !== null) {
          const message = formatPrepared(summary, opportunityId, siteUrl);
          yield* tell(message.text, message.buttons);
        }
      }).pipe(Effect.catchCause(() => Effect.void)),
    );
  },
});
