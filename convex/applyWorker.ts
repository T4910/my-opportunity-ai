"use node";

import { v } from "convex/values";
import { Cause, Effect } from "effect";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { optionalEnv } from "./lib/env";
import { prepareApplication } from "./pipeline/apply";
import { attemptsOf } from "./pipeline/intake";
import { RETRY_BUTTONS } from "./pipeline/intakeRun";
import { PREPARE_STARTED, formatPrepared } from "./model/telegram";
import { escapeHtml } from "./model/text";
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
    const finish = (status: "done" | "failed", error: string | null, attempts?: ReturnType<typeof attemptsOf>) =>
      ctx.runMutation(internal.runs.finish, { runId, status, opportunityIds: run.opportunityIds, error, attempts });

    const program = Effect.gen(function* () {
      const notifier = yield* Notifier;
      const tell = (text: string, buttons: Parameters<typeof notifier.send>[1]["buttons"] = []) =>
        chatId === null ? Effect.void : notifier.send(chatId, { text, buttons }).pipe(Effect.ignore);
      if (!opportunityId) {
        yield* Effect.promise(() => finish("failed", "No opportunity given"));
        return;
      }
      yield* tell(PREPARE_STARTED);
      // catchCause, not catchError: a defect must also close the run, or it
      // would stay "running" and block every later preparation.
      yield* prepareApplication(opportunityId).pipe(
        Effect.flatMap((summary) =>
          Effect.andThen(
            Effect.promise(() => finish("done", null)),
            () => {
              const message = formatPrepared(summary, opportunityId, siteUrl);
              return chatId === null ? Effect.void : tell(message.text, message.buttons);
            },
          ),
        ),
        Effect.catchCause((cause) => {
          const error = Cause.squash(cause);
          const reason = error instanceof Error ? error.message : String(error);
          return Effect.andThen(
            Effect.promise(() => finish("failed", reason, attemptsOf(error))),
            tell(
              `❌ Couldn't prepare it: ${escapeHtml(reason)}\nI'll try again automatically; /retry shows what's waiting.`,
              RETRY_BUTTONS,
            ),
          );
        }),
      );
    });

    try {
      await runApp(ctx, program);
    } catch (error) {
      // Only reached if finishing the run itself failed; the stale-run check
      // in enqueuePrepare recovers it later.
      console.error("applyWorker: could not close run", runId, error);
    }
  },
});
