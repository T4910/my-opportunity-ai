/**
 * Data access for preparing applications (see pipeline/apply.ts) and the
 * entry points that start a preparation from the web app or Telegram.
 */
import { chooseCoverLetter } from "./model/apply";
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { STALE_RUN_MS } from "./runs";
import { ownerMutation, ownerQuery } from "./lib/owner";
import { compileProfile } from "./model/profile";
import { placeholderValues } from "./model/placeholders";
import type { ApplyContext } from "./pipeline/apply";
import { applyField } from "./schema";
import { loadProfile } from "./vault";

const MAX_SAMPLES = 3;

export const context = internalQuery({
  args: { id: v.id("opportunities") },
  handler: async (ctx, { id }): Promise<ApplyContext | null> => {
    const o = await ctx.db.get(id);
    if (!o) return null;
    const profile = await loadProfile(ctx);
    const documents = await ctx.db.query("documents").collect();
    const stories = await ctx.db.query("stories").collect();
    const sources = await ctx.db.query("linkedSources").collect();
    const referees = await ctx.db.query("referees").collect();
    const samples = await ctx.db.query("writingSamples").order("desc").take(MAX_SAMPLES);
    return {
      opportunity: {
        _id: o._id,
        title: o.title,
        organization: o.organization,
        kind: o.kind,
        status: o.status,
        summary: o.summary,
        location: o.location,
        officialUrl: o.officialUrl,
        deadlineText: o.deadlineText,
        funding: o.funding,
        facts: o.facts,
        requiredDocuments: o.requiredDocuments,
        applyMethod: o.applyMethod,
        assessment: o.assessment,
        unverifiedFields: o.unverifiedFields,
      },
      profile: compileProfile({ profile, documents, stories, sources }),
      styleTraits: profile.styleTraits,
      samples: samples.map((s) => s.text),
      coverLetter: (() => {
        const letters = documents.filter((d): d is typeof d & { text: string } => d.kind === "coverLetter" && !!d.text);
        const chosen = chooseCoverLetter(letters, o.kind);
        return chosen ? { title: chosen.title, text: chosen.text } : null;
      })(),
      documents: documents.map((d) => ({
        id: d._id,
        kind: d.kind,
        title: d.title,
        track: d.track,
        fileName: d.fileName,
      })),
      placeholders: placeholderValues(profile, referees),
    };
  },
});

export const documentFile = internalQuery({
  args: { id: v.id("documents") },
  handler: async (ctx, { id }) => {
    const doc = await ctx.db.get(id);
    return doc ? { storageId: doc.storageId, fileName: doc.fileName, mimeType: doc.mimeType } : null;
  },
});

const EARLY_STATUSES = new Set(["captured", "researched", "assessed"]);

export const save = internalMutation({
  args: {
    id: v.id("opportunities"),
    draft: v.union(
      v.object({
        to: v.string(),
        subject: v.string(),
        body: v.string(),
        attachmentIds: v.array(v.id("documents")),
        flags: v.array(v.string()),
        createdAt: v.number(),
      }),
      v.null(),
    ),
    gmailDraftId: v.union(v.string(), v.null()),
    prefilledFormUrl: v.union(v.string(), v.null()),
    applySheet: v.array(applyField),
    flags: v.array(v.string()),
  },
  handler: async (ctx, { id, flags, ...prepared }) => {
    const o = await ctx.db.get(id);
    if (!o) return null;
    const now = Date.now();
    await ctx.db.patch(id, {
      ...prepared,
      applyFlags: flags,
      preparedAt: now,
      ...(EARLY_STATUSES.has(o.status) ? { status: "preparing" as const, statusChangedAt: now } : {}),
    });
    return null;
  },
});

// ---- starting a preparation -------------------------------------------------

export async function enqueuePrepare(
  ctx: MutationCtx,
  input: { opportunityId: Id<"opportunities">; source: "web" | "telegram"; telegramChatId: number | null },
): Promise<Id<"runs">> {
  const o = await ctx.db.get(input.opportunityId);
  if (!o) throw new ConvexError({ code: "NOT_FOUND" as const, message: "Opportunity not found" });
  const active = await ctx.db
    .query("runs")
    .withIndex("by_kind_status", (q) => q.eq("kind", "draft").eq("status", "running"))
    .collect();
  const queued = await ctx.db
    .query("runs")
    .withIndex("by_kind_status", (q) => q.eq("kind", "draft").eq("status", "queued"))
    .collect();
  const now = Date.now();
  const existing = [...active, ...queued].find((r) => r.opportunityIds.includes(input.opportunityId));
  if (existing) {
    const startedAt = existing.startedAt ?? existing._creationTime;
    if (now - startedAt < STALE_RUN_MS) return existing._id;
    // A worker that died without closing its run must not block preparation forever.
    await ctx.db.patch(existing._id, { status: "failed", error: "timed out", finishedAt: now });
  }

  const runId = await ctx.db.insert("runs", {
    kind: "draft",
    status: "queued",
    source: input.source,
    input: { text: "", imageStorageId: null, telegramFileId: null },
    telegramChatId: input.telegramChatId,
    opportunityIds: [input.opportunityId],
    error: null,
    startedAt: null,
    finishedAt: null,
  });
  await ctx.scheduler.runAfter(0, internal.applyWorker.processRun, { runId });
  return runId;
}

export const prepare = ownerMutation({
  args: { id: v.id("opportunities") },
  handler: async (ctx, { id }) => enqueuePrepare(ctx, { opportunityId: id, source: "web", telegramChatId: null }),
});

export const prepareFromTelegram = internalMutation({
  args: { id: v.id("opportunities"), chatId: v.number() },
  handler: async (ctx, { id, chatId }) =>
    enqueuePrepare(ctx, { opportunityId: id, source: "telegram", telegramChatId: chatId }),
});

/** The latest preparation run for one opportunity, for the web page's status line. */
export const latestRun = ownerQuery({
  args: { id: v.id("opportunities") },
  handler: async (ctx, { id }) => {
    const recent = await ctx.db.query("runs").order("desc").take(100);
    const run = recent.find((r) => r.kind === "draft" && r.opportunityIds.includes(id));
    return run ? { status: run.status, error: run.error, finishedAt: run.finishedAt } : null;
  },
});
