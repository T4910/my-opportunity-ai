/**
 * One intake run end to end, including the Telegram conversation around it:
 * "Researching…" → result cards, or "❌ Failed: reason".
 *
 * Storage and run bookkeeping are passed in as `RunIo`, so tests can drive the
 * whole flow without Convex.
 */
import { Cause, Clock, Effect } from "effect";
import type { Doc, Id } from "../_generated/dataModel";
import { formatRunResult, type OutgoingMessage } from "../model/telegram";
import { escapeHtml, truncate } from "../model/text";
import { Notifier } from "../services/Notifier";
import type { Candidate } from "../model/schemas";
import { MAX_CANDIDATES, attemptsOf, runIntake } from "./intake";

/** Gemini accepts up to 20 MB inline; keep a margin for base64 and the prompt. */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const TOO_LARGE = "That image is over 15 MB. Send it as a photo (compressed), not as a file.";

export type RunIo = {
  siteUrl: string;
  /** Saves a downloaded Telegram image and returns its storage id. */
  storeImage(bytes: Uint8Array, mimeType: string): Effect.Effect<Id<"_storage">, Error>;
  /** Reads an image the web client uploaded. */
  readImage(storageId: Id<"_storage">): Effect.Effect<{ base64: string; mimeType: string }, Error>;
  finish(result: {
    status: "done" | "failed";
    opportunityIds: Array<Id<"opportunities">>;
    error: string | null;
    /** Providers tried, when a model chain ran out. */
    attempts?: Array<{ key: string; outcome: string }>;
    /** True when trying again can't help (e.g. the image is too large), so it isn't retried. */
    permanent?: boolean;
  }): Effect.Effect<void, Error>;
  /** Queues what a long post had beyond MAX_CANDIDATES as the next run (runs.ts NEXT_BATCH_DELAY_MS). */
  scheduleNextBatch(
    candidates: ReadonlyArray<Candidate>,
    imageStorageId: Id<"_storage"> | null,
  ): Effect.Effect<void, Error>;
};

/** Button that retries everything waiting (see failures.ts). */
export const RETRY_BUTTONS: OutgoingMessage["buttons"] = [[{ text: "🔁 Retry now", callback_data: "rt:all" }]];

export const STARTED_MESSAGE: OutgoingMessage = {
  text: "⏳ Got it — researching. I'll message you when it's done.",
  buttons: [],
};

export const processIntakeRun = Effect.fn("processIntakeRun")(function* (run: Doc<"runs">, io: RunIo) {
  const notifier = yield* Notifier;
  const chatId = run.telegramChatId;
  const notify = (message: OutgoingMessage) =>
    chatId === null
      ? Effect.void
      : notifier.send(chatId, message).pipe(Effect.catch((e) => Effect.logError(`telegram send failed: ${e.message}`)));

  const batch = run.input.candidates ?? [];
  const work = Effect.gen(function* () {
    yield* notify(
      batch.length
        ? { text: `⏳ Researching the next ${batch.length} from your earlier post.`, buttons: [] }
        : STARTED_MESSAGE,
    );

    let image: { base64: string; mimeType: string } | null = null;
    let imageStorageId = run.input.imageStorageId;
    // The next batch of a long post already has its candidates; the image isn't read again.
    if (batch.length === 0 && run.input.telegramFileId) {
      const file = yield* notifier.downloadFile(run.input.telegramFileId, MAX_IMAGE_BYTES);
      imageStorageId = yield* io.storeImage(file.bytes, file.mimeType);
      image = { base64: file.base64, mimeType: file.mimeType };
    } else if (batch.length === 0 && imageStorageId) {
      image = yield* io.readImage(imageStorageId);
      if ((image.base64.length * 3) / 4 > MAX_IMAGE_BYTES) return yield* Effect.fail(new Error(TOO_LARGE));
    }

    const result = yield* runIntake({
      text: run.input.text,
      image,
      source: run.source,
      imageStorageId,
      telegramChatId: chatId,
      forceResearch: run.input.forceResearch ?? false,
      ...(run.input.targetId ? { targetId: run.input.targetId } : {}),
      ...(batch.length ? { candidates: batch } : {}),
    });
    yield* io.finish({
      status: "done",
      opportunityIds: [...result.cards, ...result.seen].map((c) => c.id as Id<"opportunities">),
      error: result.failures.length ? result.failures.join("\n") : null,
    });

    const now = yield* Clock.currentTimeMillis;
    for (const message of formatRunResult(result.cards, io.siteUrl, now, result.seen)) yield* notify(message);
    if (result.failures.length) {
      yield* notify({
        text: `⚠️ Research failed for ${result.failures.length} item(s); they were saved unscored and I'll retry them automatically:\n${escapeHtml(truncate(result.failures.join("\n"), 800))}`,
        buttons: RETRY_BUTTONS,
      });
    }
    if (result.refreshFailures.length) {
      yield* notify({
        text: `⚠️ Couldn't research ${result.refreshFailures.length} item(s) again; what I saved before is unchanged. Press 🔄 Research again later to retry:\n${escapeHtml(truncate(result.refreshFailures.join("\n"), 800))}`,
        buttons: [],
      });
    }
    if (result.skipped.length) {
      const titles = escapeHtml(truncate(result.skipped.map((c) => c.title).join("\n"), 800));
      const scheduled = yield* io.scheduleNextBatch(result.skipped, imageStorageId).pipe(
        Effect.as(true),
        Effect.catch((e) => Effect.logError(`could not queue the next batch: ${e.message}`).pipe(Effect.as(false))),
      );
      yield* notify({
        text: scheduled
          ? `ℹ️ That post had ${result.skipped.length} more (I research ${MAX_CANDIDATES} at a time). I'll research these next, in a couple of minutes:\n${titles}`
          : `ℹ️ ${result.skipped.length} more in that post weren't researched (I do ${MAX_CANDIDATES} at a time). Send these separately:\n${titles}`,
        buttons: [],
      });
    }
    return result;
  });

  // catchCause, not catch: a defect (a bug) must also end the run and tell
  // the user, or the run would stay "running" forever.
  return yield* work.pipe(
    Effect.catchCause((cause) =>
      Effect.gen(function* () {
        const error = Cause.squash(cause);
        const reason = error instanceof Error && error.message ? error.message : Cause.pretty(cause);
        const permanent = reason === TOO_LARGE;
        yield* io
          .finish({ status: "failed", opportunityIds: [], error: reason, attempts: attemptsOf(error), permanent })
          .pipe(Effect.catch((e) => Effect.logError(`could not mark run failed: ${e.message}`)));
        yield* notify(
          permanent
            ? { text: `❌ Failed: ${escapeHtml(reason)}`, buttons: [] }
            : {
                text: `❌ Failed: ${escapeHtml(truncate(reason, 600))}\nI'll try again automatically; /retry shows what's waiting.`,
                buttons: RETRY_BUTTONS,
              },
        );
        return null;
      }),
    ),
  );
});
