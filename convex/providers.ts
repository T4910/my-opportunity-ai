import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { ownerMutation, ownerQuery } from "./lib/owner";
import { logError } from "./failures";
import { optionalEnv } from "./lib/env";
import {
  DEFAULT_CHAINS,
  LLM_TASKS,
  PROVIDER_KEY_ENV,
  PROVIDERS,
  SERVICE_KEYS,
  cleanChain,
  llmKey,
  monthKey,
  withRecommendedFallbacks,
} from "./model/providers";
import { llmTask, providerName } from "./schema";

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
  args: {
    key: v.string(),
    ok: v.boolean(),
    error: v.union(v.string(), v.null()),
    /** For the error log: what the call was for and how it failed. */
    detail: v.optional(v.object({ label: v.string(), kind: v.string(), status: v.union(v.number(), v.null()) })),
  },
  handler: async (ctx, { key, ok, error, detail }) => {
    const now = Date.now();
    if (!ok)
      await logError(ctx, {
        scope: key,
        label: detail?.label ?? "",
        kind: detail?.kind ?? "failed",
        status: detail?.status ?? null,
        message: error ?? "",
      });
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

// ---- settings page ----------------------------------------------------------

/** Chains, which providers have keys, this month's usage and active cooldowns. */
export const overview = ownerQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }) => {
    const month = monthKey(now);
    const usage = new Map(
      (await ctx.db.query("usage").collect()).filter((u) => u.month === month).map((u) => [u.key, u]),
    );
    const cooldowns = new Map(
      (await ctx.db.query("cooldowns").collect()).filter((c) => c.until > now).map((c) => [c.key, c]),
    );
    const status = (key: string) => {
      const u = usage.get(key);
      const c = cooldowns.get(key);
      return {
        key,
        calls: u?.calls ?? 0,
        failures: u?.failures ?? 0,
        lastError: u?.lastError ?? null,
        cooldownUntil: c?.until ?? null,
        cooldownReason: c?.reason ?? null,
      };
    };
    const saved = new Map((await ctx.db.query("providerChains").collect()).map((r) => [r.task, r.entries]));
    return {
      month,
      providers: PROVIDERS.map((p) => ({
        provider: p,
        env: PROVIDER_KEY_ENV[p],
        configured: optionalEnv(PROVIDER_KEY_ENV[p]) !== null,
      })),
      tasks: LLM_TASKS.map((task) => {
        const entries = saved.get(task) ?? [...DEFAULT_CHAINS[task]];
        return {
          task,
          custom: saved.has(task),
          entries: entries.map((e) => ({ ...e, ...status(llmKey(e)) })),
        };
      }),
      services: SERVICE_KEYS.map((s) => ({
        ...status(s.key),
        label: s.label,
        configured: s.env === null || optionalEnv(s.env) !== null,
      })),
    };
  },
});

export const saveChain = ownerMutation({
  args: { task: llmTask, entries: v.array(v.object({ provider: providerName, model: v.string() })) },
  handler: async (ctx, { task, entries }) => {
    const result = cleanChain(entries);
    if ("error" in result) throw new ConvexError({ code: "INVALID" as const, message: result.error });
    const row = await ctx.db
      .query("providerChains")
      .withIndex("by_task", (q) => q.eq("task", task))
      .unique();
    if (row) await ctx.db.patch(row._id, { entries: result.entries });
    else await ctx.db.insert("providerChains", { task, entries: result.entries });
  },
});

/**
 * One-off: in chains the user saved, drops retired models and appends the
 * recommended OpenRouter fallbacks. Returns what changed.
 */
export const applyRecommendedFallbacks = internalMutation({
  args: {},
  handler: async (ctx) => {
    const changed: Array<{ task: string; entries: Array<string> }> = [];
    for (const row of await ctx.db.query("providerChains").collect()) {
      const entries = withRecommendedFallbacks(row.task, row.entries);
      if (entries.map(llmKey).join() === row.entries.map(llmKey).join()) continue;
      await ctx.db.patch(row._id, { entries });
      changed.push({ task: row.task, entries: entries.map(llmKey) });
    }
    return changed;
  },
});

export const resetChain = ownerMutation({
  args: { task: llmTask },
  handler: async (ctx, { task }) => {
    const row = await ctx.db
      .query("providerChains")
      .withIndex("by_task", (q) => q.eq("task", task))
      .unique();
    if (row) await ctx.db.delete(row._id);
  },
});

export const clearCooldown = ownerMutation({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const row = await ctx.db
      .query("cooldowns")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (row) await ctx.db.delete(row._id);
  },
});
