/**
 * Reads a file into text once, so every model (even text-only ones) can use
 * it afterwards: text files directly, images and PDFs through the vision
 * chain (Gemini reads PDFs; the image-only fallbacks can't).
 */
import { Effect } from "effect";
import { fileKind, MAX_FILE_TEXT } from "../model/files";
import { READ_FILE_SYSTEM } from "../model/prompts";
import { truncate } from "../model/text";
import { Llm, imagePart } from "../services/Llm";
import type { ContentPart } from "@tanstack/ai";

export type FileData = { name: string; mimeType: string; base64: string };

function decodeUtf8(base64: string): string {
  const binary = atob(base64);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

const pdfPart = (base64: string): ContentPart =>
  ({ type: "document", source: { type: "data", value: base64, mimeType: "application/pdf" } }) as ContentPart;

export const readFile = Effect.fn("readFile")(function* (file: FileData) {
  const kind = fileKind(file.mimeType);
  if (kind === null) return yield* Effect.fail(new Error(`can't read ${file.mimeType} files`));
  if (kind === "text") return truncate(decodeUtf8(file.base64).trim(), MAX_FILE_TEXT);
  const llm = yield* Llm;
  const text = yield* llm.text("vision", {
    system: READ_FILE_SYSTEM,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", content: `File: ${file.name}` },
          kind === "pdf" ? pdfPart(file.base64) : imagePart(file.base64, file.mimeType),
        ],
      },
    ],
  });
  return truncate(text.trim(), MAX_FILE_TEXT);
});
