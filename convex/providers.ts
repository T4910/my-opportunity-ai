import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { DEFAULT_CHAINS, monthKey } from "./model/providers";
import { llmTask } from "./schema";

export const chainForTask = internalQuery({
  args: { task: llmTask },
  handler: async (ctx, { task }) => {
    const row = await ctx.db
      .query("providerChains")
      .withIndex("by_task", (q) => q.eq("task", task))
      .unique();
    return row?.entries ?? [...DEFAULT_CHAINS[task]];
  },
});

export const activeCooldowns = internalQuery({
  args: { keys: v.array(v.string()), now: v.number() },
  handler: async (ctx, { keys, now }) => {
    const active: Array<string> = [];
    for (const key of new Set(keys)) {
      const row = await ctx.db
        .query("cooldowns")
        .withIndex("by_key", (q) => q.eq("key", key))
        .unique();
      if (row && row.until > now) active.push(key);
    }
    return active;
  },
});

export const setCooldown = internalMutation({
  args: { key: v.string(), until: v.number(), reason: v.string() },
  handler: async (ctx, { key, until, reason }) => {
    const row = await ctx.db
      .query("cooldowns")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (row) await ctx.db.patch(row._id, { until: Math.max(until, row.until), reason });
    else await ctx.db.insert("cooldowns", { key, until, reason });
  },
});

export const recordUsage = internalMutation({
  args: { key: v.string(), ok: v.boolean(), error: v.union(v.string(), v.null()) },
  handler: async (ctx, { key, ok, error }) => {
    const now = Date.now();
    const month = monthKey(now);
    const row = await ctx.db
      .query("usage")
      .withIndex("by_key_month", (q) => q.eq("key", key).eq("month", month))
      .unique();
    if (row) {
      await ctx.db.patch(row._id, {
        calls: row.calls + 1,
        failures: row.failures + (ok ? 0 : 1),
        lastError: ok ? row.lastError : error,
        lastUsedAt: now,
      });
    } else {
      await ctx.db.insert("usage", { key, month, calls: 1, failures: ok ? 0 : 1, lastError: error, lastUsedAt: now });
    }
  },
});

export const cooldownList = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }) => {
    const rows = await ctx.db.query("cooldowns").collect();
    return rows.filter((r) => r.until > now).map((r) => ({ key: r.key, until: r.until, reason: r.reason }));
  },
});
