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

/**
 * The chosen CV plus one document per required kind the vault has. `missing`
 * lists requirements with no matching document, or cut by the attachment cap.
 */
export function chooseAttachments(
  documents: ReadonlyArray<DocRef>,
  requiredDocuments: ReadonlyArray<string>,
  cv: DocRef | null,
): { chosen: Array<DocRef>; missing: Array<string> } {
  const chosen: Array<DocRef> = cv ? [cv] : [];
  const missing: Array<string> = [];
  for (const requirement of requiredDocuments) {
    const kinds = REQUIREMENT_KINDS.filter(([pattern]) => pattern.test(requirement)).map(([, kind]) => kind);
    if (kinds.length === 0) continue; // CVs and free-text items (e.g. "statement") aren't vault documents
    const doc = documents.find((d) => kinds.includes(d.kind));
    if (!doc) missing.push(requirement);
    else if (!chosen.some((c) => c.id === doc.id)) {
      if (chosen.length < MAX_ATTACHMENTS) chosen.push(doc);
      else missing.push(`${requirement} (over the ${MAX_ATTACHMENTS}-file limit)`);
    }
  }
  return { chosen, missing };
}
