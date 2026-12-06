/**
 * Pure choices for preparing an application: which CV and which other
 * documents to attach.
 */
import type { Doc, Id } from "../_generated/dataModel";

export type DocRef = Pick<Doc<"documents">, "kind" | "title" | "track" | "fileName"> & { id: Id<"documents"> };

export const MAX_ATTACHMENTS = 5;

/** The CV for the suggested track, else the only or first CV. */
export function chooseCv(documents: ReadonlyArray<DocRef>, suggestedTrack: string | null): DocRef | null {
  const cvs = documents.filter((d) => d.kind === "cv");
  if (cvs.length === 0) return null;
  const track = suggestedTrack?.trim().toLowerCase();
  return (track ? cvs.find((d) => d.track === track) : undefined) ?? cvs[0] ?? null;
}

type Kind = Doc<"documents">["kind"];

const REQUIREMENT_KINDS: ReadonlyArray<[RegExp, Kind, string]> = [
  [/\bcv\b|curriculum vitae|r[eé]sum[eé]/i, "cv", "CV"],
  [/transcript|academic record/i, "transcript", "transcript"],
  [/degree|graduation|diploma/i, "degree", "degree certificate"],
  [/reference|recommendation/i, "referenceLetter", "reference letter"],
  [/nysc|national (?:youth )?service/i, "nysc", "NYSC certificate"],
  [/publication|paper|writing sample/i, "paper", "paper or writing sample"],
  [
    /ielts|toefl|\bpte\b|duolingo|\bgre\b|\bgmat\b|language (?:test|proficiency)|test (?:score|result)|(?<!degree |graduation |nysc |service )certificate/i,
    "certificate",
    "certificate or test result",
  ],
];

const SPECIFIC_CERTIFICATE =
  /\b(?:degree|graduation|nysc|national (?:youth )?service)\s+certificates?|certificates?\s+of\s+(?:graduation|national (?:youth )?service)/gi;

/** Things to upload that no vault kind covers, e.g. a passport scan. */
const UPLOAD = /\b(?:copy|scan|proof|passport|id\b|identity|birth|letter|document|photo|portfolio|evidence)/i;
/** Things written for the application, not uploaded from the vault. */
const WRITTEN = /statement|essay|motivation|cover letter|proposal|personal|form\b/i;
const ALTERNATIVES = /\bor\b|\beither\b|\//i;
/** Splits "CV and either a transcript or a degree certificate" into what is needed together. */
const CONJUNCTION = /\band\b|\bplus\b|[,;&+]/i;

/**
 * The chosen CV plus documents for what each requirement names.
 * "Transcript and degree certificate" needs both; "transcript or degree
 * certificate" is met by either; "CV and either a transcript or a degree
 * certificate" needs the CV plus one of the other two. `missing` lists what the vault lacks or the
 * attachment cap cut. `unmatched` lists upload requirements no vault kind
 * covers (e.g. a passport scan) for the user to check by hand. Written items
 * (statements, essays) are drafted, not uploaded, so they are not listed.
 */
export function chooseAttachments(
  documents: ReadonlyArray<DocRef>,
  requiredDocuments: ReadonlyArray<string>,
  cv: DocRef | null,
): { chosen: Array<DocRef>; missing: Array<string>; unmatched: Array<string> } {
  const chosen: Array<DocRef> = cv ? [cv] : [];
  const missing: Array<string> = [];
  const unmatched: Array<string> = [];
  const seen = new Set<string>();
  const find = (kind: Kind) => (kind === "cv" ? cv : (documents.find((d) => d.kind === kind) ?? null));
  const attach = (doc: DocRef, label: string) => {
    if (chosen.some((c) => c.id === doc.id)) return;
    if (chosen.length < MAX_ATTACHMENTS) chosen.push(doc);
    else missing.push(`${label} (over the ${MAX_ATTACHMENTS}-file limit)`);
  };
  for (const requirement of requiredDocuments) {
    // Each part joined by "and" is judged on its own: "CV and passport scan"
    // attaches the CV and flags the scan.
    for (const clause of requirement.split(CONJUNCTION).map((c) => c.trim())) {
      if (!clause) continue;
      // "Certificate of graduation" and "NYSC certificate" are specific kinds;
      // only a certificate left once those phrases are removed is a generic one
      // ("degree certificate or professional certificate" offers both).
      const generic = clause.replace(SPECIFIC_CERTIFICATE, " ");
      const matched = REQUIREMENT_KINDS.filter(([pattern, kind]) =>
        pattern.test(kind === "certificate" ? generic : clause),
      );
      if (matched.length === 0) {
        if (UPLOAD.test(clause) && !WRITTEN.test(clause)) unmatched.push(clause);
        continue;
      }
      if (matched.length > 1 && ALTERNATIVES.test(clause)) {
        const label = matched.map(([, , l]) => l).join(" or ");
        if (seen.has(label)) continue;
        seen.add(label);
        const hit = matched.map(([, kind, l]) => ({ doc: find(kind), l })).find((m) => m.doc !== null);
        if (hit?.doc) attach(hit.doc, hit.l);
        else missing.push(label);
        continue;
      }
      for (const [, kind, label] of matched) {
        if (seen.has(kind)) continue;
        seen.add(kind);
        const doc = find(kind);
        if (doc) attach(doc, label);
        else missing.push(label);
      }
    }
  }
  return { chosen, missing, unmatched };
}

// ---- cover letters --------------------------------------------------------------

type OpportunityKind = Doc<"opportunities">["kind"];

/** Kinds close enough that one cover letter can stand in for another. */
const FAMILY: Record<OpportunityKind, "study" | "work" | null> = {
  masters: "study",
  phd: "study",
  scholarship: "study",
  fellowship: "study",
  research: "study",
  grant: "study",
  job: "work",
  internship: "work",
  conference: null,
  other: null,
};

/**
 * The owner's cover letter to build on: the one for this kind of opportunity
 * (`track` holds the kind), else one for a close kind (a scholarship letter
 * for a Masters), else one marked for any kind. A job letter is never used
 * for a PhD.
 */
export function chooseCoverLetter<T extends { track: string | null }>(
  letters: ReadonlyArray<T>,
  kind: OpportunityKind,
): T | null {
  const family = FAMILY[kind];
  return (
    letters.find((l) => l.track === kind) ??
    letters.find((l) => family !== null && l.track !== null && FAMILY[l.track as OpportunityKind] === family) ??
    letters.find((l) => l.track === null) ??
    null
  );
}
