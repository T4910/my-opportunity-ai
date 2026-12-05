import { ConvexError, v } from "convex/values";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { ownerMutation, ownerQuery } from "./lib/owner";
import { compileProfile, cvTracks, emptyProfile, type Profile } from "./model/profile";
import { documentKind, profileFields } from "./schema";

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
    const track = args.kind === "cv" && args.track?.trim() ? args.track.trim().toLowerCase() : null;
    return await ctx.db.insert("documents", {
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
  },
});

export const updateDocument = ownerMutation({
  args: {
    id: v.id("documents"),
    title: v.string(),
    track: v.union(v.string(), v.null()),
    summary: v.union(v.string(), v.null()),
  },
  handler: async (ctx, { id, title, track, summary }) => {
    const doc = await ctx.db.get(id);
    if (!doc) throw new ConvexError({ code: "NOT_FOUND" as const, message: "Document not found" });
    await ctx.db.patch(id, {
      title: title.trim() || doc.title,
      track: doc.kind === "cv" && track?.trim() ? track.trim().toLowerCase() : null,
      summary: summary?.trim() ? summary.trim() : null,
    });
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
        url: await ctx.storage.getUrl(d.storageId),
      })),
    );
  },
});
