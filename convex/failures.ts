/**
 * Failed work and the error log.
 *
 * A failure row is kept per piece of work (research on one opportunity, one
 * intake run, one preparation, one linked page) and retried on the schedule in
 * model/failures.ts until it works, is dismissed, or runs out of tries. The
 * error log keeps every failed provider call and task for 14 days, so there is
 * always something to read (or paste) when debugging.
 */
import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { ownerMutation, ownerQuery } from "./lib/owner";
import {
  MAX_TRIES,
  OPEN_STATUSES,
  RETRIES_PER_TICK,
  STALE_RETRY_MS,
  nextRetryAt,
  triedKeys,
  type Attempt,
  type FailureTask,
} from "./model/failures";
import { escapeHtml, truncate } from "./model/text";
import { TRACKED_STATUSES } from "./model/review";
import { candidate, intake } from "./schema";

const DAY = 24 * 60 * 60 * 1000;
const LOG_KEEP_MS = 14 * DAY;
const CLOSED_KEEP_MS = 30 * DAY;
/** Gap between retries started together ("retry all"), so they don't hit the providers at once. */
const STAGGER_MS = 15_000;

const attemptValidator = v.object({ key: v.string(), outcome: v.string() });

// ---- log ------------------------------------------------------------------

export async function logError(
  ctx: MutationCtx,
  entry: { scope: string; label: string; kind: string; status?: number | null; message: string },
) {
  await ctx.db.insert("errorLog", {
    scope: entry.scope,
    label: entry.label,
    kind: entry.kind,
    status: entry.status ?? null,
    message: truncate(entry.message, 2_000),
  });
}

/** For actions that fail outside the retryable work (chat replies, discovery, reminders). */
export const log = internalMutation({
  args: { scope: v.string(), label: v.string(), kind: v.string(), message: v.string() },
  handler: async (ctx, entry) => logError(ctx, entry),
});

// ---- recording ------------------------------------------------------------

type Target = {
  opportunityId?: Id<"opportunities"> | null;
  runId?: Id<"runs"> | null;
  sourceId?: Id<"linkedSources"> | null;
};

export type FailureInput = Target & {
  task: FailureTask;
  label: string;
  research?: Doc<"failures">["research"];
  telegramChatId?: number | null;
  error: string;
  attempts?: ReadonlyArray<Attempt>;
};

/** The one open failure for this piece of work: research, preparation and reviews are per opportunity. */
async function findOpen(ctx: QueryCtx, task: FailureTask, target: Target): Promise<Doc<"failures"> | null> {
  let rows: Array<Doc<"failures">> = [];
  if ((task === "research" || task === "prepare" || task === "review") && target.opportunityId) {
    const opportunityId = target.opportunityId;
    rows = await ctx.db
      .query("failures")
      .withIndex("by_opportunity", (q) => q.eq("opportunityId", opportunityId))
      .collect();
  } else if (task === "intake" && target.runId) {
    const runId = target.runId;
    rows = await ctx.db
      .query("failures")
      .withIndex("by_run", (q) => q.eq("runId", runId))
      .collect();
  } else if (task === "readSource" && target.sourceId) {
    const sourceId = target.sourceId;
    rows = await ctx.db
      .query("failures")
      .withIndex("by_source", (q) => q.eq("sourceId", sourceId))
      .collect();
  }
  return rows.find((f) => f.task === task && OPEN_STATUSES.includes(f.status)) ?? null;
}

/** Cooldown expiries when every provider tried is cooling down, else null. */
async function allCooling(ctx: QueryCtx, attempts: ReadonlyArray<Attempt>, now: number) {
  const keys = triedKeys(attempts);
  if (keys.length === 0) return null;
  const ends: Array<number> = [];
  for (const key of keys) {
    const row = await ctx.db
      .query("cooldowns")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (!row || row.until <= now) return null;
    ends.push(row.until);
  }
  return ends;
}

/** Records a failed try and schedules the next one (or gives up). */
export async function recordFailure(ctx: MutationCtx, input: FailureInput): Promise<Id<"failures">> {
  const now = Date.now();
  const existing = await findOpen(ctx, input.task, input);
  const attempts = [...(input.attempts ?? [])];
  const tries = (existing?.tries ?? 0) + 1;
  const next = nextRetryAt({ now, tries, cooldownEnds: await allCooling(ctx, attempts, now) });
  const fields = {
    label: input.label,
    status: next === null ? ("gaveUp" as const) : ("waiting" as const),
    error: truncate(input.error, 4_000),
    attempts,
    tries,
    nextRetryAt: next,
    lastTriedAt: now,
    resolvedAt: null,
  };
  await logError(ctx, {
    scope: `task:${input.task}`,
    label: input.label,
    kind: fields.status === "gaveUp" ? "gave up" : `try ${tries}`,
    message: input.error,
  });
  if (tries === MAX_TRIES) {
    await ctx.scheduler.runAfter(0, internal.failuresWorker.notify, {
      chatId: input.telegramChatId ?? existing?.telegramChatId ?? null,
      text: `🛑 Gave up after ${tries} tries: <b>${escapeHtml(input.label)}</b>\nSend /retry to try again, or /errors for details.`,
    });
  }
  if (existing) {
    await ctx.db.patch(existing._id, {
      ...fields,
      runId: input.runId ?? existing.runId,
      research: input.research ?? existing.research,
      telegramChatId: input.telegramChatId ?? existing.telegramChatId,
    });
    return existing._id;
  }
  return ctx.db.insert("failures", {
    ...fields,
    task: input.task,
    opportunityId: input.opportunityId ?? null,
    runId: input.runId ?? null,
    sourceId: input.sourceId ?? null,
    research: input.research ?? null,
    telegramChatId: input.telegramChatId ?? null,
  });
}

/** Closes the open failure for this work, if any, because it has now succeeded. */
export async function resolveFailure(ctx: MutationCtx, task: FailureTask, target: Target) {
  const open = await findOpen(ctx, task, target);
  if (open) await ctx.db.patch(open._id, { status: "resolved", resolvedAt: Date.now(), nextRetryAt: null });
}

/** Research that failed for a candidate the pipeline then saved unscored. */
export const recordResearch = internalMutation({
  args: {
    opportunityId: v.id("opportunities"),
    candidate,
    intake,
    telegramChatId: v.union(v.number(), v.null()),
    error: v.string(),
    attempts: v.array(attemptValidator),
  },
  handler: async (ctx, args) => {
    const o = await ctx.db.get(args.opportunityId);
    // A failed re-research of an already scored opportunity has nothing to retry.
    if (!o || o.assessment) return null;
    return recordFailure(ctx, {
      task: "research",
      label: `Research: ${o.title}`,
      opportunityId: o._id,
      research: { candidate: args.candidate, intake: args.intake },
      telegramChatId: args.telegramChatId,
      error: args.error,
      attempts: args.attempts,
    });
  },
});

// ---- retrying -------------------------------------------------------------

/** Starts one retry now (or after `delayMs`). Work that no longer exists is closed instead. */
async function startRetry(ctx: MutationCtx, f: Doc<"failures">, delayMs = 0): Promise<boolean> {
  const now = Date.now();
  const close = async () => {
    await ctx.db.patch(f._id, { status: "resolved", resolvedAt: now, nextRetryAt: null });
    return false;
  };
  const begin = () => ctx.db.patch(f._id, { status: "retrying", lastTriedAt: now + delayMs, nextRetryAt: null });

  switch (f.task) {
    case "research": {
      const o = f.opportunityId ? await ctx.db.get(f.opportunityId) : null;
      if (!o || o.assessment || !f.research) return close();
      await begin();
      await ctx.scheduler.runAfter(delayMs, internal.failuresWorker.retryResearch, { failureId: f._id });
      return true;
    }
    case "intake":
    case "prepare": {
      const run = f.runId ? await ctx.db.get(f.runId) : null;
      if (!run || run.status === "done") return close();
      if (f.task === "prepare" && !(f.opportunityId && (await ctx.db.get(f.opportunityId)))) return close();
      await begin();
      await ctx.db.patch(run._id, {
        status: "queued",
        error: null,
        // Not null: closeStale would measure from the run's creation and close it before the worker starts.
        startedAt: now + delayMs,
        finishedAt: null,
        opportunityIds: f.task === "intake" ? [] : run.opportunityIds,
      });
      await ctx.scheduler.runAfter(
        delayMs,
        f.task === "intake" ? internal.intakeWorker.processRun : internal.applyWorker.processRun,
        { runId: run._id },
      );
      return true;
    }
    case "review": {
      const o = f.opportunityId ? await ctx.db.get(f.opportunityId) : null;
      if (!o || !TRACKED_STATUSES.includes(o.status)) return close();
      await begin();
      await ctx.db.patch(o._id, { reviewStartedAt: now + delayMs });
      await ctx.scheduler.runAfter(delayMs, internal.reviewWorker.review, {
        opportunityId: o._id,
        telegramChatId: f.telegramChatId,
        trigger: "retry",
      });
      return true;
    }
    case "readSource": {
      const source = f.sourceId ? await ctx.db.get(f.sourceId) : null;
      if (!source || source.status === "ok") return close();
      await begin();
      await ctx.db.patch(source._id, { status: "pending", error: null });
      await ctx.scheduler.runAfter(delayMs, internal.sourceWorker.ingest, { sourceId: source._id });
      return true;
    }
  }
}

async function retryOpen(ctx: MutationCtx, id: Id<"failures"> | null): Promise<number> {
  if (id) {
    const f = await ctx.db.get(id);
    if (!f || (f.status !== "waiting" && f.status !== "gaveUp")) return 0;
    return (await startRetry(ctx, f)) ? 1 : 0;
  }
  let started = 0;
  for (const status of ["waiting", "gaveUp"] as const) {
    const rows = await ctx.db
      .query("failures")
      .withIndex("by_status_next", (q) => q.eq("status", status))
      .collect();
    for (const f of rows) if (await startRetry(ctx, f, started * STAGGER_MS)) started++;
  }
  return started;
}

/** Cron: starts retries that are due, and treats retries whose worker died as failed tries. */
export const retryDue = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const retrying = await ctx.db
      .query("failures")
      .withIndex("by_status_next", (q) => q.eq("status", "retrying"))
      .collect();
    // Runs are closed by runs.closeStale, which records their failure; research and reviews have no run.
    for (const f of retrying) {
      if ((f.task === "research" || f.task === "review") && now - f.lastTriedAt > STALE_RETRY_MS) {
        await recordFailure(ctx, { ...f, error: "The retry stopped without finishing", attempts: [] });
      }
    }
    const due = await ctx.db
      .query("failures")
      .withIndex("by_status_next", (q) => q.eq("status", "waiting").lte("nextRetryAt", now))
      .take(RETRIES_PER_TICK);
    let started = 0;
    for (const f of due) if (await startRetry(ctx, f, started * STAGGER_MS)) started++;
    return started;
  },
});

/** Called by the research retry worker. */
export const retryFailed = internalMutation({
  args: { failureId: v.id("failures"), error: v.string(), attempts: v.array(attemptValidator) },
  handler: async (ctx, { failureId, error, attempts }) => {
    const f = await ctx.db.get(failureId);
    if (f && f.status === "retrying") await recordFailure(ctx, { ...f, error, attempts });
  },
});

export const markResolved = internalMutation({
  args: { failureId: v.id("failures") },
  handler: async (ctx, { failureId }) => {
    const f = await ctx.db.get(failureId);
    if (f && f.status !== "resolved") await ctx.db.patch(failureId, { status: "resolved", resolvedAt: Date.now() });
  },
});

export const retryNow = ownerMutation({
  args: { id: v.optional(v.id("failures")) },
  handler: async (ctx, { id }) => retryOpen(ctx, id ?? null),
});

export const retryFromTelegram = internalMutation({
  args: { id: v.union(v.string(), v.null()) },
  handler: async (ctx, { id }) => {
    if (id === null) return retryOpen(ctx, null);
    const failureId = ctx.db.normalizeId("failures", id);
    return failureId ? retryOpen(ctx, failureId) : 0;
  },
});

export const dismiss = ownerMutation({
  args: { id: v.id("failures") },
  handler: async (ctx, { id }) => {
    const f = await ctx.db.get(id);
    if (f && f.status !== "retrying") await ctx.db.patch(id, { status: "dismissed", nextRetryAt: null });
  },
});

// ---- reading --------------------------------------------------------------

const view = (f: Doc<"failures">) => ({
  _id: f._id,
  task: f.task,
  label: f.label,
  status: f.status,
  error: f.error,
  attempts: f.attempts,
  tries: f.tries,
  nextRetryAt: f.nextRetryAt,
  lastTriedAt: f.lastTriedAt,
  resolvedAt: f.resolvedAt,
  opportunityId: f.opportunityId,
});

async function openFailures(ctx: QueryCtx) {
  const rows: Array<Doc<"failures">> = [];
  for (const status of OPEN_STATUSES) {
    rows.push(
      ...(await ctx.db
        .query("failures")
        .withIndex("by_status_next", (q) => q.eq("status", status))
        .collect()),
    );
  }
  return rows.sort((a, b) => b.lastTriedAt - a.lastTriedAt);
}

export const list = ownerQuery({
  args: {},
  handler: async (ctx) => {
    const closed: Array<Doc<"failures">> = [];
    for (const status of ["resolved", "dismissed"] as const) {
      closed.push(
        ...(await ctx.db
          .query("failures")
          .withIndex("by_status_next", (q) => q.eq("status", status))
          .order("desc")
          .take(15)),
      );
    }
    closed.sort((a, b) => (b.resolvedAt ?? b.lastTriedAt) - (a.resolvedAt ?? a.lastTriedAt));
    return { open: (await openFailures(ctx)).map(view), closed: closed.slice(0, 15).map(view) };
  },
});

export const recentLog = ownerQuery({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, { limit }) =>
    ctx.db
      .query("errorLog")
      .order("desc")
      .take(Math.min(Math.max(limit ?? 100, 1), 300)),
});

/** The open research failure for one opportunity, for its page. */
export const forOpportunity = ownerQuery({
  args: { id: v.id("opportunities") },
  handler: async (ctx, { id }) => {
    const f = await findOpen(ctx, "research", { opportunityId: id });
    return f ? view(f) : null;
  },
});

export const openList = internalQuery({
  args: {},
  handler: async (ctx) => (await openFailures(ctx)).map(view),
});

export const logTail = internalQuery({
  args: { limit: v.number() },
  handler: async (ctx, { limit }) => ctx.db.query("errorLog").order("desc").take(limit),
});

export const getInternal = internalQuery({
  args: { id: v.id("failures") },
  handler: (ctx, { id }) => ctx.db.get(id),
});

// ---- upkeep ---------------------------------------------------------------

export const prune = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const old = await ctx.db
      .query("errorLog")
      .withIndex("by_creation_time", (q) => q.lt("_creationTime", now - LOG_KEEP_MS))
      .take(1_000);
    for (const row of old) await ctx.db.delete(row._id);
    for (const status of ["resolved", "dismissed"] as const) {
      const rows = await ctx.db
        .query("failures")
        .withIndex("by_status_next", (q) => q.eq("status", status))
        .collect();
      for (const f of rows) if (now - (f.resolvedAt ?? f.lastTriedAt) > CLOSED_KEEP_MS) await ctx.db.delete(f._id);
    }
  },
});

/**
 * One-off: queues research for opportunities saved unscored before failures
 * were recorded. Safe to run again; ones already queued are skipped.
 */
export const backfillUnresearched = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const captured = await ctx.db
      .query("opportunities")
      .withIndex("by_status", (q) => q.eq("status", "captured"))
      .collect();
    let queued = 0;
    for (const o of captured) {
      if (o.assessment || (await findOpen(ctx, "research", { opportunityId: o._id }))) continue;
      const urls = [...new Set([o.officialUrl, o.applyMethod.url].filter((u): u is string => !!u))];
      await ctx.db.insert("failures", {
        task: "research",
        label: `Research: ${o.title}`,
        opportunityId: o._id,
        runId: null,
        sourceId: null,
        research: {
          candidate: {
            title: o.title,
            organization: o.organization,
            kind: o.kind,
            urls,
            applyEmail: o.applyMethod.email,
            deadlineText: o.deadlineText,
            deadlineIso: o.deadline ? new Date(o.deadline).toISOString().slice(0, 10) : null,
            notes: o.summary,
          },
          intake: o.intake,
        },
        telegramChatId: null,
        status: "waiting",
        error: "Saved unscored before failed research was retried automatically",
        attempts: [],
        tries: 0,
        // Spread out so the cron starts a few at a time.
        nextRetryAt: now + queued * 60_000,
        lastTriedAt: now,
        resolvedAt: null,
      });
      queued++;
    }
    return queued;
  },
});
