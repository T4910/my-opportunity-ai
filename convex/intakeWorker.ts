"use node";

import { v } from "convex/values";
import { Effect } from "effect";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { optionalEnv } from "./lib/env";
import { processIntakeRun } from "./pipeline/intakeRun";
import { runApp } from "./services/runtime";

const toError = (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause)));

export const processRun = internalAction({
  args: { runId: v.id("runs") },
  handler: async (ctx, { runId }) => {
    const run = await ctx.runMutation(internal.runs.markRunning, { runId });
    if (!run) return;
    await runApp(
      ctx,
      processIntakeRun(run, {
        siteUrl: optionalEnv("SITE_URL")?.replace(/\/+$/, "") ?? "",
        storeImage: (bytes, mimeType) =>
          Effect.tryPromise({
            try: () => ctx.storage.store(new Blob([bytes as BlobPart], { type: mimeType })),
            catch: toError,
          }),
        readImage: (storageId) =>
          Effect.tryPromise({
            try: async () => {
              const blob = await ctx.storage.get(storageId);
              if (!blob) throw new Error("Uploaded image not found");
              return {
                base64: Buffer.from(await blob.arrayBuffer()).toString("base64"),
                mimeType: blob.type || "image/jpeg",
              };
            },
            catch: toError,
          }),
        finish: (result) =>
          Effect.tryPromise({ try: () => ctx.runMutation(internal.runs.finish, { runId, ...result }), catch: toError }),
        scheduleNextBatch: (candidates, imageStorageId) =>
          Effect.tryPromise({
            try: () =>
              ctx.runMutation(internal.runs.enqueueNextBatch, {
                runId,
                imageStorageId,
                candidates: candidates.map((c) => ({ ...c, urls: [...c.urls] })),
              }),
            catch: toError,
          }).pipe(Effect.asVoid),
      }),
    );
  },
});
