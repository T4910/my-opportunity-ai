/**
 * The checklist tab: things to do that raise the chances across the
 * opportunities on file. The reviewer writes it (pipeline/checklist.ts) on
 * "Ask the reviewer" and once a week; the owner ticks items off, dismisses
 * them or adds their own. Rules live in model/checklist.ts.
 */
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { ownerMutation, ownerQuery } from "./lib/owner";
import {
  CHECKLIST_STATUSES,
  checklistRunning,
  compareChecklist,
  mergeChecklist,
  pickForChecklist,
  targetDeadline,
} from "./model/checklist";
import { compileProfile } from "./model/profile";
import { textKey, trackerRequirements, trackerTodos } from "./model/review";
import type { ChecklistContext } from "./pipeline/checklist";
import { checklistKind, priority } from "./schema";
import { loadProfile } from "./vault";

async function stateRow(ctx: Pick<QueryCtx, "db">) {
  return await ctx.db.query("checklistState").first();
}

async function candidates(ctx: Pick<QueryCtx, "db">): Promise<Array<Doc<"opportunities">>> {
  const rows: Array<Doc<"opportunities">> = [];
  for (const status of CHECKLIST_STATUSES)
    rows.push(
      ...(await ctx.db
        .query("opportunities")
        .withIndex("by_status", (q) => q.eq("status", status))
        .collect()),
    );
  return rows;
}

const nextDeadlineOf = (o: Doc<"opportunities">) => o.review?.nextDeadline?.deadline ?? null;

// ---- starting a run --------------------------------------------------------------

/** Starts a run unless one is going. Returns false when one was. */
async function enqueue(ctx: MutationCtx, trigger: "manual" | "cron"): Promise<boolean> {
  const now = Date.now();
  const state = await stateRow(ctx);
  if (checklistRunning(state, now)) return false;
  if (state) await ctx.db.patch(state._id, { startedAt: now, error: null });
  else await ctx.db.insert("checklistState", { startedAt: now, finishedAt: null, summary: "", error: null });
  await ctx.scheduler.runAfter(0, internal.checklistWorker.build, { trigger });
  return true;
}

/** "Ask the reviewer" on the checklist tab. */
export const refresh = ownerMutation({ args: {}, handler: async (ctx) => enqueue(ctx, "manual") });

/** Weekly cron. Skips when there is nothing to plan around. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => ((await candidates(ctx)).length ? enqueue(ctx, "cron") : false),
});

// ---- the worker's reads and writes ------------------------------------------------

export const context = internalQuery({
  args: {},
  handler: async (ctx): Promise<ChecklistContext> => {
    const now = Date.now();
    const rows = pickForChecklist(
      (await candidates(ctx)).map((o) => ({
        ...o,
        verdict: o.assessment?.verdict ?? null,
        score: o.assessment?.score ?? null,
        nextDeadline: nextDeadlineOf(o),
      })),
      now,
    );
    const profile = await loadProfile(ctx);
    const documents = await ctx.db.query("documents").collect();
    const stories = await ctx.db.query("stories").collect();
    const sources = await ctx.db.query("linkedSources").collect();
    const items = await ctx.db.query("checklist").collect();
    const tasks = (pick: (i: Doc<"checklist">) => boolean) => items.filter(pick).map((i) => i.task);
    return {
      profile: compileProfile({ profile, documents, stories, sources }),
      opportunities: rows.map((o) => ({
        id: o._id,
        title: o.title,
        organization: o.organization,
        kind: o.kind,
        status: o.status,
        verdict: o.verdict,
        score: o.score,
        deadline: targetDeadline(o, now),
        deadlineText: o.review?.nextDeadline?.text || o.deadlineText,
        reasons: o.assessment?.reasons ?? [],
        unmet: trackerRequirements(o.assessment, o.tracker)
          .filter((r) => !r.met)
          .map((r) => r.text),
        todos: trackerTodos(o.review, o.tracker).map((t) => t.text),
      })),
      open: tasks((i) => i.status === "open" && i.source === "reviewer"),
      own: tasks((i) => i.status === "open" && i.source === "owner"),
      done: tasks((i) => i.status === "done"),
      dismissed: tasks((i) => i.status === "dismissed"),
    };
  },
});

const suggestedItem = v.object({
  task: v.string(),
  detail: v.string(),
  kind: checklistKind,
  priority,
  helps: v.array(v.id("opportunities")),
  via: v.union(v.id("opportunities"), v.null()),
  doBy: v.union(v.number(), v.null()),
  doByText: v.string(),
});

export const save = internalMutation({
  args: { summary: v.string(), items: v.array(suggestedItem) },
  handler: async (ctx, { summary, items }) => {
    const now = Date.now();
    const existing = await ctx.db.query("checklist").collect();
    const merge = mergeChecklist(existing, items);
    for (const id of merge.remove) await ctx.db.delete(id);
    for (const { id, item } of merge.update)
      await ctx.db.patch(id, { ...item, key: textKey(item.task), updatedAt: now });
    for (const item of merge.insert)
      await ctx.db.insert("checklist", {
        ...item,
        key: textKey(item.task),
        source: "reviewer",
        status: "open",
        doneAt: null,
        updatedAt: now,
      });
    const state = await stateRow(ctx);
    if (state) await ctx.db.patch(state._id, { finishedAt: now, summary, error: null });
    else await ctx.db.insert("checklistState", { startedAt: null, finishedAt: now, summary, error: null });
    return { added: merge.insert.length, kept: merge.update.length, removed: merge.remove.length };
  },
});

export const fail = internalMutation({
  args: { error: v.string() },
  handler: async (ctx, { error }) => {
    const state = await stateRow(ctx);
    if (state) await ctx.db.patch(state._id, { finishedAt: Date.now(), error });
  },
});

// ---- the tab --------------------------------------------------------------------

export const list = ownerQuery({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const state = await stateRow(ctx);
    const items = await ctx.db.query("checklist").collect();
    const cache = new Map<Id<"opportunities">, Doc<"opportunities"> | null>();
    const opportunity = async (id: Id<"opportunities">) => {
      if (!cache.has(id)) cache.set(id, await ctx.db.get(id));
      const o = cache.get(id);
      return o
        ? {
            id: o._id,
            title: o.title,
            organization: o.organization,
            verdict: o.assessment?.verdict ?? null,
            score: o.assessment?.score ?? null,
            deadline: targetDeadline({ deadline: o.deadline, nextDeadline: nextDeadlineOf(o) }, now),
          }
        : null;
    };
    const shown = await Promise.all(
      items
        .filter((i) => i.status !== "dismissed")
        .map(async (i) => ({
          _id: i._id,
          task: i.task,
          detail: i.detail,
          kind: i.kind,
          priority: i.priority,
          source: i.source,
          done: i.status === "done",
          doneAt: i.doneAt,
          doBy: i.doBy,
          doByText: i.doByText,
          updatedAt: i.updatedAt,
          helps: (await Promise.all(i.helps.map(opportunity))).filter((o) => o !== null),
          via: i.via ? await opportunity(i.via) : null,
        })),
    );
    return {
      open: shown.filter((i) => !i.done).sort(compareChecklist),
      done: shown.filter((i) => i.done).sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0)),
      running: checklistRunning(state, now),
      checkedAt: state?.finishedAt ?? null,
      summary: state?.summary ?? "",
      error: state?.error ?? null,
      hasOpportunities: (await candidates(ctx)).length > 0,
    };
  },
});

async function itemOrThrow(ctx: Pick<QueryCtx, "db">, id: Id<"checklist">) {
  const item = await ctx.db.get(id);
  if (!item) throw new ConvexError({ code: "NOT_FOUND" as const, message: "Checklist item not found" });
  return item;
}

export const setDone = ownerMutation({
  args: { id: v.id("checklist"), done: v.boolean() },
  handler: async (ctx, { id, done }) => {
    await itemOrThrow(ctx, id);
    await ctx.db.patch(id, { status: done ? "done" : "open", doneAt: done ? Date.now() : null });
  },
});

/** Removes an item. The reviewer's are kept as dismissed, so they aren't suggested again. */
export const dismiss = ownerMutation({
  args: { id: v.id("checklist") },
  handler: async (ctx, { id }) => {
    const item = await itemOrThrow(ctx, id);
    if (item.source === "owner") await ctx.db.delete(id);
    else await ctx.db.patch(id, { status: "dismissed" });
  },
});

export const add = ownerMutation({
  args: {
    task: v.string(),
    kind: checklistKind,
    helps: v.array(v.id("opportunities")),
    doBy: v.union(v.number(), v.null()),
  },
  handler: async (ctx, { task, kind, helps, doBy }) => {
    const text = task.trim();
    if (!text) throw new ConvexError({ code: "INVALID" as const, message: "Write the task first" });
    if (text.length > 200)
      throw new ConvexError({ code: "INVALID" as const, message: "Keep the task under 200 characters" });
    const key = textKey(text);
    const existing = (await ctx.db.query("checklist").collect()).find((i) => i.key === key);
    if (existing && existing.status !== "dismissed")
      throw new ConvexError({ code: "INVALID" as const, message: "That's already on the checklist" });
    if (existing) await ctx.db.delete(existing._id);
    for (const id of helps)
      if (!(await ctx.db.get(id)))
        throw new ConvexError({ code: "NOT_FOUND" as const, message: "Opportunity not found" });
    return await ctx.db.insert("checklist", {
      task: text,
      detail: "",
      kind,
      priority: "high",
      helps: [...new Set(helps)],
      via: null,
      doBy,
      doByText: "",
      source: "owner",
      status: "open",
      doneAt: null,
      key,
      updatedAt: Date.now(),
    });
  },
});

/** The opportunities an item can be linked to, for the add form. */
export const choices = ownerQuery({
  args: {},
  handler: async (ctx) =>
    (await candidates(ctx))
      .map((o) => ({ id: o._id, title: o.title, organization: o.organization }))
      .sort((a, b) => a.title.localeCompare(b.title)),
});
