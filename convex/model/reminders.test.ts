import { describe, expect, it } from "vite-plus/test";
import type { Id } from "../_generated/dataModel";
import {
  DEFAULT_SETTINGS,
  dueFollowUps,
  dueReminders,
  formatDigest,
  formatReminder,
  lagosDay,
  lagosWeekday,
  normalizeOffsets,
  type ReminderOpportunity,
} from "./reminders";

const DAY = 86_400_000;
// 2026-12-07 07:00 UTC = 08:00 Monday in Lagos.
const NOW = Date.UTC(2026, 11, 7, 7, 0);
const endOfLagosDay = (daysAhead: number) => Date.UTC(2026, 11, 7 + daysAhead, 22, 59, 59);

const opp = (id: string, patch: Partial<ReminderOpportunity> = {}): ReminderOpportunity => ({
  _id: id as Id<"opportunities">,
  title: `Opp ${id}`,
  organization: "Org",
  status: "assessed",
  deadline: endOfLagosDay(10),
  deadlineVerified: true,
  deadlineText: "",
  appliedAt: null,
  followUpSentAt: null,
  preparedAt: undefined,
  score: 60,
  ...patch,
});

describe("dueReminders", () => {
  const offsets = DEFAULT_SETTINGS.reminderOffsets;

  it("sends only the tightest offset reached", () => {
    const due = dueReminders([opp("a", { deadline: endOfLagosDay(5) })], [], offsets, NOW);
    expect(due.map((d) => [d.offset, d.days])).toEqual([[7, 5]]);
  });

  it("does not repeat a reminder for the same deadline, but does if the deadline moves", () => {
    const o = opp("a", { deadline: endOfLagosDay(3) });
    const log = [{ opportunityId: o._id, offset: 3, deadline: o.deadline! }];
    expect(dueReminders([o], log, offsets, NOW)).toEqual([]);
    const moved = { ...o, deadline: endOfLagosDay(2) };
    expect(dueReminders([moved], log, offsets, NOW).map((d) => d.offset)).toEqual([3]);
  });

  it("covers deadline day and skips applied, closed and undated opportunities", () => {
    const due = dueReminders(
      [
        opp("today", { deadline: endOfLagosDay(0) }),
        opp("applied", { status: "applied", deadline: endOfLagosDay(1) }),
        opp("closed", { deadline: endOfLagosDay(-1) }),
        opp("undated", { deadline: null }),
        opp("far", { deadline: endOfLagosDay(60) }),
      ],
      [],
      offsets,
      NOW,
    );
    expect(due.map((d) => [d.opportunity._id, d.offset])).toEqual([["today", 0]]);
  });

  it("normalizes offsets", () => {
    expect(normalizeOffsets([3, 3, -1, 1.5, 200, 14])).toEqual([14, 3]);
  });
});

describe("dueFollowUps", () => {
  it("nudges once, after the configured days", () => {
    const rows = [
      opp("old", { status: "applied", appliedAt: NOW - 15 * DAY }),
      opp("new", { status: "applied", appliedAt: NOW - 3 * DAY }),
      opp("done", { status: "applied", appliedAt: NOW - 30 * DAY, followUpSentAt: NOW - DAY }),
    ];
    expect(dueFollowUps(rows, 14, NOW).map((o) => o._id)).toEqual(["old"]);
  });
});

describe("formatting", () => {
  it("uses Lagos days", () => {
    expect(lagosDay(Date.UTC(2026, 11, 6, 23, 30))).toBe("2026-12-07");
    expect(lagosWeekday(NOW)).toBe(1);
  });

  it("offers to prepare an unprepared application", () => {
    const message = formatReminder({ opportunity: opp("a"), offset: 1, days: 1 }, "https://s.example", NOW);
    expect(message.text).toContain("Due tomorrow");
    expect(message.buttons[0]).toEqual([
      { text: "✍️ Prepare", callback_data: "draft:a" },
      { text: "🗓 Save for later", callback_data: "later:a" },
    ]);
    expect(message.text).toContain(
      '\n\n<a href="https://s.example/opportunities/a">[Open]</a> · <a href="https://s.example/opportunities/a?do=prepare">[Prepare]</a> · <a href="https://s.example/opportunities/a?do=later">[Save for later]</a>',
    );
  });

  it("digests what is due within four weeks", () => {
    const digest = formatDigest(
      [
        opp("soon", { deadline: endOfLagosDay(2) }),
        opp("later", { deadline: endOfLagosDay(40) }),
        opp("x", { status: "applied" }),
      ],
      NOW,
      "https://s.example",
    );
    expect(digest?.text).toContain('<a href="https://s.example/opportunities/soon">[Open]</a>');
    expect(digest?.text).toContain("Opp soon");
    expect(digest?.text).not.toContain("Opp later");
    expect(digest?.text).toContain("2 assessed · 1 applied");
    expect(formatDigest([], NOW)).toBeNull();
  });
});
