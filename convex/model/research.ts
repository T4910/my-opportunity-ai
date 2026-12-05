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

/** Empty fields of `base` taken from `other`; differing notes are kept side by side. */
function fillBlanks<C extends { organization: string }>(base: C, other: C): C {
  const merged = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(other)) {
    const current = merged[key];
    if ((current === null || current === "") && value !== null && value !== "") merged[key] = value;
  }
  const a = (base as { notes?: unknown }).notes;
  const b = (other as { notes?: unknown }).notes;
  if (typeof a === "string" && typeof b === "string" && a && b && !a.includes(b)) merged.notes = `${a}\n${b}`;
  return merged as C;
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
  // Same title, and the same organisation or one of them blank (a title card
  // often omits the organisation its caption names).
  const sameOpportunity = (a: C, b: C) => {
    if (normalizeName(a.title) !== normalizeName(b.title)) return false;
    const [x, y] = [normalizeName(a.organization), normalizeName(b.organization)];
    return x === y || x === "" || y === "";
  };
  const firstUrl = (c: C) => (c.urls[0] ? (canonicalUrl(c.urls[0]) ?? c.urls[0]) : null);
  for (const candidate of candidates) {
    const url = firstUrl(candidate);
    const index = merged.findIndex((m) => sameOpportunity(m, candidate) || (url !== null && firstUrl(m) === url));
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
    merged[index] = { ...fillBlanks(existing, candidate), urls };
  }
  return merged;
}

export type ReportField = "summary" | "location" | "funding" | "requiredDocuments" | "applyMethod";

/** Short words that carry no claim. Negations are kept: "no tuition fees" must not match "tuition fees". */
const STOPWORDS = new Set(
  "a an and are as at be by for from in is it of on or the this that to with will per".split(" "),
);

/** Lowercased words, with a trailing plural "s" dropped so "fees" matches "fee". */
const words = (value: string) =>
  (value.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => !STOPWORDS.has(w))
    .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w));

const squash = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();

/** At least this many characters of a page must be quoted to count as evidence. */
const MIN_QUOTE_CHARS = 12;
/** A paraphrased summary needs this share of its words in the quoted evidence. */
const SUMMARY_COVERAGE = 0.6;

const NEGATION = /\b(?:no|not|never|none|nor|cannot|without|unavailable|ineligible|excluded?)\b|n['’]t\b/gi;
const negations = (text: string) => (text.match(NEGATION) ?? []).length;
/** "Fully funded" and "fully funded … not available" disagree, whatever words they share. */
const sameSense = (value: string, quote: string) => negations(value) > 0 === negations(quote) > 0;
/** Clauses of a quote: a claim must sit inside one, so negations elsewhere can't lend it words. */
const clauses = (quote: string) =>
  quote
    .split(/[.;:!?]+/)
    .map((c) => c.trim())
    .filter(Boolean);
/** `need` appears in `have` as one unbroken run of words. */
const contiguous = (need: ReadonlyArray<string>, have: ReadonlyArray<string>) =>
  need.length > 0 && have.some((_, i) => need.every((w, j) => have[i + j] === w));

/**
 * Report fields outside `facts` that no fetched page backs up. A field is
 * verified only when the report quotes a fetched page for it, the quote is
 * really on that page, agrees with the claim on negation, and contains the
 * claim's words. Location, funding and each required document need one clause
 * of one quote stating them word for word with the same negations; the paraphrased summary needs most of its words
 * across its quotes, and every one of those quotes must agree with it. The
 * apply method is checked directly: the email or URL must appear on, or be, a
 * fetched page.
 */
export function unverifiedFields(
  report: Pick<
    ResearchReport,
    "summary" | "location" | "funding" | "requiredDocuments" | "applyEmail" | "applyUrl" | "evidence"
  >,
  pages: ReadonlyArray<{ url: string; text: string }>,
): Array<ReportField> {
  const filled: Record<ReportField, boolean> = {
    summary: report.summary.trim() !== "",
    location: report.location.trim() !== "",
    funding: report.funding.trim() !== "",
    requiredDocuments: report.requiredDocuments.length > 0,
    applyMethod: report.applyEmail !== null || report.applyUrl !== null,
  };
  const all = (Object.keys(filled) as Array<ReportField>).filter((f) => filled[f]);
  if (pages.length === 0) return all;

  const pageText = new Map<string, string>();
  for (const page of pages) pageText.set(canonicalUrl(page.url) ?? page.url, squash(page.text));
  // Quotes that really appear on the page they cite, per field.
  const quotes = new Map<ReportField, Array<string>>();
  for (const item of report.evidence) {
    const text = pageText.get(canonicalUrl(item.sourceUrl) ?? item.sourceUrl);
    const quote = squash(item.quote);
    if (!text || quote.length < MIN_QUOTE_CHARS || !text.includes(quote)) continue;
    quotes.set(item.field, [...(quotes.get(item.field) ?? []), quote]);
  }
  const share = (need: ReadonlyArray<string>, have: ReadonlySet<string>) =>
    need.length === 0 ? 0 : need.filter((w) => have.has(w)).length / need.length;
  /**
   * One clause of one quote for this field states the claim: its words in
   * order (stopwords aside), and exactly as many negations. "No tuition fees"
   * is not backed by "No scholarships are offered; tuition fees apply", nor
   * "fully funded" by "Not fully funded: no tuition fees are covered".
   */
  const backedByOne = (field: ReportField, claim: string) =>
    (quotes.get(field) ?? []).some((q) =>
      clauses(q).some((c) => negations(c) === negations(claim) && contiguous(words(claim), words(c))),
    );
  const summaryBacked = () => {
    const qs = quotes.get("summary") ?? [];
    if (qs.length === 0 || !qs.every((q) => sameSense(report.summary, q))) return false;
    return share(words(report.summary), new Set(qs.flatMap(words))) >= SUMMARY_COVERAGE;
  };

  const corpus = [...pageText.values()].join("\n");
  const pageUrls = new Set(pageText.keys());
  const applyOk =
    (report.applyEmail === null || corpus.includes(report.applyEmail.toLowerCase())) &&
    (report.applyUrl === null ||
      pageUrls.has(canonicalUrl(report.applyUrl) ?? report.applyUrl) ||
      corpus.includes(report.applyUrl.toLowerCase()));
  const ok: Record<ReportField, boolean> = {
    summary: summaryBacked(),
    location: backedByOne("location", report.location),
    funding: backedByOne("funding", report.funding),
    requiredDocuments: report.requiredDocuments.every((d) => backedByOne("requiredDocuments", d)),
    applyMethod: applyOk,
  };
  return all.filter((f) => !ok[f]);
}
