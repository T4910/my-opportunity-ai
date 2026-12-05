"use node";

import { v } from "convex/values";
import { Effect } from "effect";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { digestSource } from "./pipeline/sources";
import { runApp } from "./services/runtime";

export const ingest = internalAction({
  args: { sourceId: v.id("linkedSources") },
  handler: async (ctx, { sourceId }) => {
    const source = await ctx.runQuery(internal.vault.getSource, { id: sourceId });
    if (!source) return;
    const result = await runApp(ctx, digestSource(source.url, source.kind).pipe(Effect.result));
    if (result._tag === "Success") {
      await ctx.runMutation(internal.vault.sourceIngested, { id: sourceId, ...result.success });
    } else {
      await ctx.runMutation(internal.vault.sourceFailed, { id: sourceId, error: result.failure.message });
    }
  },
});
