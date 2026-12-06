/**
 * The intake pipeline: extract → dedupe → research (budgeted) → assess → save.
 *
 * Written against services only (Llm, Web, IntakeRepo), so it runs the same in
 * a Convex action and in tests with scripted models and fixture pages.
 */
import { Clock, Context, Effect, Layer } from "effect";
import type { ContentPart } from "@tanstack/ai";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { ASSESS_SYSTEM, EXTRACT_SYSTEM, RESEARCH_SYSTEM } from "../model/prompts";
import {
  RESEARCH_BUDGET,
  dedupeCandidates,
  finalizeAssessment,
  rankResults,
  unverifiedFields,
  verifyCitations,
} from "../model/research";
import { AssessmentOutput, Extraction, ResearchReport, type Candidate } from "../model/schemas";
import type { OpportunityCard, SeenCard } from "../model/telegram";
import { canonicalUrl, dedupeKey, extractUrls, parseDeadline, truncate } from "../model/text";
import { StoreError } from "../services/errors";
import { Llm, imagePart } from "../services/Llm";
import { Web, type Page } from "../services/Web";
import type { OpportunityDraft } from "../opportunities";

const SKIP_FETCH_HOSTS = /(^|\.)(instagram\.com|facebook\.com|tiktok\.com|x\.com|twitter\.com|t\.me|wa\.me|bit\.ly)$/i;
const PAGE_CHARS_FOR_MODEL = 9_000;

export class IntakeRepo extends Context.Service<
  IntakeRepo,
  {
    profileContext(): Effect.Effect<{ compiled: string; tracks: ReadonlyArray<string> }, StoreError>;
    /**
     * Inserts, or updates the row with the same official URL or dedupe key,
     * atomically. With `targetId` (a retry), updates that row.
     */
    save(draft: OpportunityDraft, targetId?: Id<"opportunities">): Effect.Effect<Id<"opportunities">, StoreError>;
    /**
     * Notes research that failed for a candidate saved unscored, so it is
     * retried later. False when nothing was recorded: the opportunity was
     * already scored, and its saved details stand.
     */
    recordResearchFailure(failure: ResearchFailure): Effect.Effect<boolean, StoreError>;
    /** For each candidate, the saved opportunity it already is when research should not run again (model/lookup.ts). */
    findSeen(candidates: ReadonlyArray<Candidate>): Effect.Effect<Array<SeenCard | null>, StoreError>;
    /** Keeps the post (text, screenshot) on opportunities it turned out to be, under "What started this". */
    attachIntake(
      ids: ReadonlyArray<Id<"opportunities">>,
      intake: OpportunityDraft["intake"],
    ): Effect.Effect<void, StoreError>;
  }
>()("opportunitist/pipeline/IntakeRepo") {
  // Return types are spelled out to avoid a circular inference through `internal`.
  static fromActionCtx(ctx: Pick<ActionCtx, "runQuery" | "runMutation">): Layer.Layer<IntakeRepo> {
    const call = <A>(label: string, f: () => Promise<A>): Effect.Effect<A, StoreError> =>
      Effect.tryPromise({ try: f, catch: (cause) => new StoreError({ message: `${label} failed`, cause }) });
    return Layer.succeed(
      IntakeRepo,
      IntakeRepo.of({
        profileContext: () =>
          call<{ compiled: string; tracks: Array<string> }>("profileContext", () =>
            ctx.runQuery(internal.vault.profileContext, {}),
          ),
        save: (draft, targetId) =>
          call<Id<"opportunities">>("save", () =>
            ctx.runMutation(internal.opportunities.saveFromPipeline, { draft, targetId }),
          ),
        recordResearchFailure: (failure) =>
          call<unknown>("recordResearchFailure", () =>
            ctx.runMutation(internal.failures.recordResearch, {
              ...failure,
              candidate: { ...failure.candidate, urls: [...failure.candidate.urls] },
            }),
          ).pipe(Effect.map((id) => id !== null)),
        attachIntake: (ids, intake) =>
          call<null>("attachIntake", () =>
            ctx.runMutation(internal.opportunities.attachIntake, { ids: [...ids], intake }),
          ).pipe(Effect.asVoid),
        findSeen: (candidates) =>
          call<Array<SeenCard | null>>("findSeen", () =>
            ctx.runQuery(internal.opportunities.seenFor, {
              candidates: candidates.map((c) => ({
                title: c.title,
                organization: c.organization,
                urls: [...c.urls],
                deadlineIso: c.deadlineIso,
              })),
            }),
          ),
      }),
    );
  }
}

export type IntakeInput = {
  text: string;
  image: { base64: string; mimeType: string } | null;
  source: OpportunityDraft["intake"]["source"];
  imageStorageId: Id<"_storage"> | null;
  /** Where a later retry reports back; null when the work came from the web or discovery. */
  telegramChatId?: number | null;
  /** Research candidates even when they are already saved. */
  forceResearch?: boolean;
  /** "Research again" on this opportunity: a single candidate updates it. */
  targetId?: Id<"opportunities">;
  /** Already read from the post (the next batch of a long one): research these without extracting again. */
  candidates?: ReadonlyArray<Candidate>;
};

export type ResearchFailure = {
  opportunityId: Id<"opportunities">;
  candidate: Candidate;
  intake: OpportunityDraft["intake"];
  telegramChatId: number | null;
  error: string;
  attempts: Array<{ key: string; outcome: string }>;
};

/** The providers a chain tried, when the error says (ChainExhausted does). */
export function attemptsOf(error: unknown): Array<{ key: string; outcome: string }> {
  const attempts = typeof error === "object" && error !== null ? (error as { attempts?: unknown }).attempts : null;
  return Array.isArray(attempts)
    ? attempts.map((a: { key: string; outcome: string }) => ({ key: a.key, outcome: a.outcome }))
    : [];
}

export type IntakeResult = {
  cards: Array<OpportunityCard>;
  failures: Array<string>;
  /** Candidates left out because the post listed more than MAX_CANDIDATES; queued as the next batch. */
  skipped: Array<Candidate>;
  /** Candidates already saved and decided on (or checked recently): not researched again. */
  seen: Array<SeenCard>;
  /** Research that failed for opportunities already scored: their saved details stand, nothing is retried. */
  refreshFailures: Array<string>;
};

const fetchable = (url: string) => {
  try {
    return !SKIP_FETCH_HOSTS.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

/** Fetch pages for one candidate within the research budget. */
const gatherPages = Effect.fn("gatherPages")(function* (candidate: Candidate) {
  const web = yield* Web;
  const pages: Array<Page> = [];
  const tried = new Set<string>();
  let fetches = 0;
  let searches = 0;

  const tryFetch = Effect.fn("tryFetch")(function* (url: string) {
    const key = canonicalUrl(url);
    if (!key || tried.has(key) || fetches >= RESEARCH_BUDGET.fetches || !fetchable(url)) return;
    tried.add(key);
    fetches++;
    const page = yield* web.fetchPage(url).pipe(Effect.option);
    if (page._tag === "Some") pages.push(page.value);
  });

  for (const url of candidate.urls.slice(0, 2)) yield* tryFetch(url);

  const year = new Date(yield* Clock.currentTimeMillis).getUTCFullYear();
  const name = [candidate.title, candidate.organization].filter(Boolean).join(" ");
  const queries = [
    `${name} official application ${year} ${year + 1}`,
    `${name} eligibility requirements deadline`,
    `${name} how to apply`,
  ];
  const pagesFromSearchTarget = 3;
  let fromSearch = 0;
  for (const query of queries) {
    if (
      searches >= RESEARCH_BUDGET.searches ||
      fetches >= RESEARCH_BUDGET.fetches ||
      fromSearch >= pagesFromSearchTarget
    )
      break;
    searches++;
    const results = yield* web.search(query, 6).pipe(Effect.orElseSucceed(() => []));
    for (const result of rankResults(results, candidate.organization).slice(0, 3)) {
      if (fromSearch >= pagesFromSearchTarget) break;
      const before = pages.length;
      yield* tryFetch(result.url);
      if (pages.length > before) fromSearch++;
    }
  }
  return { pages, searches, fetches };
});

const researchCandidate = Effect.fn("researchCandidate")(function* (candidate: Candidate, userText: string) {
  const llm = yield* Llm;
  const { pages } = yield* gatherPages(candidate);
  const pageBlocks = pages.map(
    (p, i) =>
      `<page index="${i + 1}" url="${p.url}" title="${p.title.replace(/"/g, "'")}">\n${truncate(p.text, PAGE_CHARS_FOR_MODEL)}\n</page>`,
  );
  const report = yield* llm.structured("research", ResearchReport, {
    system: RESEARCH_SYSTEM,
    messages: [
      {
        role: "user",
        content: [
          `<candidate>\n${JSON.stringify(candidate, null, 2)}\n</candidate>`,
          `<user_message>\n${truncate(userText, 4_000)}\n</user_message>`,
          pageBlocks.length ? pageBlocks.join("\n\n") : "<no_pages>No pages could be fetched.</no_pages>",
        ].join("\n\n"),
      },
    ],
  });
  return { report, pages };
});

const assess = Effect.fn("assess")(function* (
  report: ResearchReport,
  facts: ReadonlyArray<{ label: string; value: string; verified: boolean }>,
) {
  const llm = yield* Llm;
  const repo = yield* IntakeRepo;
  const profile = yield* repo.profileContext();
  const output = yield* llm.structured("extract", AssessmentOutput, {
    system: ASSESS_SYSTEM,
    messages: [
      {
        role: "user",
        content: [
          profile.compiled || "# Applicant profile\n(The profile is empty. Treat every requirement as unknown.)",
          `CV tracks on file: ${profile.tracks.length ? profile.tracks.join(", ") : "none"}`,
          "# Opportunity",
          `${report.title} — ${report.organization} (${report.kind})`,
          report.summary,
          report.funding ? `Funding: ${report.funding}` : "",
          report.deadlineText ? `Deadline: ${report.deadlineText}` : "",
          "## Facts",
          ...facts.map((f) => `- ${f.label}: ${f.value}${f.verified ? "" : " (unverified)"}`),
          report.requiredDocuments.length ? `## Required documents\n${report.requiredDocuments.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      },
    ],
  });
  return finalizeAssessment(output, yield* Clock.currentTimeMillis);
});

const processCandidate = Effect.fn("processCandidate")(function* (
  candidate: Candidate,
  input: IntakeInput,
  targetId?: Id<"opportunities">,
) {
  const repo = yield* IntakeRepo;
  const now = yield* Clock.currentTimeMillis;
  const { report, pages } = yield* researchCandidate(candidate, input.text);
  const verified = verifyCitations(
    report,
    pages.map((p) => p.url),
  );
  const assessment = yield* assess(report, verified.facts);

  const fallbackDeadline = parseDeadline(candidate.deadlineIso);
  const deadline = verified.deadline ?? fallbackDeadline;
  const title = report.title || candidate.title;
  const organization = report.organization || candidate.organization;
  const applyUrl = report.applyUrl && canonicalUrl(report.applyUrl) ? report.applyUrl : null;
  const applyEmail = report.applyEmail ?? candidate.applyEmail;

  const draft: OpportunityDraft = {
    title,
    organization,
    kind: report.kind,
    summary: report.summary,
    location: report.location,
    officialUrl: verified.officialUrl,
    deadline,
    deadlineText: report.deadlineText || candidate.deadlineText,
    deadlineVerified: verified.deadlineVerified,
    cycleYear: report.cycleYear,
    funding: report.funding,
    facts: verified.facts,
    requiredDocuments: [...report.requiredDocuments],
    applyMethod: {
      type: applyUrl && /docs\.google\.com\/forms|forms\.gle/.test(applyUrl) ? "googleForm" : report.applyMethod,
      email: applyEmail,
      url: applyUrl,
    },
    assessment,
    sources: pages.map((p) => p.url),
    unverifiedFields: unverifiedFields({ ...report, applyEmail, applyUrl }, pages),
    dedupeKey: dedupeKey({ title, organization, cycleYear: report.cycleYear }),
    intake: {
      source: input.source,
      text: truncate(input.text, 8_000),
      imageStorageId: input.imageStorageId,
      receivedAt: now,
    },
    statusChangedAt: now,
  };
  const id = yield* repo.save(draft, targetId);
  return toCard(id, draft);
});

/**
 * Researches one candidate again for an opportunity saved unscored (a retry),
 * updating that opportunity. Fails as research does; nothing is saved then.
 */
export const researchAgain = (candidate: Candidate, input: IntakeInput, opportunityId: Id<"opportunities">) =>
  processCandidate(candidate, input, opportunityId);

/** Saved without research when research fails, so nothing the user sent is lost. */
const saveUnresearched = Effect.fn("saveUnresearched")(function* (candidate: Candidate, input: IntakeInput) {
  const repo = yield* IntakeRepo;
  const now = yield* Clock.currentTimeMillis;
  const draft: OpportunityDraft = {
    title: candidate.title,
    organization: candidate.organization,
    kind: candidate.kind,
    summary: truncate(candidate.notes, 600),
    location: "",
    officialUrl: null,
    deadline: parseDeadline(candidate.deadlineIso),
    deadlineText: candidate.deadlineText,
    deadlineVerified: false,
    cycleYear: null,
    funding: "",
    facts: [],
    requiredDocuments: [],
    applyMethod: {
      type: candidate.applyEmail ? "email" : "unknown",
      email: candidate.applyEmail,
      url: candidate.urls[0] ?? null,
    },
    assessment: null,
    sources: [],
    unverifiedFields: ["summary", "applyMethod"],
    dedupeKey: dedupeKey({ title: candidate.title, organization: candidate.organization, cycleYear: null }),
    intake: {
      source: input.source,
      text: truncate(input.text, 8_000),
      imageStorageId: input.imageStorageId,
      receivedAt: now,
    },
    statusChangedAt: now,
  };
  const id = yield* repo.save(draft);
  return toCard(id, draft);
});

function toCard(id: Id<"opportunities">, draft: OpportunityDraft): OpportunityCard {
  return {
    id,
    title: draft.title,
    organization: draft.organization,
    score: draft.assessment?.score ?? null,
    verdict: draft.assessment?.verdict ?? null,
    reasons: draft.assessment?.reasons ?? ["Research failed; I'll retry it automatically (or send /retry)."],
    deadline: draft.deadline,
    deadlineVerified: draft.deadlineVerified,
    deadlineText: draft.deadlineText,
    referral: draft.assessment?.referral ?? null,
  };
}

export const MAX_CANDIDATES = 8;

/** Links in the message read before extraction, so a bare link still yields candidates. */
export const INTAKE_LINK_FETCHES = 2;
const INTAKE_PAGE_CHARS = 6_000;

export const runIntake = Effect.fn("runIntake")(function* (input: IntakeInput) {
  if (input.candidates?.length) return yield* researchCandidates(input.candidates, input);
  const llm = yield* Llm;
  const web = yield* Web;
  const urls = extractUrls(input.text);
  // Research re-reads these through the page cache, so this costs no extra fetches.
  const linked = yield* Effect.forEach(
    urls.filter(fetchable).slice(0, INTAKE_LINK_FETCHES),
    (url) => web.fetchPage(url).pipe(Effect.option),
    { concurrency: 2 },
  );
  const pageBlocks = linked.flatMap((p) =>
    p._tag === "Some"
      ? [`<linked_page url="${p.value.url}">\n${truncate(p.value.text, INTAKE_PAGE_CHARS)}\n</linked_page>`]
      : [],
  );
  const prompt = input.text
    ? [`Message:\n${input.text}`, `URLs found: ${urls.join(", ") || "none"}`, ...pageBlocks].join("\n\n")
    : "Screenshot only, no caption.";
  const content: string | Array<ContentPart> = input.image
    ? [{ type: "text", content: prompt }, imagePart(input.image.base64, input.image.mimeType)]
    : prompt;
  const extraction = yield* llm.structured(input.image ? "vision" : "extract", Extraction, {
    system: EXTRACT_SYSTEM,
    messages: [{ role: "user", content }],
  });
  if (!extraction.isOpportunity || extraction.candidates.length === 0) {
    return { cards: [], failures: [], skipped: [], seen: [], refreshFailures: [] } satisfies IntakeResult;
  }

  return yield* researchCandidates(extraction.candidates, input);
});

/**
 * Researches, assesses and saves candidates (deduped, at most MAX_CANDIDATES).
 * A failed candidate is saved unscored and listed in `failures`.
 */
export const researchCandidates = Effect.fn("researchCandidates")(function* (
  found: ReadonlyArray<Candidate>,
  input: IntakeInput,
) {
  const repo = yield* IntakeRepo;
  const unique = dedupeCandidates(found);
  // Already saved and decided on: say so instead of paying for research again.
  const matches = input.forceResearch
    ? unique.map(() => null)
    : yield* repo.findSeen(unique).pipe(Effect.orElseSucceed(() => unique.map(() => null)));
  const seen: Array<SeenCard> = [];
  const fresh: Array<Candidate> = [];
  unique.forEach((candidate, i) => {
    const match = matches[i] ?? null;
    if (!match) fresh.push(candidate);
    else if (!seen.some((s) => s.id === match.id)) seen.push(match);
  });
  if (seen.length) {
    const receivedAt = yield* Clock.currentTimeMillis;
    yield* repo
      .attachIntake(
        seen.map((s) => s.id as Id<"opportunities">),
        { source: input.source, text: truncate(input.text, 8_000), imageStorageId: input.imageStorageId, receivedAt },
      )
      .pipe(Effect.catch((e) => Effect.logError(`could not attach the post to seen opportunities: ${e.message}`)));
  }
  const candidates = fresh.slice(0, MAX_CANDIDATES);
  const skipped = fresh.slice(MAX_CANDIDATES);
  // "Research again" on one opportunity updates it, if the post still reads as that one opportunity.
  const targetId = input.targetId && candidates.length === 1 ? input.targetId : undefined;
  const failures: Array<string> = [];
  const refreshFailures: Array<string> = [];
  const researched = yield* Effect.forEach(
    candidates,
    (candidate) =>
      processCandidate(candidate, input, targetId).pipe(
        Effect.map((card): OpportunityCard | null => card),
        Effect.catch((error) =>
          Effect.gen(function* () {
            const failure = `${candidate.title}: ${error.message}`;
            yield* Effect.logWarning(`research failed for ${candidate.title}: ${error.message}`);
            // Researching a saved opportunity again: it stays as it was.
            if (targetId) {
              refreshFailures.push(failure);
              return null;
            }
            const card = yield* saveUnresearched(candidate, input);
            const repo = yield* IntakeRepo;
            const recorded = yield* repo
              .recordResearchFailure({
                opportunityId: card.id as Id<"opportunities">,
                candidate,
                intake: {
                  source: input.source,
                  text: truncate(input.text, 8_000),
                  imageStorageId: input.imageStorageId,
                },
                telegramChatId: input.telegramChatId ?? null,
                error: error.message,
                attempts: attemptsOf(error),
              })
              .pipe(
                Effect.catch((e) =>
                  Effect.logError(`could not record research failure: ${e.message}`).pipe(Effect.as(true)),
                ),
              );
            (recorded ? failures : refreshFailures).push(failure);
            return card;
          }),
        ),
      ),
    { concurrency: 2 },
  );
  // Two candidates can still resolve to one saved opportunity (e.g. the same
  // official page); report it once.
  const reported = new Set<string>();
  const distinct = researched.filter(
    (card): card is OpportunityCard => card !== null && !reported.has(card.id) && !!reported.add(card.id),
  );
  return { cards: distinct, failures, skipped, seen, refreshFailures } satisfies IntakeResult;
});
