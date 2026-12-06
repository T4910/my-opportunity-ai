/**
 * The reviewer's data access and entry points (web, Telegram, the daily cron),
 * and the tracker table: opportunities saved for later or being prepared, with
 * the owner's edits laid over what the models wrote (see model/review.ts).
 */
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { ownerMutation, ownerQuery } from "./lib/owner";
import { OPEN_STATUSES } from "./model/failures";
import { compileProfile } from "./model/profile";
import {
  TRACKED_STATUSES,
  applyTrackerEdit,
  dueForReview,
  isReviewing,
  reviewNews,
  trackerCost,
  trackerRequirements,
  trackerTodos,
} from "./model/review";
import type { ReviewContext } from "./pipeline/review";
import { recordFailure, resolveFailure } from "./failures";
import { review as reviewValidator } from "./schema";
import { loadProfile } from "./vault";

/** Gap between reviews the cron starts together, so they don't hit the providers at once. */
const STAGGER_MS = 30_000;

async function trackedRows(ctx: Pick<QueryCtx, "db">): Promise<Array<Doc<"opportunities">>> {
  const rows: Array<Doc<"opportunities">> = [];
  for (const status of TRACKED_STATUSES) {
    rows.push(
      ...(await ctx.db
        .query("opportunities")
        .withIndex("by_status", (q) => q.eq("status", status))
        .collect()),
    );
  }
  return rows;
}

// ---- starting a review --------------------------------------------------------

/** Starts a review unless one is already running. Returns false when one was. */
async function enqueueReview(
  ctx: MutationCtx,
  o: Doc<"opportunities">,
  input: { telegramChatId: number | null; trigger: "cron" | "manual"; delayMs?: number },
): Promise<boolean> {
  const now = Date.now();
  if (isReviewing({ reviewStartedAt: o.reviewStartedAt, reviewedAt: o.review?.reviewedAt ?? null }, now)) return false;
  const delayMs = input.delayMs ?? 0;
  await ctx.db.patch(o._id, { reviewStartedAt: now + delayMs });
  await ctx.scheduler.runAfter(delayMs, internal.reviewWorker.review, {
    opportunityId: o._id,
    telegramChatId: input.telegramChatId,
    trigger: input.trigger,
  });
  return true;
}

async function getOrThrow(ctx: Pick<QueryCtx, "db">, id: Id<"opportunities">) {
  const o = await ctx.db.get(id);
  if (!o) throw new ConvexError({ code: "NOT_FOUND" as const, message: "Opportunity not found" });
  return o;
}

/** "Review now" on the web. */
export const reviewNow = ownerMutation({
  args: { id: v.id("opportunities") },
  handler: async (ctx, { id }) =>
    enqueueReview(ctx, await getOrThrow(ctx, id), { telegramChatId: null, trigger: "manual" }),
});

/** `/review <id>` or the 🧭 button: the result is sent to the chat. */
export const reviewFromTelegram = internalMutation({
  args: { id: v.id("opportunities"), chatId: v.number() },
  handler: async (ctx, { id, chatId }) => {
    const o = await getOrThrow(ctx, id);
    return { title: o.title, started: await enqueueReview(ctx, o, { telegramChatId: chatId, trigger: "manual" }) };
  },
});

/** Daily cron: reviews the few tracked opportunities most in need of it. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const rows = await trackedRows(ctx);
    const failing = new Set<string>();
    for (const o of rows) {
      const open = await ctx.db
        .query("failures")
        .withIndex("by_opportunity", (q) => q.eq("opportunityId", o._id))
        .collect();
      if (open.some((f) => f.task === "review" && OPEN_STATUSES.includes(f.status))) failing.add(o._id);
    }
    const due = dueForReview(
      rows.map((o) => ({
        _id: o._id,
        status: o.status,
        deadline: o.deadline,
        reviewStartedAt: o.reviewStartedAt,
        reviewedAt: o.review?.reviewedAt ?? null,
      })),
      failing,
      now,
    );
    let started = 0;
    for (const candidate of due) {
      const o = rows.find((r) => r._id === candidate._id)!;
      if (await enqueueReview(ctx, o, { telegramChatId: null, trigger: "cron", delayMs: started * STAGGER_MS }))
        started++;
    }
    return started;
  },
});

// ---- the worker's reads and writes ------------------------------------------------

export const context = internalQuery({
  args: { id: v.id("opportunities") },
  handler: async (ctx, { id }): Promise<ReviewContext | null> => {
    const o = await ctx.db.get(id);
    if (!o) return null;
    const profile = await loadProfile(ctx);
    const documents = await ctx.db.query("documents").collect();
    const stories = await ctx.db.query("stories").collect();
    const sources = await ctx.db.query("linkedSources").collect();
    return {
      opportunity: {
        id: o._id,
        title: o.title,
        organization: o.organization,
        kind: o.kind,
        summary: o.summary,
        officialUrl: o.officialUrl,
        applyUrl: o.applyMethod.url,
        deadline: o.deadline,
        deadlineText: o.deadlineText,
        funding: o.funding,
        facts: o.facts.map((f) => ({ label: f.label, value: f.value, verified: f.verified })),
        requiredDocuments: o.requiredDocuments,
        requirements: trackerRequirements(o.assessment, o.tracker),
        score: o.assessment?.score ?? null,
        reasons: o.assessment?.reasons ?? [],
      },
      profile: compileProfile({ profile, documents, stories, sources }),
      todosAdded: (o.tracker?.todosAdded ?? []).map((t) => t.text),
      todosRemoved: o.tracker?.todosRemoved ?? [],
    };
  },
});

export const save = internalMutation({
  args: { id: v.id("opportunities"), review: reviewValidator },
  handler: async (ctx, { id, review }) => {
    const o = await ctx.db.get(id);
    if (!o) return null;
    await ctx.db.patch(id, { review });
    await resolveFailure(ctx, "review", { opportunityId: id });
    return { title: o.title, organization: o.organization, news: reviewNews(o.review, review) };
  },
});

export const fail = internalMutation({
  args: {
    id: v.id("opportunities"),
    error: v.string(),
    attempts: v.array(v.object({ key: v.string(), outcome: v.string() })),
    telegramChatId: v.union(v.number(), v.null()),
  },
  handler: async (ctx, { id, error, attempts, telegramChatId }) => {
    const o = await ctx.db.get(id);
    if (!o) return null;
    await ctx.db.patch(id, { reviewStartedAt: undefined });
    await recordFailure(ctx, {
      task: "review",
      label: `Review: ${o.title}`,
      opportunityId: id,
      telegramChatId,
      error,
      attempts,
    });
    return null;
  },
});

/** `/later` and `/review` without an id: what is saved for later or being prepared. */
export const trackedList = internalQuery({
  args: {},
  handler: async (ctx) =>
    (await trackedRows(ctx))
      .sort((a, b) => (a.deadline ?? Number.MAX_SAFE_INTEGER) - (b.deadline ?? Number.MAX_SAFE_INTEGER))
      .slice(0, 30)
      .map((o) => ({
        id: o._id,
        title: o.title,
        organization: o.organization,
        status: o.status,
        deadline: o.deadline,
        deadlineVerified: o.deadlineVerified,
        deadlineText: o.deadlineText,
        score: o.assessment?.score ?? null,
        readiness: o.review?.readiness ?? null,
        nextDeadline: o.review?.nextDeadline?.deadline ?? null,
      })),
});

// ---- the tracker table ----------------------------------------------------------

export const table = ownerQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    return (await trackedRows(ctx)).map((o) => ({
      _id: o._id,
      title: o.title,
      organization: o.organization,
      kind: o.kind,
      status: o.status,
      deadline: o.deadline,
      deadlineVerified: o.deadlineVerified,
      deadlineText: o.deadlineText,
      score: o.assessment?.score ?? null,
      requirements: trackerRequirements(o.assessment, o.tracker),
      todos: trackerTodos(o.review, o.tracker),
      cost: trackerCost(o.review, o.tracker),
      review: o.review
        ? {
            readiness: o.review.readiness,
            chance: o.review.chance,
            summary: o.review.summary,
            nextDeadline: o.review.nextDeadline,
            reviewedAt: o.review.reviewedAt,
          }
        : null,
      reviewing: isReviewing({ reviewStartedAt: o.reviewStartedAt, reviewedAt: o.review?.reviewedAt ?? null }, now),
    }));
  },
});

const trackerEdit = v.union(
  v.object({ op: v.literal("addRequirement"), text: v.string(), note: v.optional(v.string()) }),
  v.object({ op: v.literal("removeRequirement"), text: v.string() }),
  v.object({ op: v.literal("setRequirementMet"), text: v.string(), met: v.boolean() }),
  v.object({ op: v.literal("addTodo"), text: v.string(), detail: v.optional(v.string()) }),
  v.object({ op: v.literal("removeTodo"), text: v.string() }),
  v.object({ op: v.literal("setCostNote"), note: v.union(v.string(), v.null()) }),
);

export const editTracker = ownerMutation({
  args: { id: v.id("opportunities"), edit: trackerEdit },
  handler: async (ctx, { id, edit }) => {
    const o = await getOrThrow(ctx, id);
    await ctx.db.patch(id, { tracker: applyTrackerEdit(o.tracker, edit) });
  },
});

/** Whether a review is running for one opportunity, for its page. */
export const status = ownerQuery({
  args: { id: v.id("opportunities") },
  handler: async (ctx, { id }) => {
    const o = await ctx.db.get(id);
    if (!o) return null;
    const failure = (
      await ctx.db
        .query("failures")
        .withIndex("by_opportunity", (q) => q.eq("opportunityId", id))
        .collect()
    ).find((f) => f.task === "review" && OPEN_STATUSES.includes(f.status));
    return {
      reviewing: isReviewing(
        { reviewStartedAt: o.reviewStartedAt, reviewedAt: o.review?.reviewedAt ?? null },
        Date.now(),
      ),
      failure: failure ? { error: failure.error, nextRetryAt: failure.nextRetryAt, status: failure.status } : null,
    };
  },
});
