import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ownerMutation, ownerQuery } from "./lib/owner";
import { intakeSource } from "./schema";

const MAX_INTAKE_CHARS = 20_000;

export async function enqueueIntake(
  ctx: MutationCtx,
  input: {
    source: "telegram" | "web" | "discovery" | "chat";
    text: string;
    telegramChatId: number | null;
    telegramFileId: string | null;
    imageStorageId: Id<"_storage"> | null;
  },
): Promise<Id<"runs">> {
  const runId = await ctx.db.insert("runs", {
    kind: "intake",
    status: "queued",
    source: input.source,
    input: {
      text: input.text.slice(0, MAX_INTAKE_CHARS),
      imageStorageId: input.imageStorageId,
      telegramFileId: input.telegramFileId,
    },
    telegramChatId: input.telegramChatId,
    opportunityIds: [],
    error: null,
    startedAt: null,
    finishedAt: null,
  });
  await ctx.scheduler.runAfter(0, internal.intakeWorker.processRun, { runId });
  return runId;
}

/** Claims a queued run. Returns null if it already started (scheduler retry). */
export const markRunning = internalMutation({
  args: { runId: v.id("runs") },
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get(runId);
    if (!run || run.status !== "queued") return null;
    await ctx.db.patch(runId, { status: "running", startedAt: Date.now() });
    return run;
  },
});

export const finish = internalMutation({
  args: {
    runId: v.id("runs"),
    status: v.union(v.literal("done"), v.literal("failed")),
    opportunityIds: v.array(v.id("opportunities")),
    error: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { runId, status, opportunityIds, error }) => {
    await ctx.db.patch(runId, { status, opportunityIds, error, finishedAt: Date.now() });
  },
});

export const getInternal = internalQuery({
  args: { runId: v.id("runs") },
  handler: (ctx, { runId }) => ctx.db.get(runId),
});

// ---- web -----------------------------------------------------------------

export const submitIntake = ownerMutation({
  args: { text: v.string(), imageStorageId: v.union(v.id("_storage"), v.null()) },
  handler: async (ctx, { text, imageStorageId }) => {
    if (!text.trim() && !imageStorageId) throw new Error("Paste a post, a link or attach a screenshot.");
    return enqueueIntake(ctx, {
      source: "web",
      text: text.trim(),
      telegramChatId: null,
      telegramFileId: null,
      imageStorageId,
    });
  },
});

export const get = ownerQuery({
  args: { runId: v.id("runs") },
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get(runId);
    if (!run) return null;
    return {
      status: run.status,
      error: run.error,
      opportunityIds: run.opportunityIds,
      source: run.source,
    };
  },
});

export const recent = ownerQuery({
  args: { source: v.optional(intakeSource) },
  handler: async (ctx) => {
    const runs = await ctx.db.query("runs").order("desc").take(10);
    return runs.map((r) => ({ _id: r._id, status: r.status, kind: r.kind, error: r.error, startedAt: r.startedAt }));
  },
});
