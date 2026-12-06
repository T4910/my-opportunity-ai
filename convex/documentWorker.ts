/**
 * Reads an uploaded cover letter into text (pipeline/readFile.ts), so drafting
 * can build on it.
 */
import { v } from "convex/values";
import { Effect } from "effect";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { toBase64 } from "./lib/crypto";
import { truncate } from "./model/text";
import { readFile } from "./pipeline/readFile";
import { runApp } from "./services/runtime";

export const read = internalAction({
  args: { id: v.id("documents") },
  handler: async (ctx, { id }) => {
    const doc = await ctx.runQuery(internal.vault.documentForReading, { id });
    if (!doc) return;
    const result = await runApp(
      ctx,
      Effect.gen(function* () {
        const blob = yield* Effect.tryPromise(() => ctx.storage.get(doc.storageId));
        if (!blob) return yield* Effect.fail(new Error("the file is no longer stored"));
        const base64 = toBase64(new Uint8Array(yield* Effect.tryPromise(() => blob.arrayBuffer())));
        return yield* readFile({ name: doc.name, mimeType: doc.mimeType, base64 });
      }).pipe(
        Effect.map((text) => ({ text, error: null })),
        Effect.catch((e) => Effect.succeed({ text: null, error: truncate(String((e as Error).message ?? e), 300) })),
      ),
    ).catch((e: unknown) => ({ text: null, error: String(e) }));
    await ctx.runMutation(internal.vault.saveDocumentText, { id, ...result });
  },
});
