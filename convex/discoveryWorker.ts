"use node";

import { v } from "convex/values";
import { Effect } from "effect";
import { internalAction } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { optionalEnv } from "./lib/env";
import { formatRunResult, type OpportunityCard } from "./model/telegram";
import { escapeHtml, truncate } from "./model/text";
import { discoverFromSource } from "./pipeline/discovery";
import { Notifier } from "./services/Notifier";
import { runApp } from "./services/runtime";

/** New opportunities researched per run, across all sources. */
export const DAILY_LIMIT = 6;

export const run = internalAction({
  args: { onlyId: v.optional(v.id("watchSources")) },
  handler: async (ctx, { onlyId }) => {
    const sources: Array<Doc<"watchSources">> = onlyId
      ? [await ctx.runQuery(internal.discovery.getSource, { id: onlyId })].filter((s): s is Doc<"watchSources"> => !!s)
      : await ctx.runQuery(internal.discovery.activeSources, {});
    if (sources.length === 0) return;

    const cards: Array<OpportunityCard> = [];
    const problems: Array<string> = [];
    let remaining = 0;
    for (const source of sources) {
      const budget = DAILY_LIMIT - cards.length;
      if (budget <= 0) break;
      const result = await runApp(ctx, discoverFromSource(source, budget).pipe(Effect.result));
      const checkedAt = Date.now();
      if (result._tag === "Success") {
        cards.push(...result.success.cards);
        problems.push(...result.success.failures);
        remaining += result.success.remaining;
        await ctx.runMutation(internal.discovery.recordCheck, {
          id: source._id,
          checkedAt,
          error: null,
          seenKeys: result.success.seenKeys,
        });
      } else {
        problems.push(`${source.label}: ${result.failure.message}`);
        await ctx.runMutation(internal.discovery.recordCheck, {
          id: source._id,
          checkedAt,
          error: result.failure.message,
          seenKeys: null,
        });
      }
    }

    const chatId = Number(optionalEnv("TELEGRAM_OWNER_CHAT_ID") ?? Number.NaN);
    if (!Number.isFinite(chatId) || (cards.length === 0 && problems.length === 0 && !onlyId)) return;
    const siteUrl = optionalEnv("SITE_URL")?.replace(/\/+$/, "") ?? "";
    const now = Date.now();
    const header = cards.length
      ? `🔭 <b>Discovery</b>: ${cards.length} new${remaining ? ` (${remaining} more next time)` : ""}`
      : "🔭 <b>Discovery</b>: nothing new.";
    await runApp(
      ctx,
      Effect.gen(function* () {
        const notifier = yield* Notifier;
        const send = (text: string, buttons: Parameters<typeof notifier.send>[1]["buttons"] = []) =>
          notifier.send(chatId, { text, buttons }).pipe(Effect.ignore);
        yield* send(header);
        if (cards.length) for (const m of formatRunResult(cards, siteUrl, now)) yield* send(m.text, m.buttons);
        if (problems.length) yield* send(`⚠️ ${escapeHtml(truncate(problems.join("\n"), 800))}`);
      }),
    );
  },
});
