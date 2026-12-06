/**
 * The reviewer: for one opportunity saved for later or being prepared, what to
 * do to reach about an 80% chance, the next cycle's deadline and the costs.
 *
 * Kept cheap: at most two searches and three page fetches (through the 7-day
 * page cache) and one model call on the `research` chain, whose first entry is
 * Gemini's free tier. Written against services only, so tests script it.
 */
import { Clock, Effect } from "effect";
import type { Id } from "../_generated/dataModel";
import { REVIEW_SYSTEM } from "../model/prompts";
import { rankResults } from "../model/research";
import { finalizeReview, type Review, type TrackerRequirement } from "../model/review";
import { ReviewOutput } from "../model/schemas";
import { canonicalUrl, truncate } from "../model/text";
import { formatDate } from "../model/telegram";
import { Llm } from "../services/Llm";
import { Web, type Page } from "../services/Web";

export const REVIEW_BUDGET = { searches: 2, fetches: 3 } as const;
const PAGE_CHARS = 5_000;

export type ReviewContext = {
  opportunity: {
    id: Id<"opportunities">;
    title: string;
    organization: string;
    kind: string;
    summary: string;
    officialUrl: string | null;
    applyUrl: string | null;
    deadline: number | null;
    deadlineText: string;
    funding: string;
    facts: ReadonlyArray<{ label: string; value: string; verified: boolean }>;
    requiredDocuments: ReadonlyArray<string>;
    requirements: ReadonlyArray<TrackerRequirement>;
    score: number | null;
    reasons: ReadonlyArray<string>;
  };
  /** The compiled profile, including the documents on file. */
  profile: string;
  todosAdded: ReadonlyArray<string>;
  todosRemoved: ReadonlyArray<string>;
};

/** Whether the reviewer should look for the next cycle's deadline. */
export const needsNextCycle = (deadline: number | null, now: number) => deadline === null || deadline < now;

const gatherPages = Effect.fn("review.gatherPages")(function* (o: ReviewContext["opportunity"], now: number) {
  const web = yield* Web;
  const pages: Array<Page> = [];
  const tried = new Set<string>();
  const fetch = Effect.fn("review.fetch")(function* (url: string) {
    const key = canonicalUrl(url);
    if (!key || tried.has(key) || tried.size >= REVIEW_BUDGET.fetches) return;
    tried.add(key);
    const page = yield* web.fetchPage(url).pipe(Effect.option);
    if (page._tag === "Some") pages.push(page.value);
  });

  if (o.officialUrl) yield* fetch(o.officialUrl);
  const name = [o.title, o.organization].filter(Boolean).join(" ");
  const year = new Date(now).getUTCFullYear();
  const queries = [
    ...(needsNextCycle(o.deadline, now) ? [`${name} ${year + 1} application deadline`] : []),
    `${name} application fee waiver`,
  ].slice(0, REVIEW_BUDGET.searches);
  for (const query of queries) {
    const results = yield* web.search(query, 5).pipe(Effect.orElseSucceed(() => []));
    const best = rankResults(results, o.organization).find((r) => !tried.has(canonicalUrl(r.url) ?? r.url));
    if (best) yield* fetch(best.url);
  }
  return pages;
});

function prompt(context: ReviewContext, pages: ReadonlyArray<Page>, now: number): string {
  const o = context.opportunity;
  const deadline =
    o.deadline === null
      ? `unknown${o.deadlineText ? ` ("${o.deadlineText}")` : ""}`
      : `${formatDate(o.deadline)}${o.deadline < now ? " (passed)" : ""}`;
  return [
    context.profile || "# Applicant profile\n(The profile is empty.)",
    `Today: ${formatDate(now)}`,
    "# Opportunity",
    `${o.title} — ${o.organization} (${o.kind})`,
    o.summary,
    o.funding ? `Funding: ${o.funding}` : "",
    `Current deadline: ${deadline}`,
    o.score !== null ? `Assessed chance: ${o.score}/100` : "",
    o.reasons.length ? `## Why the chance is not higher\n${o.reasons.map((r) => `- ${r}`).join("\n")}` : "",
    o.requirements.length
      ? `## Requirements\n${o.requirements.map((r) => `- [${r.met ? "met" : "not met yet"}] ${r.text}${r.note ? ` — ${r.note}` : ""}`).join("\n")}`
      : "",
    o.facts.length
      ? `## Facts\n${o.facts.map((f) => `- ${f.label}: ${f.value}${f.verified ? "" : " (unverified)"}`).join("\n")}`
      : "",
    o.requiredDocuments.length ? `## Required documents\n${o.requiredDocuments.join(", ")}` : "",
    context.todosAdded.length
      ? `## The applicant's own to-dos\n${context.todosAdded.map((t) => `- ${t}`).join("\n")}`
      : "",
    context.todosRemoved.length
      ? `## Done or not relevant (never suggest again)\n${context.todosRemoved.map((t) => `- ${t}`).join("\n")}`
      : "",
    pages.length
      ? pages
          .map(
            (p) =>
              `<page url="${p.url}" title="${p.title.replace(/"/g, "'")}">\n${truncate(p.text, PAGE_CHARS)}\n</page>`,
          )
          .join("\n\n")
      : "<no_pages>No pages could be fetched.</no_pages>",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export const reviewOpportunity = Effect.fn("reviewOpportunity")(function* (context: ReviewContext) {
  const llm = yield* Llm;
  const now = yield* Clock.currentTimeMillis;
  const pages = yield* gatherPages(context.opportunity, now);
  const output = yield* llm.structured("research", ReviewOutput, {
    system: REVIEW_SYSTEM,
    messages: [{ role: "user", content: prompt(context, pages, now) }],
  });
  return finalizeReview(output, {
    fetchedUrls: pages.map((p) => p.url),
    todosRemoved: context.todosRemoved,
    now,
  }) satisfies Review;
});
