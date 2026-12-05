/**
 * Discovery: read a watched listing page, pick out new opportunities that fit
 * the user's preferences, and run them through the normal research pipeline.
 *
 * Expensive and fragile, so it is budgeted: each source contributes at most
 * `PER_SOURCE_LIMIT` new opportunities, and the caller caps the whole run.
 */
import { Clock, Effect } from "effect";
import { DISCOVER_SYSTEM } from "../model/prompts";
import { Extraction, type Candidate } from "../model/schemas";
import { normalizeName, parseDeadline, truncate } from "../model/text";
import { Llm } from "../services/Llm";
import { Web } from "../services/Web";
import { IntakeRepo, researchCandidates } from "./intake";

export const PER_SOURCE_LIMIT = 3;
/** Listing pages change daily; re-read them if the cached copy is older than this. */
export const LISTING_MAX_AGE_MS = 20 * 60 * 60 * 1000;
export const MAX_SEEN_KEYS = 500;
const PAGE_CHARS = 20_000;

export type WatchSource = { url: string; label: string; seenKeys: ReadonlyArray<string> };

export const seenKey = (c: Pick<Candidate, "title" | "organization">) =>
  `${normalizeName(c.title)}|${normalizeName(c.organization)}`;

/**
 * Splits unseen candidates whose deadline (if known) is not past into the
 * first `limit` to research now and the overflow left for the next run.
 */
export function pickNew(
  candidates: ReadonlyArray<Candidate>,
  seen: ReadonlyArray<string>,
  now: number,
  limit: number,
): { fresh: Array<Candidate>; overflow: Array<Candidate> } {
  const known = new Set(seen);
  const open: Array<Candidate> = [];
  for (const c of candidates) {
    const key = seenKey(c);
    if (known.has(key)) continue;
    known.add(key);
    const deadline = parseDeadline(c.deadlineIso);
    if (deadline !== null && deadline < now) continue;
    open.push(c);
  }
  return { fresh: open.slice(0, limit), overflow: open.slice(limit) };
}

/** Newest first, capped, so the list doesn't grow forever. */
export function mergeSeen(seen: ReadonlyArray<string>, added: ReadonlyArray<string>): Array<string> {
  return [...new Set([...added, ...seen])].slice(0, MAX_SEEN_KEYS);
}

/**
 * `charge` is called with the number of candidates just before they are
 * researched, so the caller's budget counts them even if this source then
 * fails or dies part-way through.
 */
export const discoverFromSource = Effect.fn("discoverFromSource")(function* (
  source: WatchSource,
  limit: number,
  charge: (attempts: number) => void = () => {},
) {
  const web = yield* Web;
  const llm = yield* Llm;
  const repo = yield* IntakeRepo;
  const now = yield* Clock.currentTimeMillis;

  const page = yield* web.fetchPage(source.url, { maxAgeMs: LISTING_MAX_AGE_MS });
  const profile = yield* repo.profileContext();
  const extraction = yield* llm.structured("extract", Extraction, {
    system: DISCOVER_SYSTEM,
    messages: [
      {
        role: "user",
        content: [
          profile.compiled || "# Applicant profile\n(empty: include everything relevant to a new graduate)",
          `Today: ${new Date(now).toISOString().slice(0, 10)}`,
          `<listing url="${page.url}" label="${source.label.replace(/"/g, "'")}">\n${truncate(page.text, PAGE_CHARS)}\n</listing>`,
        ].join("\n\n"),
      },
    ],
  });
  const found = extraction.isOpportunity ? extraction.candidates : [];
  const { fresh, overflow } = pickNew(found, source.seenKeys, now, Math.min(limit, PER_SOURCE_LIMIT));
  if (fresh.length) yield* Effect.sync(() => charge(fresh.length));
  const result = fresh.length
    ? yield* researchCandidates(fresh, {
        text: `Found on ${source.label || source.url} (${source.url})`,
        image: null,
        source: "discovery",
        imageStorageId: null,
      })
    : { cards: [], failures: [], skipped: [] };

  // Researched and closed items count as seen; the overflow stays unseen so a
  // later run picks it up.
  const later = new Set(overflow.map(seenKey));
  return {
    cards: result.cards,
    failures: result.failures,
    /** Candidates sent to research, whatever came of them; this is what the budget counts. */
    attempted: fresh.length,
    remaining: overflow.length,
    seenKeys: mergeSeen(
      source.seenKeys,
      found.map(seenKey).filter((k) => !later.has(k)),
    ),
  };
});
