/**
 * "Have I seen this before?" Pure.
 *
 * - `statusSummary` says, in one plain sentence, where the owner stands with
 *   an opportunity: applied, skipped, saved for later, told ineligible, checked
 *   and nothing done…
 * - `searchOpportunities` ranks saved opportunities for a typed query (`/find`).
 * - `findSeen` matches a candidate from a new post to one already saved, by
 *   official or application link, or by name and organisation, so the bot can
 *   say "you've already seen this" instead of researching it again.
 */
import type { Doc } from "../_generated/dataModel";
import { READINESS_LABELS } from "./review";
import { canonicalUrl, normalizeName } from "./text";

export type LookupRow = Pick<
  Doc<"opportunities">,
  | "_id"
  | "_creationTime"
  | "title"
  | "organization"
  | "status"
  | "outcome"
  | "officialUrl"
  | "applyMethod"
  | "dedupeKey"
  | "assessment"
  | "appliedAt"
  | "statusChangedAt"
  | "preparedAt"
  | "deadline"
  | "cycleYear"
  | "review"
>;

const DAY = 24 * 60 * 60 * 1000;

function dateLabel(ms: number): string {
  return new Date(ms).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Lagos",
  });
}

/** The one-sentence answer to "where do I stand with this?". */
export function statusSummary(o: LookupRow): string {
  const a = o.assessment;
  const when = dateLabel(o.statusChangedAt);
  switch (o.status) {
    case "applied":
      return `You applied on ${dateLabel(o.appliedAt ?? o.statusChangedAt)}.`;
    case "interviewing":
      return `You applied${o.appliedAt ? ` on ${dateLabel(o.appliedAt)}` : ""} and are interviewing.`;
    case "outcome":
      return o.outcome === "accepted"
        ? "You applied and were accepted."
        : o.outcome === "rejected"
          ? "You applied and were not accepted."
          : o.outcome === "expired"
            ? "It expired before you applied."
            : `Closed on ${when}.`;
    case "skipped":
      return `You skipped it on ${when}.`;
    case "later": {
      const r = o.review ? ` Reviewer: ${READINESS_LABELS[o.review.readiness]}, ${o.review.chance}/100.` : "";
      return `You saved it for later on ${when}.${r}`;
    }
    case "preparing":
      return o.preparedAt
        ? `You're preparing it; the application was drafted on ${dateLabel(o.preparedAt)}.`
        : "You're preparing it.";
    case "captured":
      return "Saved, but research hasn't finished, so it isn't scored yet.";
    case "researched":
    case "assessed":
      if (!a) return "Researched, not scored. Nothing done yet.";
      if (a.verdict === "ineligible")
        return `I told you you're ineligible (${a.reasons[0] ?? "a hard requirement isn't met"}).`;
      return `Checked on ${dateLabel(a.assessedAt)}: ${a.score}/100 (${a.verdict}). Nothing done yet.`;
  }
}

// ---- search -------------------------------------------------------------------

const tokens = (text: string) => normalizeName(text).split(" ").filter(Boolean);

/**
 * How well a query matches an opportunity, 0–1: the share of query words
 * found in its title and organisation (a word counts when either starts with
 * the other, so "schol" finds "scholarship" and "msc" finds "msc").
 */
export function matchScore(query: string, o: Pick<LookupRow, "title" | "organization">): number {
  const q = tokens(query);
  if (q.length === 0) return 0;
  const words = tokens(`${o.title} ${o.organization}`);
  const hits = q.filter((t) => words.some((w) => w.startsWith(t) || (w.length >= 3 && t.startsWith(w)))).length;
  return hits / q.length;
}

export const MIN_SEARCH_SCORE = 0.6;

export function searchOpportunities<R extends LookupRow>(query: string, rows: ReadonlyArray<R>, limit = 5): Array<R> {
  return rows
    .map((row) => ({ row, score: matchScore(query, row) }))
    .filter((x) => x.score >= MIN_SEARCH_SCORE)
    .sort((a, b) => b.score - a.score || b.row.statusChangedAt - a.row.statusChangedAt)
    .slice(0, limit)
    .map((x) => x.row);
}

// ---- matching a new post ------------------------------------------------------------

export type SeenCandidate = {
  title: string;
  organization: string;
  urls: ReadonlyArray<string>;
  /** The post's deadline, when it gives a full date: a later year means a new cycle. */
  deadlineIso?: string | null;
};

const yearOf = (ms: number | null) => (ms === null ? null : new Date(ms).getUTCFullYear());

/**
 * The saved opportunity is an earlier round than the post: its deadline falls
 * in an earlier year than the post's. Deadlines are compared with deadlines
 * (not the intake year, which is often the year after the deadline).
 */
function earlierCycle(o: LookupRow, deadlineIso: string | null | undefined): boolean {
  const postYear = deadlineIso ? Number(deadlineIso.slice(0, 4)) : Number.NaN;
  const savedYear = yearOf(o.deadline);
  return Number.isFinite(postYear) && savedYear !== null && postYear > savedYear;
}

/** A page on a site, not the bare domain (a portal's front page says nothing about which award). */
const specificUrl = (url: string | null) => (url && new URL(url).pathname.length > 1 ? url : null);

/**
 * A shared official page is not enough on its own (one university page can
 * list many awards): the names must share most words, or the organisations
 * match.
 */
function corroborates(candidate: SeenCandidate, o: LookupRow): boolean {
  const org = normalizeName(candidate.organization);
  if (org && org === normalizeName(o.organization)) return true;
  return (
    matchScore(candidate.title, o) >= MIN_SEARCH_SCORE ||
    matchScore(o.title, { title: candidate.title, organization: candidate.organization }) >= MIN_SEARCH_SCORE
  );
}

/**
 * The saved opportunity a new post's candidate already is: the same official
 * page (corroborated by name or organisation), else the same name and
 * organisation (either blank allowed). Earlier rounds are left out first, so
 * a saved current round still matches when an older one exists; the newest
 * match wins.
 */
export function findSeen<R extends LookupRow>(candidate: SeenCandidate, rows: ReadonlyArray<R>): R | null {
  const current = rows
    .filter((o) => !earlierCycle(o, candidate.deadlineIso))
    .sort((a, b) => b.statusChangedAt - a.statusChangedAt);
  const urls = new Set(candidate.urls.map((u) => specificUrl(canonicalUrl(u))).filter((u): u is string => u !== null));
  const byUrl = current.find((o) => {
    const official = o.officialUrl ? specificUrl(canonicalUrl(o.officialUrl)) : null;
    return official !== null && urls.has(official) && corroborates(candidate, o);
  });
  if (byUrl) return byUrl;
  const title = normalizeName(candidate.title);
  const org = normalizeName(candidate.organization);
  if (!title) return null;
  return (
    current.find((o) => {
      const [t, g] = o.dedupeKey.split("|");
      const sameTitle = t === title || normalizeName(o.title) === title;
      const otherOrg = g ?? normalizeName(o.organization);
      return sameTitle && (otherOrg === org || otherOrg === "" || org === "");
    }) ?? null
  );
}

/** Statuses where the owner has already decided something, or was told they're ineligible. */
export function isSettled(o: LookupRow): boolean {
  return o.status !== "captured" && o.status !== "researched" && o.status !== "assessed"
    ? true
    : o.assessment?.verdict === "ineligible";
}

/** Undecided matches checked longer ago than this are researched again. */
export const RECHECK_AFTER_MS = 30 * DAY;

/** Applied to (an "expired" outcome without an application date means it closed first). */
const applied = (o: LookupRow) =>
  o.status === "applied" ||
  o.status === "interviewing" ||
  (o.status === "outcome" && (o.outcome === "accepted" || o.outcome === "rejected" || o.appliedAt !== null));

/**
 * Research is skipped for a match decided on, or checked in the last 30 days.
 * Not when its deadline has passed and it wasn't applied to: the post is most
 * likely the next cycle.
 */
export function skipResearchFor(o: LookupRow, now: number): boolean {
  if (o.deadline !== null && o.deadline < now && !applied(o)) return false;
  if (isSettled(o)) return true;
  return o.assessment !== null && now - o.assessment.assessedAt < RECHECK_AFTER_MS;
}

// ---- the opportunities list ---------------------------------------------------------

/** Best chances first; ineligible last. Unscored sit between unlikely and ineligible. */
const VERDICT_RANK: Record<string, number> = { strong: 0, possible: 1, unlikely: 2, ineligible: 4 };
const UNSCORED_RANK = 3;

export type ListRow = { verdict: string | null; score: number | null; deadline: number | null };

/** Strong, possible, unlikely, not scored, ineligible; within each, the higher score, then the sooner deadline. */
export function compareForList(a: ListRow, b: ListRow): number {
  const rank = (r: ListRow) => (r.verdict === null ? UNSCORED_RANK : (VERDICT_RANK[r.verdict] ?? UNSCORED_RANK));
  return (
    rank(a) - rank(b) ||
    (b.score ?? -1) - (a.score ?? -1) ||
    (a.deadline ?? Number.MAX_SAFE_INTEGER) - (b.deadline ?? Number.MAX_SAFE_INTEGER)
  );
}
