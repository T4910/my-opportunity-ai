/**
 * Files the owner hands over (chat attachments, cover letters): which ones can
 * be read, and how a read file is shown to a model. Pure.
 */

export const MAX_FILE_BYTES = 15 * 1024 * 1024;
export const MAX_ATTACHMENTS = 5;
/** What's kept of a read file; enough for a CV or a few pages of a letter. */
export const MAX_FILE_TEXT = 20_000;

const IMAGE = /^image\/(png|jpe?g|webp|gif|heic|heif)$/;
const TEXT = /^(text\/[\w.+-]+|application\/(json|xml))$/;

export type FileKind = "image" | "pdf" | "text";

/** How a file is read, or null when it can't be. */
export function fileKind(mimeType: string): FileKind | null {
  const m = mimeType.toLowerCase().split(";")[0]!.trim();
  if (IMAGE.test(m)) return "image";
  if (m === "application/pdf") return "pdf";
  if (TEXT.test(m)) return "text";
  return null;
}

export const READABLE_TYPES = "images, PDFs and text files";

/** An attachment as the model sees it, inside the user's message. */
export function attachmentBlock(a: { name: string; text: string | null; error: string | null }): string {
  const name = a.name.replace(/"/g, "'");
  if (a.text) return `<attachment name="${name}">\n${a.text}\n</attachment>`;
  return `<attachment name="${name}">(could not be read${a.error ? `: ${a.error}` : ""})</attachment>`;
}
