import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";

export const get = internalQuery({
  args: { url: v.string(), minFetchedAt: v.number() },
  handler: async (ctx, { url, minFetchedAt }) => {
    const row = await ctx.db
      .query("pageCache")
      .withIndex("by_url", (q) => q.eq("url", url))
      .unique();
    if (!row || row.fetchedAt < minFetchedAt) return null;
    return { url: row.url, title: row.title, text: row.text, via: row.via, fetchedAt: row.fetchedAt };
  },
});

export const put = internalMutation({
  args: { url: v.string(), title: v.string(), text: v.string(), via: v.string(), fetchedAt: v.number() },
  handler: async (ctx, page) => {
    const row = await ctx.db
      .query("pageCache")
      .withIndex("by_url", (q) => q.eq("url", page.url))
      .unique();
    if (row) await ctx.db.replace(row._id, page);
    else await ctx.db.insert("pageCache", page);
  },
});
