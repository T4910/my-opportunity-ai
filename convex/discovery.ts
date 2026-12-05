/** Watch sources for discovery: storage and the settings page. */
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { ownerMutation, ownerQuery } from "./lib/owner";
import { canonicalUrl } from "./model/text";

export const MAX_SOURCES = 15;

export const activeSources = internalQuery({
  args: {},
  handler: async (ctx) =>
    (await ctx.db.query("watchSources").collect())
      .filter((s) => s.active)
      .sort((a, b) => (a.lastCheckedAt ?? 0) - (b.lastCheckedAt ?? 0)),
});

export const getSource = internalQuery({
  args: { id: v.id("watchSources") },
  handler: async (ctx, { id }) => ctx.db.get(id),
});

export const recordCheck = internalMutation({
  args: {
    id: v.id("watchSources"),
    checkedAt: v.number(),
    error: v.union(v.string(), v.null()),
    seenKeys: v.union(v.array(v.string()), v.null()),
  },
  handler: async (ctx, { id, checkedAt, error, seenKeys }) => {
    if (!(await ctx.db.get(id))) return;
    await ctx.db.patch(id, { lastCheckedAt: checkedAt, lastError: error, ...(seenKeys ? { seenKeys } : {}) });
  },
});

// ---- settings page ----------------------------------------------------------

export const list = ownerQuery({
  args: {},
  handler: async (ctx) =>
    (await ctx.db.query("watchSources").collect()).map(({ seenKeys, ...s }) => ({ ...s, seen: seenKeys.length })),
});

export const add = ownerMutation({
  args: { url: v.string(), label: v.string() },
  handler: async (ctx, { url, label }) => {
    const canonical = canonicalUrl(url.trim());
    if (!canonical) throw new ConvexError({ code: "INVALID" as const, message: "Enter a full https:// link" });
    const all = await ctx.db.query("watchSources").collect();
    if (all.some((s) => s.url === canonical)) {
      throw new ConvexError({ code: "INVALID" as const, message: "Already watching that page" });
    }
    if (all.length >= MAX_SOURCES) {
      throw new ConvexError({ code: "INVALID" as const, message: `Watch at most ${MAX_SOURCES} pages` });
    }
    return ctx.db.insert("watchSources", {
      url: canonical,
      label: label.trim() || new URL(canonical).hostname,
      active: true,
      lastCheckedAt: null,
      lastError: null,
      seenKeys: [],
    });
  },
});

export const setActive = ownerMutation({
  args: { id: v.id("watchSources"), active: v.boolean() },
  handler: async (ctx, { id, active }) => {
    if (await ctx.db.get(id)) await ctx.db.patch(id, { active });
  },
});

export const remove = ownerMutation({
  args: { id: v.id("watchSources") },
  handler: async (ctx, { id }) => {
    if (await ctx.db.get(id)) await ctx.db.delete(id);
  },
});

/** Checks one source now, in the background; results arrive in Telegram. */
export const checkNow = ownerMutation({
  args: { id: v.id("watchSources") },
  handler: async (ctx, { id }) => {
    if (!(await ctx.db.get(id))) throw new ConvexError({ code: "NOT_FOUND" as const, message: "Source not found" });
    await ctx.scheduler.runAfter(0, internal.discoveryWorker.run, { onlyId: id });
  },
});
