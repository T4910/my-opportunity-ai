import { v, type Infer } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { ownerMutation, ownerQuery } from "./lib/owner";
import { logError, recordFailure, resolveFailure } from "./failures";
import { truncate } from "./model/text";
import { candidate } from "./schema";

const MAX_INTAKE_CHARS = 20_000;

export async function enqueueIntake(
  ctx: MutationCtx,
  input: {
    source: "telegram" | "web" | "discovery" | "chat";
    text: string;
    telegramChatId: number | null;
    telegramFileId: string | null;
    imageStorageId: Id<"_storage"> | null;
    forceResearch?: boolean;
    targetId?: Id<"opportunities">;
    candidates?: Array<Infer<typeof candidate>>;
    /** Start later, e.g. the next batch of a long post. */
    delayMs?: number;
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
      ...(input.forceResearch ? { forceResearch: true } : {}),
      ...(input.targetId ? { targetId: input.targetId } : {}),
      ...(input.candidates?.length ? { candidates: input.candidates } : {}),
    },
    telegramChatId: input.telegramChatId,
    opportunityIds: [],
    error: null,
    startedAt: null,
    finishedAt: null,
  });
  await ctx.scheduler.runAfter(input.delayMs ?? 0, internal.intakeWorker.processRun, { runId });
  return runId;
}

/** Waits between batches of one long post, so they don't all hit the models at once. */
export const NEXT_BATCH_DELAY_MS = 2 * 60 * 1000;

/** Queues the candidates a long post had beyond MAX_CANDIDATES as the next run. */
export const enqueueNextBatch = internalMutation({
  args: { runId: v.id("runs"), imageStorageId: v.union(v.id("_storage"), v.null()), candidates: v.array(candidate) },
  handler: async (ctx, { runId, imageStorageId, candidates }) => {
    const run = await ctx.db.get(runId);
    if (!run) return null;
    return enqueueIntake(ctx, {
      source: run.source,
      text: run.input.text,
      telegramChatId: run.telegramChatId,
      telegramFileId: null,
      imageStorageId,
      candidates,
      delayMs: NEXT_BATCH_DELAY_MS,
    });
  },
});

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

/** Records a failed intake or preparation run so it is retried; logs other kinds. */
async function noteRunFailure(
  ctx: MutationCtx,
  run: Doc<"runs">,
  error: string,
  attempts: Array<{ key: string; outcome: string }>,
) {
  if (run.kind === "intake") {
    const what = run.input.text.trim()
      ? `“${truncate(run.input.text.trim().replace(/\s+/g, " "), 60)}”`
      : "a screenshot";
    await recordFailure(ctx, {
      task: "intake",
      label: `Reading ${what}`,
      runId: run._id,
      telegramChatId: run.telegramChatId,
      error,
      attempts,
    });
  } else if (run.kind === "draft" && run.opportunityIds[0]) {
    const o = await ctx.db.get(run.opportunityIds[0]);
    await recordFailure(ctx, {
      task: "prepare",
      label: `Preparing: ${o?.title ?? "an application"}`,
      opportunityId: run.opportunityIds[0],
      runId: run._id,
      telegramChatId: run.telegramChatId,
      error,
      attempts,
    });
  } else {
    await logError(ctx, { scope: `task:${run.kind}`, label: run.kind, kind: "failed", message: error });
  }
}

export const finish = internalMutation({
  args: {
    runId: v.id("runs"),
    status: v.union(v.literal("done"), v.literal("failed")),
    opportunityIds: v.array(v.id("opportunities")),
    error: v.union(v.string(), v.null()),
    /** The providers tried, when the failure was a chain running out. */
    attempts: v.optional(v.array(v.object({ key: v.string(), outcome: v.string() }))),
    /** Retrying can't help (e.g. an oversized image): log it, don't queue a retry. */
    permanent: v.optional(v.boolean()),
  },
  handler: async (ctx, { runId, status, opportunityIds, error, attempts, permanent }) => {
    const run = await ctx.db.get(runId);
    if (!run) return;
    await ctx.db.patch(runId, { status, opportunityIds, error, finishedAt: Date.now() });
    if (status === "failed" && permanent)
      await logError(ctx, { scope: `task:${run.kind}`, label: run.kind, kind: "not retried", message: error ?? "" });
    else if (status === "failed")
      await noteRunFailure(ctx, { ...run, opportunityIds }, error ?? "failed", attempts ?? []);
    else if (run.kind === "intake") await resolveFailure(ctx, "intake", { runId });
    else if (run.kind === "draft" && run.opportunityIds[0])
      await resolveFailure(ctx, "prepare", { opportunityId: run.opportunityIds[0] });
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

/** Work that takes a minute or two; a run still open after this has a dead worker. */
export const STALE_RUN_MS = 15 * 60 * 1000;
const RUN_KINDS = ["intake", "reminders", "discovery", "draft", "ingestSource", "chat"] as const;

/**
 * Closes runs whose worker died (timeout, crash, deploy) without finishing
 * them, so nothing waits on them forever. Runs every few minutes from crons.ts.
 */
export const closeStale = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    let closed = 0;
    for (const kind of RUN_KINDS) {
      for (const status of ["queued", "running"] as const) {
        const open = await ctx.db
          .query("runs")
          .withIndex("by_kind_status", (q) => q.eq("kind", kind).eq("status", status))
          .collect();
        for (const run of open) {
          if (now - (run.startedAt ?? run._creationTime) < STALE_RUN_MS) continue;
          const error = "Stopped without finishing (the worker timed out or crashed)";
          await ctx.db.patch(run._id, { status: "failed", error, finishedAt: now });
          await noteRunFailure(ctx, run, error, []);
          closed++;
        }
      }
    }
    return closed;
  },
});
