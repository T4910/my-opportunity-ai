import { describe, expect, it } from "vite-plus/test";
import type { Id } from "../_generated/dataModel";
import {
  applyTrackerEdit,
  dueForReview,
  emptyTracker,
  finalizeReview,
  reviewNews,
  trackerCost,
  trackerRequirements,
  trackerTodos,
  type Review,
  type ReviewCandidate,
} from "./review";
import type { ReviewOutput } from "./schemas";
import { actionLinks, formatReview, parseCallback, parseCommand } from "./telegram";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 6, 12);

const assessment = {
  score: 40,
  verdict: "possible" as const,
  reasons: [],
  referral: "no" as const,
  suggestedTrack: null,
  assessedAt: 1,
  requirements: [
    { text: "First Class degree", kind: "hard" as const, status: "met" as const, note: "" },
    { text: "IELTS 7.0", kind: "hard" as const, status: "unknown" as const, note: "No test on file" },
    { text: "Leadership", kind: "soft" as const, status: "unmet" as const, note: "" },
  ],
};

const output = (over: Partial<ReviewOutput> = {}): ReviewOutput => ({
  readiness: "close",
  chance: 55,
  summary: "Strong academics; needs IELTS.",
  todos: [
    { text: "IELTS 7.0+", detail: "Book a test before March.", priority: "high" },
    { text: "Reference letters", detail: "Ask two lecturers.", priority: "medium" },
  ],
  nextDeadline: { iso: "2027-03-01", text: "1 March 2027", sourceUrl: "https://uni.ac.uk/apply" },
  costs: {
    summary: "£80 fee; waiver for Nigerians",
    applicationFee: "£80",
    otherFees: "IELTS ~$250",
    waiver: "Waived for applicants from Nigeria",
    waiverApplies: "yes",
    sourceUrl: "https://uni.ac.uk/fees",
  },
  ...over,
});

describe("tracker requirements", () => {
  it("lays the owner's edits over the assessment, met ones last", () => {
    let tracker = applyTrackerEdit(undefined, { op: "removeRequirement", text: "leadership." });
    tracker = applyTrackerEdit(tracker, { op: "addRequirement", text: "Passport valid to 2028" });
    tracker = applyTrackerEdit(tracker, { op: "setRequirementMet", text: "ielts 7.0", met: true });
    const rows = trackerRequirements(assessment, tracker);
    expect(rows.map((r) => [r.text, r.met, r.own])).toEqual([
      ["Passport valid to 2028", false, true],
      ["First Class degree", true, false],
      ["IELTS 7.0", true, false],
    ]);
  });

  it("removing an owner-added requirement forgets it instead of hiding it", () => {
    let tracker = applyTrackerEdit(undefined, { op: "addRequirement", text: "Portfolio" });
    tracker = applyTrackerEdit(tracker, { op: "removeRequirement", text: "portfolio" });
    expect(tracker.requirementsAdded).toEqual([]);
    expect(tracker.requirementsRemoved).toEqual([]);
  });

  it("re-adding a removed requirement brings it back", () => {
    let tracker = applyTrackerEdit(undefined, { op: "removeRequirement", text: "Leadership" });
    tracker = applyTrackerEdit(tracker, { op: "addRequirement", text: "Leadership" });
    expect(trackerRequirements(assessment, tracker).filter((r) => r.text === "Leadership")).toHaveLength(1);
  });

  it("ignores empty texts", () => {
    expect(applyTrackerEdit(undefined, { op: "addTodo", text: "   " })).toEqual(emptyTracker());
  });
});

describe("tracker to-dos and cost", () => {
  const review = finalizeReview(output(), { fetchedUrls: [], todosRemoved: [], now: NOW });

  it("keeps the owner's to-dos and removals across re-reviews", () => {
    let tracker = applyTrackerEdit(undefined, { op: "removeTodo", text: "IELTS 7.0+" });
    tracker = applyTrackerEdit(tracker, { op: "addTodo", text: "Email Prof. Ade" });
    // A later review suggests IELTS again and something new.
    const rereview = finalizeReview(
      output({ todos: [...output().todos, { text: "Volunteer", detail: "", priority: "low" }] }),
      { fetchedUrls: [], todosRemoved: [], now: NOW },
    );
    expect(trackerTodos(rereview, tracker).map((t) => [t.text, t.own])).toEqual([
      ["Email Prof. Ade", true],
      ["Reference letters", false],
      ["Volunteer", false],
    ]);
  });

  it("shows the owner's cost note instead of the reviewer's while set", () => {
    expect(trackerCost(review, undefined)).toMatchObject({ text: "£80 fee; waiver for Nigerians", own: false });
    const tracker = applyTrackerEdit(undefined, { op: "setCostNote", note: "Paid already" });
    expect(trackerCost(review, tracker)).toMatchObject({ text: "Paid already", own: true });
    expect(trackerCost(review, applyTrackerEdit(tracker, { op: "setCostNote", note: " " })).own).toBe(false);
  });
});

describe("finalizeReview", () => {
  it("verifies the deadline and fees only against fetched pages", () => {
    const review = finalizeReview(output(), {
      fetchedUrls: ["https://uni.ac.uk/apply"],
      todosRemoved: [],
      now: NOW,
    });
    expect(review.nextDeadline).toMatchObject({ verified: true, sourceUrl: "https://uni.ac.uk/apply" });
    expect(review.nextDeadline?.deadline).toBe(Date.UTC(2027, 2, 1, 22, 59, 59));
    expect(review.costs).toMatchObject({ verified: false, sourceUrl: null, waiverApplies: "yes" });
  });

  it("drops a 'next' deadline that has already passed and to-dos the owner removed", () => {
    const review = finalizeReview(output({ nextDeadline: { iso: "2026-01-10", text: "10 Jan", sourceUrl: null } }), {
      fetchedUrls: [],
      todosRemoved: ["ielts 7.0+"],
      now: NOW,
    });
    expect(review.nextDeadline).toBeNull();
    expect(review.todos.map((t) => t.text)).toEqual(["Reference letters"]);
  });

  it("keeps an expected window when no date was found", () => {
    const review = finalizeReview(
      output({ nextDeadline: { iso: null, text: "Usually opens in October", sourceUrl: null } }),
      { fetchedUrls: [], todosRemoved: [], now: NOW },
    );
    expect(review.nextDeadline).toEqual({
      deadline: null,
      text: "Usually opens in October",
      sourceUrl: null,
      verified: false,
    });
  });

  it("reports what changed since the last review", () => {
    const before = finalizeReview(
      output({ readiness: "needsWork", nextDeadline: { iso: null, text: "", sourceUrl: null } }),
      {
        fetchedUrls: [],
        todosRemoved: [],
        now: NOW,
      },
    );
    const after = finalizeReview(output(), { fetchedUrls: [], todosRemoved: [], now: NOW });
    expect(reviewNews(undefined, after)).toEqual([]);
    expect(reviewNews(before, after)).toEqual(["readiness Needs work → Almost", "next deadline found"]);
  });
});

describe("dueForReview", () => {
  const row = (id: string, over: Partial<ReviewCandidate> = {}): ReviewCandidate => ({
    _id: id as Id<"opportunities">,
    status: "later",
    deadline: null,
    reviewStartedAt: undefined,
    reviewedAt: null,
    ...over,
  });

  it("picks never-reviewed first, then the stalest, and skips running or failing ones", () => {
    const due = dueForReview(
      [
        row("fresh", { reviewedAt: NOW - DAY }),
        row("stale", { reviewedAt: NOW - 20 * DAY }),
        row("never"),
        row("running", { reviewStartedAt: NOW - 60_000 }),
        row("failing"),
        row("prep", { status: "preparing", reviewedAt: NOW - 8 * DAY }),
        row("applied", { status: "applied" }),
      ],
      new Set(["failing"]),
      NOW,
      5,
    );
    expect(due.map((r) => r._id)).toEqual(["never", "stale", "prep"]);
  });

  it("starts again after a worker died", () => {
    expect(dueForReview([row("dead", { reviewStartedAt: NOW - 3_600_000 })], new Set(), NOW)).toHaveLength(1);
  });
});

describe("telegram: save for later and review", () => {
  it("parses /later and /review with or without an id, and their buttons", () => {
    expect(parseCommand("/later")).toEqual({ name: "later", id: null });
    expect(parseCommand("/later k57abc")).toEqual({ name: "later", id: "k57abc" });
    expect(parseCommand("/review@my_bot k57abc")).toEqual({ name: "review", id: "k57abc" });
    expect(parseCallback("later:k57")).toEqual({ kind: "later", opportunityId: "k57" });
    expect(parseCallback("rv:k57")).toEqual({ kind: "review", opportunityId: "k57" });
  });

  it("puts the links on their own line, escaped, and leaves them out without SITE_URL", () => {
    expect(actionLinks("https://s.example", "a1", ["open", "later"])).toBe(
      '\n\n<a href="https://s.example/opportunities/a1">[Open]</a> · <a href="https://s.example/opportunities/a1?do=later">[Save for later]</a>',
    );
    expect(actionLinks('https://s.example?x="<', "a1", ["open"])).toContain('href="https://s.example?x=&quot;&lt;/');
    expect(actionLinks("", "a1", ["open"])).toBe("");
  });

  it("formats a review with to-dos, next deadline, costs and links", () => {
    const review: Review = finalizeReview(output(), {
      fetchedUrls: ["https://uni.ac.uk/apply"],
      todosRemoved: [],
      now: NOW,
    });
    const message = formatReview(
      { id: "a1", title: "MSc AI & Data", organization: "Uni" },
      review,
      "https://s.example",
    );
    expect(message.text).toContain("<b>MSc AI &amp; Data</b>");
    expect(message.text).toContain("Readiness: <b>Almost</b> · <code>55/100</code> today");
    expect(message.text).toContain("• <b>IELTS 7.0+</b> — Book a test before March.");
    expect(message.text).toContain("Next deadline: 1 Mar 2027");
    expect(message.text).toContain("waiver: Waived for applicants from Nigeria (applies to you)");
    expect(message.text).toMatch(/\n\n<a href="[^"]+a1">\[Open\]<\/a> · .*\[Review\]<\/a>$/);
  });
});
