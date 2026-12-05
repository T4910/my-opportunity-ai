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

const REQUIREMENT_KINDS: ReadonlyArray<[RegExp, Doc<"documents">["kind"]]> = [
  [/transcript|academic record/i, "transcript"],
  [/degree|certificate of graduation|diploma/i, "degree"],
  [/reference|recommendation/i, "referenceLetter"],
  [/nysc|national youth service/i, "nysc"],
  [/publication|paper|writing sample/i, "paper"],
];

/** The chosen CV plus one document per required kind the vault has. */
export function chooseAttachments(
  documents: ReadonlyArray<DocRef>,
  requiredDocuments: ReadonlyArray<string>,
  cv: DocRef | null,
): Array<DocRef> {
  const chosen: Array<DocRef> = cv ? [cv] : [];
  const kinds = new Set<Doc<"documents">["kind"]>();
  for (const requirement of requiredDocuments) {
    for (const [pattern, kind] of REQUIREMENT_KINDS) if (pattern.test(requirement)) kinds.add(kind);
  }
  for (const kind of kinds) {
    const doc = documents.find((d) => d.kind === kind);
    if (doc && !chosen.some((c) => c.id === doc.id)) chosen.push(doc);
  }
  return chosen.slice(0, MAX_ATTACHMENTS);
}
