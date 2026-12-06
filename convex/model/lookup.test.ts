import { describe, expect, it } from "vite-plus/test";
import type { Id } from "../_generated/dataModel";
import {
  compareForList,
  findSeen,
  isSettled,
  RECHECK_AFTER_MS,
  searchOpportunities,
  skipResearchFor,
  statusSummary,
  type LookupRow,
} from "./lookup";
import { formatFind, formatRunResult, formatSeen, parseCallback, parseCommand } from "./telegram";
import { dedupeKey } from "./text";

const NOW = Date.UTC(2026, 11, 6, 12);
const DAY = 86_400_000;

const row = (over: Partial<LookupRow> = {}): LookupRow => {
  const title = over.title ?? "Chevening Scholarship";
  const organization = over.organization ?? "UK Government";
  return {
    _id: "opp1" as Id<"opportunities">,
    _creationTime: NOW - 60 * DAY,
    title,
    organization,
    status: "assessed",
    outcome: null,
    officialUrl: "https://www.chevening.org/scholarships/",
    applyMethod: { type: "portal", email: null, url: "https://apply.chevening.org" },
    dedupeKey: dedupeKey({ title, organization, cycleYear: 2027 }),
    assessment: {
      score: 72,
      verdict: "possible",
      reasons: ["No IELTS on file"],
      requirements: [],
      referral: "no",
      suggestedTrack: null,
      assessedAt: NOW - 3 * DAY,
    },
    appliedAt: null,
    statusChangedAt: NOW - 3 * DAY,
    preparedAt: undefined,
    deadline: null,
    review: undefined,
    cycleYear: 2027,
    ...over,
  };
};

describe("statusSummary", () => {
  it("says where the owner stands, in plain words", () => {
    expect(statusSummary(row({ status: "applied", appliedAt: Date.UTC(2026, 2, 3, 12) }))).toBe(
      "You applied on 3 Mar 2026.",
    );
    expect(statusSummary(row({ status: "skipped", statusChangedAt: Date.UTC(2026, 10, 1, 12) }))).toBe(
      "You skipped it on 1 Nov 2026.",
    );
    expect(statusSummary(row())).toBe("Checked on 3 Dec 2026: 72/100 (possible). Nothing done yet.");
    expect(
      statusSummary(
        row({
          assessment: { ...row().assessment!, verdict: "ineligible", reasons: ["Needs 2 years' work experience"] },
        }),
      ),
    ).toBe("I told you you're ineligible (Needs 2 years' work experience).");
    expect(statusSummary(row({ status: "preparing" }))).toBe("You're preparing it.");
    expect(statusSummary(row({ status: "outcome", outcome: "rejected" }))).toBe("You applied and were not accepted.");
    expect(statusSummary(row({ status: "captured", assessment: null }))).toMatch(/isn't scored yet/);
  });
});

describe("searchOpportunities", () => {
  const rows = [
    row(),
    row({
      _id: "opp2" as Id<"opportunities">,
      title: "MSc Artificial Intelligence",
      organization: "University of Edinburgh",
    }),
  ];
  it("matches word prefixes in title and organisation", () => {
    expect(searchOpportunities("chevening", rows).map((r) => r._id)).toEqual(["opp1"]);
    expect(searchOpportunities("edinburgh msc", rows).map((r) => r._id)).toEqual(["opp2"]);
    expect(searchOpportunities("artif intel", rows).map((r) => r._id)).toEqual(["opp2"]);
    expect(searchOpportunities("mastercard foundation", rows)).toEqual([]);
    expect(searchOpportunities("   ", rows)).toEqual([]);
  });
});

describe("findSeen", () => {
  it("matches by official page (with the name or organisation to back it), then by name and organisation", () => {
    const rows = [row()];
    const page = ["http://chevening.org/scholarships"];
    expect(findSeen({ title: "Chevening Scholarships 2027", organization: "", urls: page }, rows)).toBe(rows[0]);
    expect(findSeen({ title: "Awards", organization: "UK Government", urls: page }, rows)).toBe(rows[0]);
    // A shared page or portal alone doesn't make two awards the same.
    expect(findSeen({ title: "Marshall Scholarship", organization: "", urls: page }, rows)).toBeNull();
    expect(
      findSeen({ title: "Chevening Scholarship x", organization: "", urls: ["https://apply.chevening.org/"] }, rows),
    ).toBeNull();
    expect(findSeen({ title: "The Chevening Scholarship", organization: "UK Government", urls: [] }, rows)).toBe(
      rows[0],
    );
    // A blank organisation on either side still matches the name.
    expect(findSeen({ title: "Chevening Scholarship", organization: "", urls: [] }, rows)).toBe(rows[0]);
    expect(findSeen({ title: "Chevening Scholarship", organization: "Someone Else", urls: [] }, rows)).toBeNull();
    expect(findSeen({ title: "Commonwealth Scholarship", organization: "UK Government", urls: [] }, rows)).toBeNull();
  });
});

describe("new cycles", () => {
  it("doesn't call a later year's post the one already saved", () => {
    const rows = [row({ status: "applied", deadline: Date.UTC(2027, 10, 5) })];
    const post = { title: "Chevening Scholarship", organization: "UK Government", urls: [] };
    expect(findSeen({ ...post, deadlineIso: "2027-11-05" }, rows)).toBe(rows[0]);
    expect(findSeen({ ...post, deadlineIso: "2028-11-05" }, rows)).toBeNull();
    expect(findSeen({ ...post, deadlineIso: null }, rows)).toBe(rows[0]);
  });

  it("researches again once the deadline has passed, unless you applied", () => {
    const closed = { deadline: NOW - DAY };
    expect(skipResearchFor(row({ ...closed, status: "skipped" }), NOW)).toBe(false);
    expect(skipResearchFor(row({ ...closed, status: "later" }), NOW)).toBe(false);
    expect(skipResearchFor(row({ ...closed, status: "applied" }), NOW)).toBe(true);
  });
});

describe("review fixes", () => {
  const post = { title: "Chevening Scholarship", organization: "UK Government", urls: [] };

  it("compares the post's deadline with the saved deadline, not the intake year", () => {
    // 2027 intake, closing November 2026; the next round closes November 2027.
    const rows = [row({ status: "applied", cycleYear: 2027, deadline: Date.UTC(2026, 10, 5) })];
    expect(findSeen({ ...post, deadlineIso: "2027-11-05" }, rows)).toBeNull();
    expect(findSeen({ ...post, deadlineIso: "2026-11-05" }, rows)).toBe(rows[0]);
  });

  it("an older round doesn't hide the current one", () => {
    const old = row({
      _id: "old" as Id<"opportunities">,
      deadline: Date.UTC(2025, 10, 5),
      statusChangedAt: NOW - 400 * DAY,
    });
    const current = row({ _id: "cur" as Id<"opportunities">, status: "applied", deadline: Date.UTC(2026, 10, 5) });
    expect(findSeen({ ...post, deadlineIso: "2026-11-05" }, [old, current])?._id).toBe("cur");
  });

  it("an expired outcome without an application isn't treated as applied", () => {
    const closed = { deadline: NOW - DAY, status: "outcome" as const };
    expect(skipResearchFor(row({ ...closed, outcome: "expired", appliedAt: null }), NOW)).toBe(false);
    expect(skipResearchFor(row({ ...closed, outcome: "rejected" }), NOW)).toBe(true);
  });

  it("covers every status in plain words", () => {
    expect(statusSummary(row({ status: "interviewing", appliedAt: Date.UTC(2026, 2, 3, 12) }))).toBe(
      "You applied on 3 Mar 2026 and are interviewing.",
    );
    expect(statusSummary(row({ status: "preparing", preparedAt: Date.UTC(2026, 10, 30, 12) }))).toBe(
      "You're preparing it; the application was drafted on 30 Nov 2026.",
    );
    expect(statusSummary(row({ status: "outcome", outcome: "accepted" }))).toBe("You applied and were accepted.");
    expect(statusSummary(row({ status: "outcome", outcome: "expired" }))).toBe("It expired before you applied.");
    expect(statusSummary(row({ status: "researched", assessment: null }))).toBe(
      "Researched, not scored. Nothing done yet.",
    );
  });
});

describe("skipResearchFor", () => {
  it("skips decided-on, ineligible or recently checked opportunities", () => {
    expect(skipResearchFor(row({ status: "applied" }), NOW)).toBe(true);
    expect(skipResearchFor(row({ status: "later" }), NOW)).toBe(true);
    expect(skipResearchFor(row(), NOW)).toBe(true);
    const old = row({ assessment: { ...row().assessment!, assessedAt: NOW - RECHECK_AFTER_MS - DAY } });
    expect(skipResearchFor(old, NOW)).toBe(false);
    expect(isSettled(old)).toBe(false);
    expect(isSettled(row({ assessment: { ...row().assessment!, verdict: "ineligible" } }))).toBe(true);
    // Saved unscored (research failed): research again.
    expect(skipResearchFor(row({ status: "captured", assessment: null }), NOW)).toBe(false);
  });
});

describe("Telegram: /find and already seen", () => {
  const card = {
    id: "opp1",
    title: "Chevening <Scholarship>",
    organization: "UK Gov",
    summary: "You applied on 3 Mar 2026.",
    settled: true,
  };

  it("parses /find and the research-again button", () => {
    expect(parseCommand("/find chevening uk")).toEqual({ name: "find", text: "chevening uk" });
    expect(parseCommand("/find")).toEqual({ name: "find", text: "" });
    expect(parseCallback("rr:opp1")).toEqual({ kind: "research", opportunityId: "opp1" });
  });

  it("says it has seen the opportunity, with where things stand and a research-again button", () => {
    const m = formatSeen(card, "https://site.example");
    expect(m.text).toBe(
      `👀 You've already seen this: <b>Chevening &lt;Scholarship&gt;</b> — UK Gov\nYou applied on 3 Mar 2026.\n\n<a href="https://site.example/opportunities/opp1">[Open]</a>`,
    );
    expect(m.buttons).toEqual([[{ text: "🔄 Research again", callback_data: "rr:opp1" }]]);
    expect(formatSeen({ ...card, settled: false }, "").buttons[0]).toHaveLength(2);
  });

  it("puts seen messages before new results, and alone when nothing was new", () => {
    expect(formatRunResult([], "", NOW, [card])).toHaveLength(1);
    expect(formatRunResult([], "", NOW, [card])[0]!.text).toMatch(/^👀/);
    expect(formatRunResult([], "", NOW)[0]!.text).toMatch(/couldn't find/);
  });

  it("lists many seen items in one message that fits Telegram, with fields cut before escaping", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      ...card,
      id: `k${String(i).padStart(31, "0")}`,
      title: "T".repeat(500),
      organization: "O".repeat(200),
      summary: "x".repeat(900),
    }));
    const site = "https://my-opportunity-ai.vercel.app";
    const messages = formatRunResult([], site, NOW, many);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.text.length).toBeLessThan(4096);
    expect(messages[0]!.text).toMatch(/…and 4 more\.$/);
    expect(messages[0]!.buttons).toHaveLength(5);
    expect(formatFind("x", many.slice(0, 5), site).text.length).toBeLessThan(4096);
    // Escaping happens after the cut, so an entity is never split.
    const amp = formatSeen({ ...card, title: "&".repeat(500) }, "").text;
    expect(amp).toContain("&amp;&amp;…</b>");
  });

  it("formats /find replies, including nothing found", () => {
    expect(formatFind("chevening", [card], "").text).toBe(
      "🔎 Found 1 match for “chevening”\n\n<b>Chevening &lt;Scholarship&gt;</b> — UK Gov\nYou applied on 3 Mar 2026.",
    );
    expect(formatFind("nope", [], "").text).toMatch(/^Nothing saved matches “nope”/);
    expect(formatFind("", [], "").text).toMatch(/\/find chevening/);
  });
});

describe("compareForList", () => {
  it("puts the best chances first and ineligible last", () => {
    const rows = [
      { id: "inel", verdict: "ineligible", score: 30, deadline: 1 },
      { id: "unl", verdict: "unlikely", score: 12, deadline: 1 },
      { id: "none", verdict: null, score: null, deadline: 1 },
      { id: "pos", verdict: "possible", score: 55, deadline: 1 },
      { id: "str", verdict: "strong", score: 85, deadline: 1 },
      { id: "unl2", verdict: "unlikely", score: 30, deadline: 5 },
      { id: "unl3", verdict: "unlikely", score: 30, deadline: 2 },
    ];
    expect([...rows].sort(compareForList).map((r) => r.id)).toEqual([
      "str",
      "pos",
      "unl3",
      "unl2",
      "unl",
      "none",
      "inel",
    ]);
  });
});
