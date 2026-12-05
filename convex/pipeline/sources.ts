/**
 * Reading a linked source (portfolio, blog, GitHub…) into the vault: a short
 * summary for the compiled profile and, for the applicant's own writing, voice
 * notes and a writing sample for the drafting pipeline.
 */
import { Effect } from "effect";
import { SOURCE_SYSTEM } from "../model/prompts";
import { SourceDigest } from "../model/schemas";
import { truncate } from "../model/text";
import { Llm } from "../services/Llm";
import { Web } from "../services/Web";

export type SourceKind = "portfolio" | "blog" | "github" | "linkedin" | "scholar" | "other";

const PAGE_CHARS = 12_000;
export const SAMPLE_CHARS = 4_000;
const MAX_TRAITS = 6;

export type SourceDigestResult = {
  title: string;
  summary: string;
  styleTraits: Array<string>;
  /** Set for the applicant's own writing (blog posts). */
  sample: string | null;
};

export const digestSource = Effect.fn("digestSource")(function* (url: string, kind: SourceKind) {
  const web = yield* Web;
  const llm = yield* Llm;
  const page = yield* web.fetchPage(url);
  const ownWriting = kind === "blog";
  const digest = yield* llm.structured("extract", SourceDigest, {
    system: SOURCE_SYSTEM,
    messages: [
      {
        role: "user",
        content: `<source kind="${kind}" url="${url}" own_writing="${ownWriting}">\n${truncate(page.text, PAGE_CHARS)}\n</source>`,
      },
    ],
  });
  return {
    title: page.title || url,
    summary: digest.summary.trim(),
    styleTraits: ownWriting
      ? digest.styleTraits
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, MAX_TRAITS)
      : [],
    sample: ownWriting ? truncate(page.text, SAMPLE_CHARS) : null,
  } satisfies SourceDigestResult;
});

/** Keeps existing traits first, adds new ones without duplicates. */
export function mergeTraits(existing: ReadonlyArray<string>, added: ReadonlyArray<string>, max = 12): Array<string> {
  const seen = new Set(existing.map((t) => t.toLowerCase()));
  const merged = [...existing];
  for (const t of added) {
    if (!seen.has(t.toLowerCase())) {
      seen.add(t.toLowerCase());
      merged.push(t);
    }
  }
  return merged.slice(0, max);
}
