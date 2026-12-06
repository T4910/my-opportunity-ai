import { ConvexError, v, type Infer } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { ownerMutation, ownerQuery } from "./lib/owner";
import {
  applyMethod,
  assessment,
  fact,
  intake,
  opportunityKind,
  opportunityStatus,
  outcome,
  reportField,
} from "./schema";
import { canonicalUrl } from "./model/text";
import { resolveFailure } from "./failures";
import { enqueueIntake } from "./runs";
import {
  compareForList,
  findSeen,
  isSettled,
  searchOpportunities,
  skipResearchFor,
  statusSummary,
} from "./model/lookup";
import type { SeenCard } from "./model/telegram";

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
  intake,
  statusChangedAt: v.number(),
});
export type OpportunityDraft = Infer<typeof opportunityDraft>;

/** Both cycles known and different: a scholarship's 2028 round is not its 2027 one, even on the same page. */
const otherCycle = (a: number | null, b: number | null) => a !== null && b !== null && a !== b;

/** The saved opportunity with the same official page (same cycle), else the same name|organisation|cycle key. */
async function findExisting(
  ctx: Pick<MutationCtx, "db">,
  officialUrl: string | null,
  dedupeKey: string,
  cycleYear: number | null,
): Promise<Doc<"opportunities"> | null> {
  if (officialUrl) {
    const byUrl = (
      await ctx.db
        .query("opportunities")
        .withIndex("by_officialUrl", (q) => q.eq("officialUrl", officialUrl))
        .collect()
    ).find((o) => !otherCycle(o.cycleYear, cycleYear));
    if (byUrl) return byUrl;
  }
  return ctx.db
    .query("opportunities")
    .withIndex("by_dedupeKey", (q) => q.eq("dedupeKey", dedupeKey))
    .first();
}

const ACTIVE_STATUSES = new Set<Doc<"opportunities">["status"]>(["captured", "researched", "assessed"]);

type Intake = Doc<"opportunities">["intake"];
const MAX_EARLIER_INTAKES = 10;
const sameIntake = (a: Intake, b: Intake) =>
  a.source === b.source && a.text === b.text && a.imageStorageId === b.imageStorageId;

/** The new message becomes the intake; the previous one moves to the history (a repeat is not recorded twice). */
function withIntake(existing: Doc<"opportunities">, incoming: Intake) {
  const earlierIntakes = existing.earlierIntakes ?? [];
  if (sameIntake(existing.intake, incoming)) return { intake: existing.intake, earlierIntakes };
  return { intake: incoming, earlierIntakes: [...earlierIntakes, existing.intake].slice(-MAX_EARLIER_INTAKES) };
}

/**
 * Inserts or updates by official URL / dedupe key. The lookup and the write
 * happen in this one mutation, which Convex runs serializably, so two workers
 * saving the same opportunity at once cannot create two rows.
 */
export const saveFromPipeline = internalMutation({
  /** `targetId`: a retry of research for that opportunity, which it updates. */
  args: { draft: opportunityDraft, targetId: v.optional(v.id("opportunities")) },
  handler: async (ctx, { draft, targetId }): Promise<Id<"opportunities">> => {
    const officialUrl = draft.officialUrl ? canonicalUrl(draft.officialUrl) : null;
    const status: Doc<"opportunities">["status"] = draft.assessment ? "assessed" : "captured";
    // A target in another cycle (Research again found next year's round) gets a row of its own.
    const target = targetId ? await ctx.db.get(targetId) : null;
    const existing =
      (target && !otherCycle(target.cycleYear, draft.cycleYear) ? target : null) ??
      (await findExisting(ctx, officialUrl, draft.dedupeKey, draft.cycleYear));
    // Scored now, so research no longer needs retrying.
    if (existing && draft.assessment) await resolveFailure(ctx, "research", { opportunityId: existing._id });
    if (existing) {
      const existingId = existing._id;
      if (!draft.assessment && existing.assessment) {
        // A failed re-research must not wipe an earlier researched record.
        await ctx.db.patch(existingId, {
          sources: [...new Set([...existing.sources, ...draft.sources])],
          ...withIntake(existing, draft.intake),
        });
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
        ...withIntake(existing, draft.intake),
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
      .sort(compareForList);
  },
});

export const get = ownerQuery({
  args: { id: v.id("opportunities") },
  handler: async (ctx, { id }) => {
    const o = await ctx.db.get(id);
    if (!o) return null;
    // What started research on it, oldest first, with a link to each screenshot.
    const origins = await Promise.all(
      [...(o.earlierIntakes ?? []), o.intake].map(async ({ source, text, receivedAt, imageStorageId }) => ({
        source,
        text,
        receivedAt: receivedAt ?? null,
        imageUrl: imageStorageId ? await ctx.storage.getUrl(imageStorageId) : null,
      })),
    );
    return { ...o, origins };
  },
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

// ---- "have I seen this?" (model/lookup.ts) -----------------------------------

const toSeenCard = (o: Doc<"opportunities">): SeenCard => ({
  id: o._id,
  title: o.title,
  organization: o.organization,
  summary: statusSummary(o),
  settled: isSettled(o),
});

/**
 * For each candidate in a post, the saved opportunity it already is when it
 * shouldn't be researched again (else null). One read of the table per post.
 */
export const seenFor = internalQuery({
  args: {
    candidates: v.array(
      v.object({
        title: v.string(),
        organization: v.string(),
        urls: v.array(v.string()),
        deadlineIso: v.union(v.string(), v.null()),
      }),
    ),
  },
  handler: async (ctx, { candidates }): Promise<Array<SeenCard | null>> => {
    const rows = await ctx.db.query("opportunities").collect();
    const now = Date.now();
    return candidates.map((candidate) => {
      const match = findSeen(candidate, rows);
      return match && skipResearchFor(match, now) ? toSeenCard(match) : null;
    });
  },
});

/**
 * A post that turned out to be an opportunity already saved: kept under its
 * "What started this", as a new research run would have done.
 */
export const attachIntake = internalMutation({
  args: { ids: v.array(v.id("opportunities")), intake },
  handler: async (ctx, { ids, intake: incoming }) => {
    for (const id of ids) {
      const o = await ctx.db.get(id);
      if (o) await ctx.db.patch(id, withIntake(o, incoming));
    }
  },
});

/** `/find <words>` in Telegram: saved opportunities matching the words, with where the owner stands. */
export const lookup = internalQuery({
  args: { query: v.string() },
  handler: async (ctx, { query }): Promise<Array<SeenCard>> => {
    const rows = await ctx.db.query("opportunities").collect();
    return searchOpportunities(query, rows).map(toSeenCard);
  },
});

/**
 * "Research again" on an already-seen opportunity: a new intake run about this
 * one opportunity (name, organisation, link, summary), not the whole post it
 * came from, which may have listed others.
 */
export const researchAgain = internalMutation({
  args: { id: v.id("opportunities"), telegramChatId: v.union(v.number(), v.null()) },
  handler: async (ctx, { id, telegramChatId }) => {
    const o = await ctx.db.get(id);
    if (!o) return null;
    const link = o.officialUrl ?? o.applyMethod.url;
    const text = [`${o.title}${o.organization ? ` — ${o.organization}` : ""}`, link, o.summary]
      .filter(Boolean)
      .join("\n");
    await enqueueIntake(ctx, {
      source: "telegram",
      text,
      telegramChatId,
      telegramFileId: null,
      imageStorageId: null,
      forceResearch: true,
      targetId: id,
    });
    return { title: o.title };
  },
});
