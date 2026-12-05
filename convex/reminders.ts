/**
 * Daily reminders, the weekly digest and follow-up nudges.
 *
 * An hourly cron calls `remindersWorker.tick`. `claimDaily` decides, in one
 * transaction, whether this hour is the configured one and today has not run
 * yet, then logs every reminder it hands back. Logging before sending means a
 * crash can drop a reminder but never sends one twice.
 */
import { ConvexError, v } from "convex/values";
import { internalMutation, type QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { ownerMutation, ownerQuery } from "./lib/owner";
import {
  DEFAULT_SETTINGS,
  dueFollowUps,
  dueReminders,
  lagosDay,
  lagosWeekday,
  normalizeOffsets,
  type ReminderOpportunity,
  type ReminderSettings,
} from "./model/reminders";

const TRACKED: ReadonlyArray<Doc<"opportunities">["status"]> = [
  "captured",
  "researched",
  "assessed",
  "preparing",
  "applied",
  "interviewing",
];

export async function loadSettings(
  ctx: Pick<QueryCtx, "db">,
): Promise<ReminderSettings & { lastDailyRunDay?: string }> {
  const row = await ctx.db.query("settings").first();
  return row ?? DEFAULT_SETTINGS;
}

async function trackedOpportunities(ctx: Pick<QueryCtx, "db">): Promise<Array<ReminderOpportunity>> {
  const rows: Array<Doc<"opportunities">> = [];
  for (const status of TRACKED) {
    rows.push(
      ...(await ctx.db
        .query("opportunities")
        .withIndex("by_status", (q) => q.eq("status", status))
        .collect()),
    );
  }
  return rows.map((o) => ({
    _id: o._id,
    title: o.title,
    organization: o.organization,
    status: o.status,
    deadline: o.deadline,
    deadlineVerified: o.deadlineVerified,
    deadlineText: o.deadlineText,
    appliedAt: o.appliedAt,
    followUpSentAt: o.followUpSentAt,
    preparedAt: o.preparedAt,
    score: o.assessment?.score ?? null,
  }));
}

/**
 * Returns null unless this is the configured hour and today hasn't run.
 * `force` skips both checks (the "send now" button and tests).
 */
export const claimDaily = internalMutation({
  args: { now: v.number(), force: v.boolean() },
  handler: async (ctx, { now, force }) => {
    const settings = await loadSettings(ctx);
    const today = lagosDay(now);
    if (!force) {
      if (new Date(now).getUTCHours() !== settings.reminderHourUtc) return null;
      if (settings.lastDailyRunDay === today) return null;
    }
    const row = await ctx.db.query("settings").first();
    if (row) await ctx.db.patch(row._id, { lastDailyRunDay: today });
    else await ctx.db.insert("settings", { ...DEFAULT_SETTINGS, lastDailyRunDay: today });

    const opportunities = await trackedOpportunities(ctx);
    const log = [];
    for (const o of opportunities) {
      log.push(
        ...(await ctx.db
          .query("reminderLog")
          .withIndex("by_opportunity_offset", (q) => q.eq("opportunityId", o._id))
          .collect()),
      );
    }
    const reminders = dueReminders(opportunities, log, settings.reminderOffsets, now);
    for (const r of reminders) {
      await ctx.db.insert("reminderLog", {
        opportunityId: r.opportunity._id,
        offset: r.offset,
        deadline: r.opportunity.deadline!,
        sentAt: now,
      });
    }
    const followUps = dueFollowUps(opportunities, settings.followUpDays, now);
    for (const o of followUps) await ctx.db.patch(o._id, { followUpSentAt: now });

    return {
      reminders,
      followUps,
      digest: force || lagosWeekday(now) === settings.digestWeekday ? opportunities : null,
    };
  },
});

/** Drops log rows for opportunities that no longer exist. */
export const pruneLog = internalMutation({
  args: {},
  handler: async (ctx) => {
    for (const row of await ctx.db.query("reminderLog").collect()) {
      if (!(await ctx.db.get(row.opportunityId))) await ctx.db.delete(row._id);
    }
  },
});

// ---- settings page --------------------------------------------------------

export const getSettings = ownerQuery({
  args: {},
  handler: async (ctx) => {
    const { reminderOffsets, reminderHourUtc, digestWeekday, followUpDays } = await loadSettings(ctx);
    return { reminderOffsets, reminderHourUtc, digestWeekday, followUpDays };
  },
});

export const saveSettings = ownerMutation({
  args: {
    reminderOffsets: v.array(v.number()),
    reminderHourUtc: v.number(),
    digestWeekday: v.number(),
    followUpDays: v.number(),
  },
  handler: async (ctx, args) => {
    const offsets = normalizeOffsets(args.reminderOffsets);
    const invalid =
      !Number.isInteger(args.reminderHourUtc) ||
      args.reminderHourUtc < 0 ||
      args.reminderHourUtc > 23 ||
      !Number.isInteger(args.digestWeekday) ||
      args.digestWeekday < 0 ||
      args.digestWeekday > 6 ||
      !Number.isInteger(args.followUpDays) ||
      args.followUpDays < 1 ||
      args.followUpDays > 90;
    if (invalid)
      throw new ConvexError({ code: "INVALID" as const, message: "Check the hour, weekday and follow-up days" });
    const values = { ...args, reminderOffsets: offsets };
    const row = await ctx.db.query("settings").first();
    if (row) await ctx.db.patch(row._id, values);
    else await ctx.db.insert("settings", values);
  },
});
