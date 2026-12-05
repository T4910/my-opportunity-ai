/**
 * Deadline reminders, the weekly digest and follow-up nudges: which to send
 * and what they say. Pure; convex/reminders.ts does the I/O.
 */
import type { Doc, Id } from "../_generated/dataModel";
import { daysUntil, deadlineLabel, formatDate, type InlineButton, type OutgoingMessage } from "./telegram";
import { escapeHtml } from "./text";

export type ReminderSettings = Pick<
  Doc<"settings">,
  "reminderOffsets" | "reminderHourUtc" | "digestWeekday" | "followUpDays"
>;

/** 08:00 in Lagos (UTC+1, no DST), Monday digest, follow-up two weeks after applying. */
export const DEFAULT_SETTINGS: ReminderSettings = {
  reminderOffsets: [28, 14, 7, 3, 1, 0],
  reminderHourUtc: 7,
  digestWeekday: 1,
  followUpDays: 14,
};

const DAY = 24 * 60 * 60 * 1000;
const LAGOS_OFFSET_MS = 60 * 60 * 1000;
export const DIGEST_WINDOW_DAYS = 28;

/** Statuses that still have a deadline to meet. */
const BEFORE_APPLYING = new Set<Doc<"opportunities">["status"]>(["captured", "researched", "assessed", "preparing"]);
const OPEN = new Set<Doc<"opportunities">["status"]>([...BEFORE_APPLYING, "applied", "interviewing"]);

export type ReminderOpportunity = Pick<
  Doc<"opportunities">,
  | "_id"
  | "title"
  | "organization"
  | "status"
  | "deadline"
  | "deadlineVerified"
  | "deadlineText"
  | "appliedAt"
  | "followUpSentAt"
  | "preparedAt"
> & { score: number | null };

export type LoggedReminder = { opportunityId: Id<"opportunities">; offset: number; deadline: number };

export type DueReminder = { opportunity: ReminderOpportunity; offset: number; days: number };

/** The Lagos calendar day, e.g. "2026-12-05", used to run the daily job once. */
export function lagosDay(now: number): string {
  return new Date(now + LAGOS_OFFSET_MS).toISOString().slice(0, 10);
}

export function lagosWeekday(now: number): number {
  return new Date(now + LAGOS_OFFSET_MS).getUTCDay();
}

/** Clean, sorted, de-duplicated offsets in 0..90. */
export function normalizeOffsets(offsets: ReadonlyArray<number>): Array<number> {
  return [...new Set(offsets.filter((o) => Number.isInteger(o) && o >= 0 && o <= 90))].sort((a, b) => b - a);
}

/**
 * For each opportunity not yet applied to, the tightest offset the deadline
 * has reached, unless that reminder was already sent for this deadline. An
 * opportunity captured 5 days out gets the 7-day reminder once, not the 28-,
 * 14- and 7-day ones together.
 */
export function dueReminders(
  opportunities: ReadonlyArray<ReminderOpportunity>,
  log: ReadonlyArray<LoggedReminder>,
  offsets: ReadonlyArray<number>,
  now: number,
): Array<DueReminder> {
  const sorted = normalizeOffsets(offsets);
  const due: Array<DueReminder> = [];
  for (const o of opportunities) {
    if (!BEFORE_APPLYING.has(o.status) || o.deadline === null) continue;
    const days = daysUntil(o.deadline, now);
    if (days < 0) continue;
    const offset = sorted.filter((off) => days <= off).at(-1);
    if (offset === undefined) continue;
    const sent = log.some((l) => l.opportunityId === o._id && l.offset === offset && l.deadline === o.deadline);
    if (!sent) due.push({ opportunity: o, offset, days });
  }
  return due.sort((a, b) => a.days - b.days);
}

export function dueFollowUps(
  opportunities: ReadonlyArray<ReminderOpportunity>,
  followUpDays: number,
  now: number,
): Array<ReminderOpportunity> {
  return opportunities.filter(
    (o) =>
      o.status === "applied" &&
      o.appliedAt !== null &&
      o.followUpSentAt === null &&
      now - o.appliedAt >= followUpDays * DAY,
  );
}

function link(siteUrl: string, id: string, suffix = ""): InlineButton | null {
  return siteUrl ? { text: suffix ? "🚀 Apply" : "📋 Open", url: `${siteUrl}/opportunities/${id}${suffix}` } : null;
}

export function formatReminder(r: DueReminder, siteUrl: string, now: number): OutgoingMessage {
  const o = r.opportunity;
  const urgency = r.days === 0 ? "🚨 Due today" : r.days === 1 ? "⏰ Due tomorrow" : `⏰ Due in ${r.days} days`;
  const nextStep =
    o.status === "preparing" || o.preparedAt !== undefined
      ? "Your application is prepared. Review it and submit."
      : "Not prepared yet.";
  const id = o._id;
  const first: Array<InlineButton> = [];
  if (o.preparedAt === undefined) first.push({ text: "✍️ Prepare application", callback_data: `draft:${id}` });
  const open = link(siteUrl, id);
  const apply = link(siteUrl, id, "?go=apply");
  if (open) first.push(open);
  if (apply && o.preparedAt !== undefined) first.push(apply);
  return {
    text: [
      `${urgency}: <b>${escapeHtml(o.title)}</b>${o.organization ? ` — ${escapeHtml(o.organization)}` : ""}`,
      `${deadlineLabel(o, now)}${o.score !== null ? ` · <code>${o.score}/100</code>` : ""}`,
      nextStep,
    ].join("\n"),
    buttons: [
      first,
      [
        { text: "⏭ Skip", callback_data: `skip:${id}` },
        { text: "✅ Mark applied", callback_data: `applied:${id}` },
      ],
    ],
  };
}

export function formatFollowUp(o: ReminderOpportunity, siteUrl: string): OutgoingMessage {
  const since = o.appliedAt === null ? "" : ` on ${formatDate(o.appliedAt)}`;
  const open = link(siteUrl, o._id);
  return {
    text: [
      `📬 Follow up? You applied to <b>${escapeHtml(o.title)}</b>${o.organization ? ` — ${escapeHtml(o.organization)}` : ""}${since}.`,
      "If you haven't heard back, a short polite follow-up email is usually fine now.",
    ].join("\n"),
    buttons: open ? [[open]] : [],
  };
}

/** The Monday digest: deadlines in the next four weeks and where things stand. */
export function formatDigest(opportunities: ReadonlyArray<ReminderOpportunity>, now: number): OutgoingMessage | null {
  const open = opportunities.filter((o) => OPEN.has(o.status));
  if (open.length === 0) return null;
  const upcoming = open
    .filter(
      (o) =>
        BEFORE_APPLYING.has(o.status) &&
        o.deadline !== null &&
        daysUntil(o.deadline, now) >= 0 &&
        daysUntil(o.deadline, now) <= DIGEST_WINDOW_DAYS,
    )
    .sort((a, b) => (a.deadline ?? 0) - (b.deadline ?? 0));
  const counts = new Map<string, number>();
  for (const o of open) counts.set(o.status, (counts.get(o.status) ?? 0) + 1);
  const summary = [...counts.entries()].map(([status, n]) => `${n} ${status}`).join(" · ");
  const lines = upcoming
    .slice(0, 15)
    .map(
      (o) =>
        `• <b>${escapeHtml(o.title)}</b> — ${deadlineLabel(o, now)}${o.status === "preparing" ? " · prepared" : ""}`,
    );
  return {
    text: [
      "🗓 <b>This week</b>",
      summary,
      "",
      upcoming.length
        ? `<b>Due in the next ${DIGEST_WINDOW_DAYS} days</b>`
        : `Nothing due in the next ${DIGEST_WINDOW_DAYS} days.`,
      ...lines,
      ...(upcoming.length > 15 ? [`…and ${upcoming.length - 15} more (/due)`] : []),
    ].join("\n"),
    buttons: [],
  };
}
