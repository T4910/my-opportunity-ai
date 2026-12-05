/**
 * Rules applied in code to what models return, so honesty and scoring do not
 * depend on the model following instructions.
 */
import type { AssessmentOutput, ResearchReport } from "./schemas";
import { canonicalUrl, normalizeName, parseDeadline } from "./text";

export const RESEARCH_BUDGET = { searches: 3, fetches: 6 } as const;
export const HARD_UNMET_SCORE_CAP = 30;

export type Fact = { label: string; value: string; sourceUrl: string | null; verified: boolean };

/**
 * A fact is verified only when it cites a page the pipeline actually fetched.
 * Citations of anything else are dropped and the fact is marked unverified.
 */
export function verifyCitations(report: ResearchReport, fetchedUrls: ReadonlyArray<string>) {
  const fetched = new Map<string, string>();
  for (const url of fetchedUrls) {
    const canonical = canonicalUrl(url);
    if (canonical) fetched.set(canonical, url);
  }
  const resolve = (url: string | null): string | null => {
    if (!url) return null;
    const canonical = canonicalUrl(url);
    return canonical ? (fetched.get(canonical) ?? null) : null;
  };

  const facts: Array<Fact> = report.facts.map((fact) => {
    const sourceUrl = resolve(fact.sourceUrl);
    return { label: fact.label, value: fact.value, sourceUrl, verified: sourceUrl !== null };
  });

  const deadlineSource = resolve(report.deadlineSourceUrl);
  const deadline = parseDeadline(report.deadlineIso);
  const officialUrl = resolve(report.officialUrl);

  return {
    facts,
    deadline,
    deadlineVerified: deadline !== null && deadlineSource !== null,
    officialUrl,
  };
}

export type Verdict = "strong" | "possible" | "unlikely" | "ineligible";

export function finalizeAssessment(output: AssessmentOutput, now: number) {
  const hardUnmet = output.requirements.some((r) => r.kind === "hard" && r.status === "unmet");
  let score = Math.round(Math.min(100, Math.max(0, output.score)));
  const reasons = [...output.reasons];
  if (hardUnmet && score > HARD_UNMET_SCORE_CAP) {
    score = HARD_UNMET_SCORE_CAP;
    reasons.unshift("A hard requirement is not met, so the score is capped at 30.");
  }
  const verdict: Verdict = hardUnmet ? "ineligible" : score >= 70 ? "strong" : score >= 45 ? "possible" : "unlikely";
  if (score < 100 && reasons.length === 0) reasons.push("The model gave no reasons; review the requirements.");
  return {
    score,
    verdict,
    reasons,
    requirements: output.requirements.map((r) => ({ ...r })),
    referral: output.referral,
    suggestedTrack: output.suggestedTrack,
    assessedAt: now,
  };
}

/** Prefer pages on the organisation's own domain over aggregators. */
export function rankResults<T extends { url: string }>(results: ReadonlyArray<T>, organization: string): Array<T> {
  const orgTokens = organization
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 3);
  const aggregator =
    /(linkedin|indeed|glassdoor|facebook|instagram|twitter|x\.com|opportunitydesk|scholarshipregion|afterschoolafrica|opportunitiesforafricans|youtube|tiktok|medium)\./i;
  const score = (url: string) => {
    let host = "";
    try {
      host = new URL(url).hostname.toLowerCase();
    } catch {
      return -10;
    }
    let value = 0;
    if (orgTokens.some((token) => host.includes(token))) value += 3;
    if (/\.(edu|ac\.[a-z]{2}|gov|org)$/.test(host) || /\.ac\./.test(host)) value += 1;
    if (aggregator.test(host)) value -= 2;
    return value;
  };
  return [...results]
    .map((r, i) => ({ r, i, s: score(r.url) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.r);
}

/**
 * One screenshot often lists the same opportunity twice (a title card and a
 * caption). Merge candidates with the same normalised title and organisation,
 * or the same first link, keeping the first and pooling URLs.
 */
export function dedupeCandidates<C extends { title: string; organization: string; urls: ReadonlyArray<string> }>(
  candidates: ReadonlyArray<C>,
): Array<C> {
  const merged: Array<C> = [];
  const keyOf = (c: C) => `${normalizeName(c.title)}|${normalizeName(c.organization)}`;
  const firstUrl = (c: C) => (c.urls[0] ? (canonicalUrl(c.urls[0]) ?? c.urls[0]) : null);
  for (const candidate of candidates) {
    const key = keyOf(candidate);
    const url = firstUrl(candidate);
    const index = merged.findIndex((m) => keyOf(m) === key || (url !== null && firstUrl(m) === url));
    if (index < 0) {
      merged.push(candidate);
      continue;
    }
    const existing = merged[index]!;
    const urls = [...existing.urls];
    const known = new Set(urls.map((u) => canonicalUrl(u) ?? u));
    for (const u of candidate.urls) {
      const k = canonicalUrl(u) ?? u;
      if (!known.has(k)) {
        known.add(k);
        urls.push(u);
      }
    }
    merged[index] = { ...existing, urls };
  }
  return merged;
}
