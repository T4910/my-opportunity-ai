import { ConvexError, v, type Infer } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { ownerMutation, ownerQuery } from "./lib/owner";
import {
  applyMethod,
  assessment,
  fact,
  intakeSource,
  opportunityKind,
  opportunityStatus,
  outcome,
  reportField,
} from "./schema";
import { canonicalUrl } from "./model/text";

/** What the pipeline produces for one opportunity. */
export const opportunityDraft = v.object({
  title: v.string(),
  organization: v.string(),
  kind: opportunityKind,
  summary: v.string(),
  location: v.string(),
  officialUrl: v.union(v.string(), v.null()),
  deadline: v.union(v.number(), v.null()),
  deadlineText: v.string(),
  deadlineVerified: v.boolean(),
  cycleYear: v.union(v.number(), v.null()),
  funding: v.string(),
  facts: v.array(fact),
  requiredDocuments: v.array(v.string()),
  applyMethod,
  assessment: v.union(assessment, v.null()),
  sources: v.array(v.string()),
  /** Report fields (summary, funding…) no fetched page backs up. */
  unverifiedFields: v.array(reportField),
  dedupeKey: v.string(),
  intake: v.object({
    source: intakeSource,
    text: v.string(),
    imageStorageId: v.union(v.id("_storage"), v.null()),
  }),
  statusChangedAt: v.number(),
});
export type OpportunityDraft = Infer<typeof opportunityDraft>;

/** The saved opportunity with the same official page, else the same name|organisation|cycle key. */
async function findExisting(
  ctx: Pick<MutationCtx, "db">,
  officialUrl: string | null,
  dedupeKey: string,
): Promise<Doc<"opportunities"> | null> {
  if (officialUrl) {
    const byUrl = await ctx.db
      .query("opportunities")
      .withIndex("by_officialUrl", (q) => q.eq("officialUrl", officialUrl))
      .first();
    if (byUrl) return byUrl;
  }
  return ctx.db
    .query("opportunities")
    .withIndex("by_dedupeKey", (q) => q.eq("dedupeKey", dedupeKey))
    .first();
}

const ACTIVE_STATUSES = new Set<Doc<"opportunities">["status"]>(["captured", "researched", "assessed"]);

/**
 * Inserts or updates by official URL / dedupe key. The lookup and the write
 * happen in this one mutation, which Convex runs serializably, so two workers
 * saving the same opportunity at once cannot create two rows.
 */
export const saveFromPipeline = internalMutation({
  args: { draft: opportunityDraft },
  handler: async (ctx, { draft }): Promise<Id<"opportunities">> => {
    const officialUrl = draft.officialUrl ? canonicalUrl(draft.officialUrl) : null;
    const status: Doc<"opportunities">["status"] = draft.assessment ? "assessed" : "captured";
    const existing = await findExisting(ctx, officialUrl, draft.dedupeKey);
    if (existing) {
      const existingId = existing._id;
      if (!draft.assessment && existing.assessment) {
        // A failed re-research must not wipe an earlier researched record.
        await ctx.db.patch(existingId, { sources: [...new Set([...existing.sources, ...draft.sources])] });
        return existingId;
      }
      // Re-research refreshes facts but never moves an opportunity the user
      // has progressed (preparing, applied…) back to "assessed".
      const keepStatus = !ACTIVE_STATUSES.has(existing.status);
      await ctx.db.patch(existingId, {
        ...draft,
        officialUrl: officialUrl ?? existing.officialUrl,
        assessment: draft.assessment ?? existing.assessment,
        status: keepStatus ? existing.status : status,
        statusChangedAt: keepStatus ? existing.statusChangedAt : draft.statusChangedAt,
        sources: [...new Set([...existing.sources, ...draft.sources])],
      });
      return existingId;
    }
    return await ctx.db.insert("opportunities", {
      ...draft,
      officialUrl,
      status,
      outcome: null,
      applySheet: [],
      prefilledFormUrl: null,
      gmailDraftId: null,
      draft: null,
      appliedAt: null,
      followUpSentAt: null,
    });
  },
});

export async function changeStatus(
  ctx: MutationCtx,
  id: Id<"opportunities">,
  status: Doc<"opportunities">["status"],
  result: Doc<"opportunities">["outcome"] = null,
) {
  const opportunity = await ctx.db.get(id);
  if (!opportunity) throw new ConvexError({ code: "NOT_FOUND" as const, message: "Opportunity not found" });
  const now = Date.now();
  await ctx.db.patch(id, {
    status,
    statusChangedAt: now,
    outcome: status === "outcome" ? result : null,
    appliedAt: status === "applied" ? (opportunity.appliedAt ?? now) : opportunity.appliedAt,
  });
  return opportunity;
}

export const setStatusInternal = internalMutation({
  args: { id: v.id("opportunities"), status: opportunityStatus },
  handler: async (ctx, { id, status }) => {
    const opportunity = await changeStatus(ctx, id, status);
    return { title: opportunity.title };
  },
});

/** Resolve a short id typed in Telegram (`/skip k57…`) to a document. */
export const resolveId = internalQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const normalized = ctx.db.normalizeId("opportunities", id.trim());
    if (!normalized) return null;
    return (await ctx.db.get(normalized))?._id ?? null;
  },
});

// ---- web ---------------------------------------------------------------

export const list = ownerQuery({
  args: { status: v.optional(opportunityStatus) },
  handler: async (ctx, { status }) => {
    const rows = status
      ? await ctx.db
          .query("opportunities")
          .withIndex("by_status", (q) => q.eq("status", status))
          .collect()
      : await ctx.db.query("opportunities").collect();
    return rows
      .map((o) => ({
        _id: o._id,
        _creationTime: o._creationTime,
        title: o.title,
        organization: o.organization,
        kind: o.kind,
        status: o.status,
        deadline: o.deadline,
        deadlineVerified: o.deadlineVerified,
        score: o.assessment?.score ?? null,
        verdict: o.assessment?.verdict ?? null,
      }))
      .sort((a, b) => (a.deadline ?? Number.MAX_SAFE_INTEGER) - (b.deadline ?? Number.MAX_SAFE_INTEGER));
  },
});

export const get = ownerQuery({
  args: { id: v.id("opportunities") },
  handler: async (ctx, { id }) => ctx.db.get(id),
});

export const setStatus = ownerMutation({
  args: { id: v.id("opportunities"), status: opportunityStatus, outcome: v.optional(outcome) },
  handler: async (ctx, { id, status, outcome: result }) => {
    await changeStatus(ctx, id, status, result ?? null);
  },
});

const OPEN_STATUSES: ReadonlyArray<Doc<"opportunities">["status"]> = [
  "captured",
  "researched",
  "assessed",
  "preparing",
  "applied",
  "interviewing",
];

/** Open opportunities for Telegram /list and /due, soonest deadline first. */
export const openSummary = internalQuery({
  args: { dueWithinMs: v.union(v.number(), v.null()), now: v.number() },
  handler: async (ctx, { dueWithinMs, now }) => {
    const rows: Array<Doc<"opportunities">> = [];
    for (const status of OPEN_STATUSES) {
      rows.push(
        ...(await ctx.db
          .query("opportunities")
          .withIndex("by_status", (q) => q.eq("status", status))
          .collect()),
      );
    }
    return rows
      .filter(
        (o) => dueWithinMs === null || (o.deadline !== null && o.deadline >= now && o.deadline <= now + dueWithinMs),
      )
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
      }));
  },
});
