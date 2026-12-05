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
    const ids = onlyId
      ? [onlyId]
      : (await ctx.runQuery(internal.discovery.activeSources, {})).map((s: Doc<"watchSources">) => s._id);
    if (ids.length === 0) return;

    const cards: Array<OpportunityCard> = [];
    const problems: Array<string> = [];
    let attempted = 0;
    let remaining = 0;
    for (const id of ids) {
      const budget = DAILY_LIMIT - attempted;
      if (budget <= 0) break;
      // Claiming makes overlapping runs (cron + "check now") skip a source in progress.
      const source = await ctx.runMutation(internal.discovery.claim, { id, now: Date.now() });
      if (!source) continue;
      let error: string | null = null;
      let seenKeys: Array<string> | null = null;
      try {
        // Attempts are charged as research starts, so a source that fails
        // part-way still uses up its share of the daily budget.
        const charge = (n: number) => void (attempted += n);
        const result = await runApp(ctx, discoverFromSource(source, budget, charge).pipe(Effect.result));
        if (result._tag === "Success") {
          cards.push(...result.success.cards);
          problems.push(...result.success.failures);
          remaining += result.success.remaining;
          seenKeys = result.success.seenKeys;
        } else {
          error = result.failure.message;
        }
      } catch (defect) {
        error = defect instanceof Error ? defect.message : String(defect);
      } finally {
        if (error) problems.push(`${source.label}: ${error}`);
        await ctx.runMutation(internal.discovery.recordCheck, { id, checkedAt: Date.now(), error, seenKeys });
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
