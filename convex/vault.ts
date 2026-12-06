import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { ownerMutation, ownerQuery } from "./lib/owner";
import { compileProfile, cvTracks, emptyProfile, type Profile } from "./model/profile";
import { canonicalUrl } from "./model/text";
import { isSensitivePlaceholder, placeholderValues } from "./model/placeholders";
import { mergeTraits } from "./pipeline/sources";
import { documentKind, profileFields } from "./schema";
import { logError, recordFailure, resolveFailure } from "./failures";

export async function loadProfile(ctx: Pick<QueryCtx, "db">): Promise<Profile> {
  const doc = await ctx.db.query("profile").first();
  if (!doc) return emptyProfile();
  const { _id, _creationTime, ...profile } = doc;
  return profile;
}

export const profileContext = internalQuery({
  args: {},
  handler: async (ctx) => {
    const profile = await loadProfile(ctx);
    const documents = await ctx.db.query("documents").collect();
    const stories = await ctx.db.query("stories").collect();
    const sources = await ctx.db.query("linkedSources").collect();
    const hasProfile = profile.fullName !== "" || profile.education.length > 0;
    return {
      compiled: hasProfile || documents.length ? compileProfile({ profile, documents, stories, sources }) : "",
      tracks: cvTracks(documents),
    };
  },
});

// ---- profile -------------------------------------------------------------

export const getProfile = ownerQuery({
  args: {},
  handler: async (ctx) => loadProfile(ctx),
});

export const saveProfile = ownerMutation({
  args: { profile: v.object(profileFields) },
  handler: async (ctx, { profile }) => {
    const existing = await ctx.db.query("profile").first();
    if (existing) await ctx.db.replace(existing._id, profile);
    else await ctx.db.insert("profile", profile);
  },
});

// ---- documents -----------------------------------------------------------

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export const generateUploadUrl = ownerMutation({
  args: {},
  handler: async (ctx) => ctx.storage.generateUploadUrl(),
});

export const addDocument = ownerMutation({
  args: {
    storageId: v.id("_storage"),
    kind: documentKind,
    title: v.string(),
    track: v.union(v.string(), v.null()),
    fileName: v.string(),
  },
  handler: async (ctx, args) => {
    const meta = await ctx.db.system.get(args.storageId);
    if (!meta) throw new ConvexError({ code: "NOT_FOUND" as const, message: "Upload not found" });
    if (meta.size > MAX_UPLOAD_BYTES) {
      await ctx.storage.delete(args.storageId);
      throw new ConvexError({ code: "TOO_LARGE" as const, message: "Files must be 15 MB or smaller" });
    }
    const track = tracked(args.kind) && args.track?.trim() ? args.track.trim().toLowerCase() : null;
    const id = await ctx.db.insert("documents", {
      storageId: args.storageId,
      kind: args.kind,
      title: args.title.trim() || args.fileName,
      track,
      fileName: args.fileName,
      mimeType: meta.contentType ?? "application/octet-stream",
      size: meta.size,
      text: null,
      summary: null,
    });
    if (args.kind === "coverLetter") await ctx.scheduler.runAfter(0, internal.documentWorker.read, { id });
    return id;
  },
});

/** CVs carry a track (frontend, research…); cover letters the kind of opportunity they're for. */
const tracked = (kind: string) => kind === "cv" || kind === "coverLetter";

export const documentForReading = internalQuery({
  args: { id: v.id("documents") },
  handler: async (ctx, { id }) => {
    const d = await ctx.db.get(id);
    return d ? { storageId: d.storageId, name: d.fileName, mimeType: d.mimeType } : null;
  },
});

/** What was read from a cover letter, so drafting can build on it. */
export const saveDocumentText = internalMutation({
  args: { id: v.id("documents"), text: v.union(v.string(), v.null()), error: v.union(v.string(), v.null()) },
  handler: async (ctx, { id, text, error }) => {
    const d = await ctx.db.get(id);
    if (!d) return;
    await ctx.db.patch(id, { text });
    if (error) await logError(ctx, { scope: "documents", label: `Read: ${d.title}`, kind: "read", message: error });
  },
});

/** Reads a cover letter again (e.g. after a failed read). */
export const readDocumentAgain = ownerMutation({
  args: { id: v.id("documents") },
  handler: async (ctx, { id }) => {
    await ctx.scheduler.runAfter(0, internal.documentWorker.read, { id });
  },
});

export const updateDocument = ownerMutation({
  args: {
    id: v.id("documents"),
    title: v.string(),
    kind: v.optional(documentKind),
    track: v.union(v.string(), v.null()),
    summary: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { id, title, kind: newKind, track, summary }) => {
    const doc = await ctx.db.get(id);
    if (!doc) throw new ConvexError({ code: "NOT_FOUND" as const, message: "Document not found" });
    const kind = newKind ?? doc.kind;
    await ctx.db.patch(id, {
      title: title.trim() || doc.title,
      kind,
      track: tracked(kind) && track?.trim() ? track.trim().toLowerCase() : null,
      summary: summary?.trim() ? summary.trim() : null,
    });
    if (kind === "coverLetter" && doc.text === null)
      await ctx.scheduler.runAfter(0, internal.documentWorker.read, { id });
  },
});

export const removeDocument = ownerMutation({
  args: { id: v.id("documents") },
  handler: async (ctx, { id }) => {
    const doc = await ctx.db.get(id);
    if (!doc) return;
    await ctx.storage.delete(doc.storageId);
    await ctx.db.delete(id);
  },
});

export const listDocuments = ownerQuery({
  args: {},
  handler: async (ctx) => {
    const docs = await ctx.db.query("documents").collect();
    return Promise.all(
      docs.map(async (d) => ({
        _id: d._id,
        kind: d.kind,
        title: d.title,
        track: d.track,
        fileName: d.fileName,
        size: d.size,
        summary: d.summary,
        read: d.text !== null,
        url: await ctx.storage.getUrl(d.storageId),
      })),
    );
  },
});

// ---- referees ------------------------------------------------------------

const refereeFields = {
  name: v.string(),
  title: v.string(),
  organization: v.string(),
  relationship: v.string(),
  email: v.string(),
  phone: v.string(),
  notes: v.string(),
};

export const listReferees = ownerQuery({
  args: {},
  handler: async (ctx) => ctx.db.query("referees").collect(),
});

export const saveReferee = ownerMutation({
  args: { id: v.union(v.id("referees"), v.null()), referee: v.object(refereeFields) },
  handler: async (ctx, { id, referee }) => {
    if (!referee.name.trim()) throw new ConvexError({ code: "INVALID" as const, message: "A referee needs a name" });
    const clean = Object.fromEntries(Object.entries(referee).map(([k, val]) => [k, val.trim()])) as typeof referee;
    if (id) {
      await ctx.db.patch(id, clean);
      return id;
    }
    return await ctx.db.insert("referees", clean);
  },
});

export const removeReferee = ownerMutation({
  args: { id: v.id("referees") },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id);
  },
});

// ---- linked sources --------------------------------------------------------

const sourceKind = v.union(
  v.literal("portfolio"),
  v.literal("blog"),
  v.literal("github"),
  v.literal("linkedin"),
  v.literal("scholar"),
  v.literal("other"),
);

export const listSources = ownerQuery({
  args: {},
  handler: async (ctx) => ctx.db.query("linkedSources").collect(),
});

/** Adds (or re-reads) a page and schedules ingestion. */
export const addSource = ownerMutation({
  args: { url: v.string(), kind: sourceKind },
  handler: async (ctx, { url, kind }) => {
    const canonical = canonicalUrl(url.trim());
    if (!canonical) throw new ConvexError({ code: "INVALID" as const, message: "Enter a full https:// link" });
    const existing = await ctx.db
      .query("linkedSources")
      .withIndex("by_url", (q) => q.eq("url", canonical))
      .first();
    const id =
      existing?._id ??
      (await ctx.db.insert("linkedSources", {
        url: canonical,
        kind,
        status: "pending",
        summary: null,
        error: null,
        lastFetchedAt: null,
      }));
    if (existing) await ctx.db.patch(id, { kind, status: "pending", error: null });
    await ctx.scheduler.runAfter(0, internal.sourceWorker.ingest, { sourceId: id });
    return id;
  },
});

export const removeSource = ownerMutation({
  args: { id: v.id("linkedSources") },
  handler: async (ctx, { id }) => {
    for (const sample of await ctx.db
      .query("writingSamples")
      .withIndex("by_source", (q) => q.eq("sourceId", id))
      .collect()) {
      await ctx.db.delete(sample._id);
    }
    if (await ctx.db.get(id)) await ctx.db.delete(id);
  },
});

export const getSource = internalQuery({
  args: { id: v.id("linkedSources") },
  handler: async (ctx, { id }) => {
    const source = await ctx.db.get(id);
    return source ? { url: source.url, kind: source.kind } : null;
  },
});

export const sourceIngested = internalMutation({
  args: {
    id: v.id("linkedSources"),
    title: v.string(),
    summary: v.string(),
    styleTraits: v.array(v.string()),
    sample: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { id, title, summary, styleTraits, sample }) => {
    const source = await ctx.db.get(id);
    if (!source) return;
    await ctx.db.patch(id, { status: "ok", summary, error: null, lastFetchedAt: Date.now() });
    await resolveFailure(ctx, "readSource", { sourceId: id });
    if (sample) {
      const old = await ctx.db
        .query("writingSamples")
        .withIndex("by_source", (q) => q.eq("sourceId", id))
        .collect();
      for (const s of old) await ctx.db.delete(s._id);
      await ctx.db.insert("writingSamples", { sourceId: id, title, url: source.url, text: sample });
    }
    if (styleTraits.length) {
      const profile = await ctx.db.query("profile").first();
      if (profile) await ctx.db.patch(profile._id, { styleTraits: mergeTraits(profile.styleTraits, styleTraits) });
      else await ctx.db.insert("profile", { ...emptyProfile(), styleTraits: mergeTraits([], styleTraits) });
    }
  },
});

export const sourceFailed = internalMutation({
  args: { id: v.id("linkedSources"), error: v.string() },
  handler: async (ctx, { id, error }) => {
    const source = await ctx.db.get(id);
    if (!source) return;
    await ctx.db.patch(id, { status: "failed", error, lastFetchedAt: Date.now() });
    await recordFailure(ctx, { task: "readSource", label: `Reading ${source.url}`, sourceId: id, error });
  },
});

// ---- writing samples -------------------------------------------------------

const MAX_SAMPLE_CHARS = 6_000;

export const listSamples = ownerQuery({
  args: {},
  handler: async (ctx) => ctx.db.query("writingSamples").order("desc").collect(),
});

/** A sample pasted by hand (an old cover letter, an essay). */
export const addSample = ownerMutation({
  args: { title: v.string(), text: v.string() },
  handler: async (ctx, { title, text }) => {
    const body = text.trim();
    if (body.split(/\s+/).length < 40) {
      throw new ConvexError({ code: "INVALID" as const, message: "Paste at least 40 words of your own writing" });
    }
    return await ctx.db.insert("writingSamples", {
      sourceId: null,
      title: title.trim() || "Pasted sample",
      url: null,
      text: body.slice(0, MAX_SAMPLE_CHARS),
    });
  },
});

export const removeSample = ownerMutation({
  args: { id: v.id("writingSamples") },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id);
  },
});

// ---- story bank ------------------------------------------------------------

const storyFields = {
  title: v.string(),
  prompt: v.string(),
  situation: v.string(),
  task: v.string(),
  action: v.string(),
  result: v.string(),
  tags: v.array(v.string()),
};

export const listStories = ownerQuery({
  args: {},
  handler: async (ctx) => ctx.db.query("stories").collect(),
});

export const saveStory = ownerMutation({
  args: { id: v.union(v.id("stories"), v.null()), story: v.object(storyFields) },
  handler: async (ctx, { id, story }) => {
    if (!story.title.trim()) throw new ConvexError({ code: "INVALID" as const, message: "A story needs a title" });
    const clean = {
      ...story,
      title: story.title.trim(),
      tags: story.tags.map((t) => t.trim().toLowerCase()).filter(Boolean),
    };
    if (id) {
      await ctx.db.patch(id, clean);
      return id;
    }
    return await ctx.db.insert("stories", clean);
  },
});

export const removeStory = ownerMutation({
  args: { id: v.id("stories") },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id);
  },
});

/** Sensitive values by placeholder name, for the Redactor. Internal only. */
export const sensitiveValues = internalQuery({
  args: {},
  handler: async (ctx): Promise<Record<string, string>> => {
    const values = placeholderValues(await loadProfile(ctx), await ctx.db.query("referees").collect());
    return Object.fromEntries(Object.entries(values).filter(([name]) => isSensitivePlaceholder(name)));
  },
});
