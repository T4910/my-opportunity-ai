/**
 * Outgoing Telegram messages, through grammY's `Api` client.
 */
import { Api, InlineKeyboard } from "grammy";
import { Context, Effect, Layer } from "effect";
import { requiredEnv } from "../lib/env";
import type { OutgoingMessage } from "../model/telegram";
import { truncate } from "../model/text";
import { NotifyError } from "./errors";
import { Redactor, redactHtml } from "./Redactor";

export const TELEGRAM_MAX_CHARS = 4096;

/**
 * Reads a response body, stopping as soon as it passes `maxBytes`. Size
 * metadata is optional, so the bytes themselves are counted.
 */
export async function readCapped(response: Response, maxBytes: number, tooBig: () => Error): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) throw tooBig();
    return bytes;
  }
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw tooBig();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export type DownloadedFile = { base64: string; mimeType: string; bytes: Uint8Array };

export class Notifier extends Context.Service<
  Notifier,
  {
    send(chatId: number, message: OutgoingMessage): Effect.Effect<void, NotifyError>;
    answerCallback(callbackId: string, text: string): Effect.Effect<void, NotifyError>;
    /** Fails with a readable message, before downloading when possible, for files over `maxBytes`. */
    downloadFile(fileId: string, maxBytes: number): Effect.Effect<DownloadedFile, NotifyError>;
  }
>()("opportunitist/services/Notifier") {
  static readonly telegram = Layer.effect(
    Notifier,
    Effect.gen(function* () {
      const redactor = yield* Redactor;
      // Resolved per call so a deployment without a bot token can still run
      // web-only flows; the failure surfaces as a NotifyError when sending.
      let client: Api | null = null;
      const api = () => (client ??= new Api(requiredEnv("TELEGRAM_BOT_TOKEN")));
      const attempt = <A>(message: string, f: () => Promise<A>) =>
        Effect.tryPromise({
          try: f,
          catch: (cause) => (cause instanceof NotifyError ? cause : new NotifyError({ message, cause })),
        });

      /** The Telegram boundary: message and button text are redacted before sending. */
      const redacted = (message: OutgoingMessage) =>
        Effect.gen(function* () {
          const text = yield* redactHtml(message.text).pipe(Effect.provideService(Redactor, redactor));
          const buttons = yield* Effect.forEach(message.buttons, (row) =>
            Effect.forEach(row, (b) => Effect.map(redactor.redact(b.text), (t) => ({ ...b, text: t }))),
          );
          return { text, buttons };
        }).pipe(Effect.mapError((cause) => new NotifyError({ message: "redaction failed", cause })));

      const tooBig = (maxBytes: number) =>
        new NotifyError({
          message: `That file is over ${Math.round(maxBytes / 1024 / 1024)} MB. Send it as a photo (compressed), not as a file.`,
          cause: null,
        });

      return Notifier.of({
        send: (chatId, original) =>
          Effect.flatMap(redacted(original), (message) =>
            attempt("Telegram sendMessage failed", async () => {
              const keyboard = new InlineKeyboard();
              message.buttons.forEach((row, index) => {
                if (index > 0) keyboard.row();
                for (const button of row) {
                  if (button.url) keyboard.url(button.text, button.url);
                  else keyboard.text(button.text, button.callback_data ?? "noop");
                }
              });
              await api().sendMessage(chatId, truncate(message.text, TELEGRAM_MAX_CHARS), {
                parse_mode: "HTML",
                link_preview_options: { is_disabled: true },
                ...(message.buttons.length ? { reply_markup: keyboard } : {}),
              });
            }),
          ),
        answerCallback: (callbackId, text) =>
          Effect.flatMap(
            Effect.mapError(redactor.redact(text), (cause) => new NotifyError({ message: "redaction failed", cause })),
            (safe) =>
              attempt("Telegram answerCallbackQuery failed", async () => {
                await api().answerCallbackQuery(callbackId, { text: truncate(safe, 190) });
              }),
          ),
        downloadFile: (fileId, maxBytes) =>
          Effect.gen(function* () {
            // getFile itself refuses files over Telegram's 20 MB bot limit.
            const file = yield* Effect.tryPromise({
              try: () => api().getFile(fileId),
              catch: (cause) =>
                /too big/i.test(String(cause))
                  ? tooBig(maxBytes)
                  : new NotifyError({ message: "Telegram getFile failed", cause }),
            });
            if (file.file_size !== undefined && file.file_size > maxBytes) return yield* tooBig(maxBytes);
            return yield* attempt("Telegram file download failed", async () => {
              if (!file.file_path) throw new Error("Telegram returned no file path");
              const response = await fetch(
                `https://api.telegram.org/file/bot${requiredEnv("TELEGRAM_BOT_TOKEN")}/${file.file_path}`,
              );
              if (!response.ok) throw new Error(`HTTP ${response.status}`);
              const length = Number(response.headers.get("content-length") ?? 0);
              if (length > maxBytes) throw tooBig(maxBytes);
              const bytes = await readCapped(response, maxBytes, () => tooBig(maxBytes));
              const ext = file.file_path.split(".").pop()?.toLowerCase();
              const mimeType = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
              let binary = "";
              for (const byte of bytes) binary += String.fromCharCode(byte);
              return { base64: btoa(binary), mimeType, bytes };
            });
          }),
      });
    }),
  );

  /** Records messages instead of sending them. */
  static recording(files: Record<string, DownloadedFile> = {}) {
    const sent: Array<{ chatId: number; message: OutgoingMessage }> = [];
    const answered: Array<{ callbackId: string; text: string }> = [];
    const layer = Layer.succeed(
      Notifier,
      Notifier.of({
        send: (chatId, message) => Effect.sync(() => void sent.push({ chatId, message })),
        answerCallback: (callbackId, text) => Effect.sync(() => void answered.push({ callbackId, text })),
        downloadFile: (fileId) => {
          const file = files[fileId];
          return file
            ? Effect.succeed(file)
            : Effect.fail(new NotifyError({ message: `no fixture file ${fileId}`, cause: null }));
        },
      }),
    );
    return { layer, sent, answered };
  }
}
