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
  [/degree|certificate of graduation|diploma/i, "degree", "degree certificate"],
  [/reference|recommendation/i, "referenceLetter", "reference letter"],
  [/nysc|national youth service/i, "nysc", "NYSC certificate"],
  [/publication|paper|writing sample/i, "paper", "paper or writing sample"],
];

/**
 * The chosen CV plus one document for every document kind each requirement
 * names; a combined requirement ("transcript and degree certificate") is
 * checked kind by kind. `missing` lists kinds with no matching document, or
 * cut by the attachment cap. Free-text items (e.g. "personal statement") are
 * written, not uploaded, so they are not checked here.
 */
export function chooseAttachments(
  documents: ReadonlyArray<DocRef>,
  requiredDocuments: ReadonlyArray<string>,
  cv: DocRef | null,
): { chosen: Array<DocRef>; missing: Array<string> } {
  const chosen: Array<DocRef> = cv ? [cv] : [];
  const missing: Array<string> = [];
  const seen = new Set<Kind>();
  for (const requirement of requiredDocuments) {
    for (const [pattern, kind, label] of REQUIREMENT_KINDS) {
      if (!pattern.test(requirement) || seen.has(kind)) continue;
      seen.add(kind);
      const doc = kind === "cv" ? cv : documents.find((d) => d.kind === kind);
      if (!doc) missing.push(label);
      else if (!chosen.some((c) => c.id === doc.id)) {
        if (chosen.length < MAX_ATTACHMENTS) chosen.push(doc);
        else missing.push(`${label} (over the ${MAX_ATTACHMENTS}-file limit)`);
      }
    }
  }
  return { chosen, missing };
}
