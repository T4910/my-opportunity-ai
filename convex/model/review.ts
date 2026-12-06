/**
 * The reviewer and the tracker table. Pure.
 *
 * The reviewer (pipeline/review.ts) looks at each opportunity saved for later
 * or being prepared and writes `review`: a readiness rating, what to do to
 * reach about an 80% chance, the next cycle's deadline and the costs.
 *
 * The owner edits the tracker table. Those edits live in `tracker`, apart from
 * what the models wrote, and are laid over it here when the table is read:
 *
 * - requirements: the assessment's checklist, minus the ones the owner
 *   removed, plus the ones they added; ones they marked met count as met.
 * - to-dos: the latest review's, minus the ones the owner removed, plus the
 *   ones they added. A re-review replaces the reviewer's list but never the
 *   owner's additions or removals, and is told what the owner removed.
 * - cost: the owner's note, while set, is shown instead of the reviewer's.
 *
 * Rating and next deadline are the reviewer's alone.
 */
import type { Doc } from "../_generated/dataModel";
import { parseDeadline, truncate } from "./text";
import type { ReviewOutput } from "./schemas";

export type Review = NonNullable<Doc<"opportunities">["review"]>;
export type Tracker = NonNullable<Doc<"opportunities">["tracker"]>;
export type Readiness = Review["readiness"];
export type Status = Doc<"opportunities">["status"];

/** Statuses the reviewer and the tracker table cover. */
export const TRACKED_STATUSES: ReadonlyArray<Status> = ["later", "preparing"];

export const STATUS_LABELS: Record<Status, string> = {
  captured: "captured",
  researched: "researched",
  assessed: "assessed",
  preparing: "preparing",
  applied: "applied",
  interviewing: "interviewing",
  outcome: "outcome",
  skipped: "skipped",
  later: "saved for later",
};

export const READINESS_LABELS: Record<Readiness, string> = {
  ready: "Ready",
  close: "Almost",
  needsWork: "Needs work",
  longShot: "Long shot",
};

/** Best first. */
export const READINESS_RANK: Record<Readiness, number> = { ready: 0, close: 1, needsWork: 2, longShot: 3 };

export const emptyTracker = (): Tracker => ({
  requirementsAdded: [],
  requirementsRemoved: [],
  requirementsMet: [],
  todosAdded: [],
  todosRemoved: [],
  costNote: null,
});

/** For matching texts the owner and the models wrote: case, spacing and trailing punctuation don't count. */
export const textKey = (text: string) =>
  text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.;:,!]+$/, "")
    .trim();

const has = (list: ReadonlyArray<string>, text: string) => list.some((t) => textKey(t) === textKey(text));
const without = (list: ReadonlyArray<string>, text: string) => list.filter((t) => textKey(t) !== textKey(text));

// ---- merged views -----------------------------------------------------------

export type TrackerRequirement = {
  text: string;
  note: string;
  kind: "hard" | "soft" | "own";
  met: boolean;
  /** Added by the owner rather than found by the assessment. */
  own: boolean;
};

/** The requirements as the table shows them: unmet first, hard before soft. */
export function trackerRequirements(
  assessment: Doc<"opportunities">["assessment"],
  tracker: Tracker | undefined,
): Array<TrackerRequirement> {
  const t = tracker ?? emptyTracker();
  const found: Array<TrackerRequirement> = (assessment?.requirements ?? [])
    .filter((r) => !has(t.requirementsRemoved, r.text))
    .map((r) => ({
      text: r.text,
      note: r.note,
      kind: r.kind,
      met: r.status === "met" || has(t.requirementsMet, r.text),
      own: false,
    }));
  const added = t.requirementsAdded
    .filter((r) => !found.some((f) => textKey(f.text) === textKey(r.text)))
    .map((r) => ({ text: r.text, note: r.note, kind: "own" as const, met: has(t.requirementsMet, r.text), own: true }));
  const order = { hard: 0, own: 1, soft: 2 } as const;
  return [...found, ...added].sort((a, b) => Number(a.met) - Number(b.met) || order[a.kind] - order[b.kind]);
}

export type TrackerTodo = { text: string; detail: string; priority: "high" | "medium" | "low"; own: boolean };

export function trackerTodos(review: Review | undefined, tracker: Tracker | undefined): Array<TrackerTodo> {
  const t = tracker ?? emptyTracker();
  const fromReview = (review?.todos ?? [])
    .filter((x) => !has(t.todosRemoved, x.text))
    .map((x) => ({ ...x, own: false }));
  const added = t.todosAdded
    .filter((x) => !fromReview.some((r) => textKey(r.text) === textKey(x.text)))
    .map((x) => ({ text: x.text, detail: x.detail, priority: "high" as const, own: true }));
  const order = { high: 0, medium: 1, low: 2 } as const;
  return [...added, ...fromReview].sort((a, b) => order[a.priority] - order[b.priority]);
}

/** The cost cell: the owner's note wins while set. */
export function trackerCost(review: Review | undefined, tracker: Tracker | undefined) {
  const note = tracker?.costNote ?? null;
  return {
    text: note ?? review?.costs.summary ?? "",
    own: note !== null,
    reviewer: review?.costs ?? null,
  };
}

// ---- edits ------------------------------------------------------------------

export type TrackerEdit =
  | { op: "addRequirement"; text: string; note?: string }
  | { op: "removeRequirement"; text: string }
  | { op: "setRequirementMet"; text: string; met: boolean }
  | { op: "addTodo"; text: string; detail?: string }
  | { op: "removeTodo"; text: string }
  | { op: "setCostNote"; note: string | null };

const MAX_ITEMS = 40;
const MAX_TEXT = 300;
const MAX_DETAIL = 2_000;

/** Applies one edit from the table. Returns the tracker unchanged for an empty text. */
export function applyTrackerEdit(current: Tracker | undefined, edit: TrackerEdit): Tracker {
  const t = { ...emptyTracker(), ...current };
  if (edit.op === "setCostNote") {
    const note = edit.note?.trim() ?? "";
    return { ...t, costNote: note ? truncate(note, MAX_DETAIL) : null };
  }
  const text = truncate(edit.text.trim().replace(/\s+/g, " "), MAX_TEXT);
  if (!text) return t;
  switch (edit.op) {
    case "addRequirement":
      return {
        ...t,
        requirementsRemoved: without(t.requirementsRemoved, text),
        requirementsAdded: has(
          t.requirementsAdded.map((r) => r.text),
          text,
        )
          ? t.requirementsAdded
          : [...t.requirementsAdded, { text, note: truncate(edit.note?.trim() ?? "", MAX_DETAIL) }].slice(-MAX_ITEMS),
      };
    case "removeRequirement": {
      const own = t.requirementsAdded.some((r) => textKey(r.text) === textKey(text));
      return {
        ...t,
        requirementsAdded: t.requirementsAdded.filter((r) => textKey(r.text) !== textKey(text)),
        requirementsMet: without(t.requirementsMet, text),
        requirementsRemoved:
          own || has(t.requirementsRemoved, text)
            ? t.requirementsRemoved
            : [...t.requirementsRemoved, text].slice(-MAX_ITEMS),
      };
    }
    case "setRequirementMet":
      return {
        ...t,
        requirementsMet: edit.met
          ? has(t.requirementsMet, text)
            ? t.requirementsMet
            : [...t.requirementsMet, text].slice(-MAX_ITEMS)
          : without(t.requirementsMet, text),
      };
    case "addTodo":
      return {
        ...t,
        todosRemoved: without(t.todosRemoved, text),
        todosAdded: has(
          t.todosAdded.map((x) => x.text),
          text,
        )
          ? t.todosAdded
          : [...t.todosAdded, { text, detail: truncate(edit.detail?.trim() ?? "", MAX_DETAIL) }].slice(-MAX_ITEMS),
      };
    case "removeTodo": {
      const own = t.todosAdded.some((x) => textKey(x.text) === textKey(text));
      return {
        ...t,
        todosAdded: t.todosAdded.filter((x) => textKey(x.text) !== textKey(text)),
        todosRemoved: own || has(t.todosRemoved, text) ? t.todosRemoved : [...t.todosRemoved, text].slice(-MAX_ITEMS),
      };
    }
  }
}

// ---- scheduling ---------------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;
/** How often the cron reviews each tracked opportunity again. */
export const REVIEW_EVERY_MS: Partial<Record<Status, number>> = { preparing: 7 * DAY, later: 14 * DAY };
/** Reviews started per daily cron run, to keep model spend low. */
export const REVIEWS_PER_DAY = 3;
/** A review still running after this has a dead worker and may start again. */
export const STALE_REVIEW_MS = 20 * 60 * 1000;

export type ReviewCandidate = Pick<Doc<"opportunities">, "_id" | "status" | "reviewStartedAt" | "deadline"> & {
  reviewedAt: number | null;
};

export function isReviewing(o: Pick<ReviewCandidate, "reviewStartedAt" | "reviewedAt">, now: number): boolean {
  const started = o.reviewStartedAt ?? null;
  return started !== null && started > (o.reviewedAt ?? 0) && now - started < STALE_REVIEW_MS;
}

/**
 * Which tracked opportunities the cron reviews now: never reviewed first, then
 * the stalest, skipping ones running or with a failure the retry cron owns.
 */
export function dueForReview(
  rows: ReadonlyArray<ReviewCandidate>,
  hasOpenFailure: ReadonlySet<string>,
  now: number,
  limit = REVIEWS_PER_DAY,
): Array<ReviewCandidate> {
  return rows
    .filter((o) => {
      const every = REVIEW_EVERY_MS[o.status];
      if (every === undefined || hasOpenFailure.has(o._id) || isReviewing(o, now)) return false;
      return o.reviewedAt === null || now - o.reviewedAt >= every;
    })
    .sort((a, b) => (a.reviewedAt ?? 0) - (b.reviewedAt ?? 0))
    .slice(0, limit);
}

// ---- finishing a review ----------------------------------------------------------

/**
 * Turns the model's output into the stored review. Deadlines and costs count
 * as verified only when read on a page that was actually fetched; a "next"
 * deadline already past is dropped, and to-dos the owner removed are left out.
 */
export function finalizeReview(
  output: ReviewOutput,
  input: { fetchedUrls: ReadonlyArray<string>; todosRemoved: ReadonlyArray<string>; now: number },
): Review {
  const fetched = new Set(input.fetchedUrls);
  const cited = (url: string | null) => (url && fetched.has(url) ? url : null);
  const next = output.nextDeadline;
  const nextAt = parseDeadline(next.iso);
  const nextUrl = cited(next.sourceUrl);
  const seen = new Set<string>();
  const todos = output.todos
    .filter((x) => x.text.trim() && !has(input.todosRemoved, x.text))
    .filter((x) => !seen.has(textKey(x.text)) && seen.add(textKey(x.text)))
    .slice(0, 8)
    .map((x) => ({ text: truncate(x.text.trim(), 80), detail: truncate(x.detail.trim(), 600), priority: x.priority }));
  const costUrl = cited(output.costs.sourceUrl);
  return {
    readiness: output.readiness,
    chance: Math.min(100, Math.max(0, Math.round(output.chance))),
    summary: truncate(output.summary.trim(), 600),
    todos,
    nextDeadline:
      nextAt !== null && nextAt >= input.now
        ? { deadline: nextAt, text: truncate(next.text, 120), sourceUrl: nextUrl, verified: nextUrl !== null }
        : next.text.trim() && nextAt === null
          ? { deadline: null, text: truncate(next.text, 120), sourceUrl: nextUrl, verified: false }
          : null,
    costs: {
      summary: truncate(output.costs.summary.trim(), 200),
      applicationFee: truncate(output.costs.applicationFee.trim(), 200),
      otherFees: truncate(output.costs.otherFees.trim(), 400),
      waiver: truncate(output.costs.waiver.trim(), 400),
      waiverApplies: output.costs.waiverApplies,
      sourceUrl: costUrl,
      verified: costUrl !== null,
    },
    sources: [...fetched],
    reviewedAt: input.now,
  };
}

/** What changed between two reviews that is worth a Telegram message when the cron ran it. */
export function reviewNews(before: Review | undefined, after: Review): Array<string> {
  const news: Array<string> = [];
  if (!before) return news;
  if (before.readiness !== after.readiness)
    news.push(`readiness ${READINESS_LABELS[before.readiness]} → ${READINESS_LABELS[after.readiness]}`);
  const was = before.nextDeadline?.deadline ?? null;
  const now = after.nextDeadline?.deadline ?? null;
  if (now !== null && now !== was) news.push("next deadline found");
  return news;
}
