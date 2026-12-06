/** Watch sources for discovery: storage and the settings page. */
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { ownerMutation, ownerQuery } from "./lib/owner";
import { canonicalUrl } from "./model/text";
import { mergeSeen } from "./pipeline/discovery";
import { logError } from "./failures";

export const MAX_SOURCES = 15;
/** A check that started this long ago is assumed dead and can be claimed again. */
export const CLAIM_TTL_MS = 30 * 60 * 1000;

const claimed = (s: { checkingSince?: number | null }, now: number) =>
  s.checkingSince != null && now - s.checkingSince < CLAIM_TTL_MS;

export const activeSources = internalQuery({
  args: {},
  handler: async (ctx) =>
    (await ctx.db.query("watchSources").collect())
      .filter((s) => s.active)
      .sort((a, b) => (a.lastCheckedAt ?? 0) - (b.lastCheckedAt ?? 0)),
});

/** Marks a source as being checked; null if missing or another check holds it. */
export const claim = internalMutation({
  args: { id: v.id("watchSources"), now: v.number() },
  handler: async (ctx, { id, now }) => {
    const source = await ctx.db.get(id);
    if (!source || claimed(source, now)) return null;
    await ctx.db.patch(id, { checkingSince: now });
    return { url: source.url, label: source.label, seenKeys: source.seenKeys };
  },
});

export const recordCheck = internalMutation({
  args: {
    id: v.id("watchSources"),
    checkedAt: v.number(),
    error: v.union(v.string(), v.null()),
    seenKeys: v.union(v.array(v.string()), v.null()),
  },
  handler: async (ctx, { id, checkedAt, error, seenKeys }) => {
    const source = await ctx.db.get(id);
    if (!source) return;
    if (error)
      await logError(ctx, {
        scope: "task:discovery",
        label: source.label || source.url,
        kind: "failed",
        message: error,
      });
    await ctx.db.patch(id, {
      lastCheckedAt: checkedAt,
      lastError: error,
      checkingSince: null,
      // Union with what is stored now, so nothing seen is ever forgotten.
      ...(seenKeys ? { seenKeys: mergeSeen(source.seenKeys, seenKeys) } : {}),
    });
  },
});

// ---- settings page ----------------------------------------------------------

export const list = ownerQuery({
  args: {},
  handler: async (ctx) =>
    (await ctx.db.query("watchSources").collect()).map(({ seenKeys, checkingSince, ...s }) => ({
      ...s,
      seen: seenKeys.length,
      checking: claimed({ checkingSince }, Date.now()),
    })),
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
    const source = await ctx.db.get(id);
    if (!source) throw new ConvexError({ code: "NOT_FOUND" as const, message: "Source not found" });
    if (claimed(source, Date.now())) {
      throw new ConvexError({ code: "BUSY" as const, message: "Already checking that page" });
    }
    await ctx.scheduler.runAfter(0, internal.discoveryWorker.run, { onlyId: id });
  },
});
