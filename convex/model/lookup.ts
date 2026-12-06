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

/** The saved opportunity is an earlier cycle than the post (its year, or its deadline's, is before the post's). */
function earlierCycle(o: LookupRow, deadlineIso: string | null | undefined): boolean {
  const postYear = deadlineIso ? Number(deadlineIso.slice(0, 4)) : Number.NaN;
  const savedYear = o.cycleYear ?? yearOf(o.deadline);
  return Number.isFinite(postYear) && savedYear !== null && postYear > savedYear;
}

/**
 * An official or application link shared, else the same name and organisation
 * (either blank allowed). A saved earlier cycle doesn't count: the new one is
 * researched.
 */
export function findSeen<R extends LookupRow>(candidate: SeenCandidate, rows: ReadonlyArray<R>): R | null {
  const match = matchSeen(candidate, rows);
  return match && !earlierCycle(match, candidate.deadlineIso) ? match : null;
}

function matchSeen<R extends LookupRow>(candidate: SeenCandidate, rows: ReadonlyArray<R>): R | null {
  const urls = new Set(candidate.urls.map((u) => canonicalUrl(u)).filter((u): u is string => !!u));
  const byUrl = rows.find((o) =>
    [o.officialUrl, o.applyMethod.url].some((u) => {
      const c = u ? canonicalUrl(u) : null;
      return c !== null && urls.has(c);
    }),
  );
  if (byUrl) return byUrl;
  const title = normalizeName(candidate.title);
  const org = normalizeName(candidate.organization);
  if (!title) return null;
  return (
    rows.find((o) => {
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

const APPLIED = new Set<LookupRow["status"]>(["applied", "interviewing", "outcome"]);

/**
 * Research is skipped for a match decided on, or checked in the last 30 days.
 * Not when its deadline has passed and it wasn't applied to: the post is most
 * likely the next cycle.
 */
export function skipResearchFor(o: LookupRow, now: number): boolean {
  if (o.deadline !== null && o.deadline < now && !APPLIED.has(o.status)) return false;
  if (isSettled(o)) return true;
  return o.assessment !== null && now - o.assessment.assessedAt < RECHECK_AFTER_MS;
}
