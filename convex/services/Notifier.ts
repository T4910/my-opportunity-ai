/**
 * Outgoing Telegram messages, through grammY's `Api` client.
 */
import { Api, InlineKeyboard } from "grammy";
import { Context, Effect, Layer } from "effect";
import { requiredEnv } from "../lib/env";
import type { OutgoingMessage } from "../model/telegram";
import { truncate } from "../model/text";
import { NotifyError } from "./errors";

export const TELEGRAM_MAX_CHARS = 4096;

export type DownloadedFile = { base64: string; mimeType: string; bytes: Uint8Array };

export class Notifier extends Context.Service<
  Notifier,
  {
    send(chatId: number, message: OutgoingMessage): Effect.Effect<void, NotifyError>;
    answerCallback(callbackId: string, text: string): Effect.Effect<void, NotifyError>;
    downloadFile(fileId: string): Effect.Effect<DownloadedFile, NotifyError>;
  }
>()("opportunitist/services/Notifier") {
  static readonly telegram = Layer.sync(Notifier, () => {
    // Resolved per call so a deployment without a bot token can still run
    // web-only flows; the failure surfaces as a NotifyError when sending.
    let client: Api | null = null;
    const api = () => (client ??= new Api(requiredEnv("TELEGRAM_BOT_TOKEN")));
    const attempt = <A>(message: string, f: () => Promise<A>) =>
      Effect.tryPromise({ try: f, catch: (cause) => new NotifyError({ message, cause }) });

    return Notifier.of({
      send: (chatId, message) =>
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
      answerCallback: (callbackId, text) =>
        attempt("Telegram answerCallbackQuery failed", async () => {
          await api().answerCallbackQuery(callbackId, { text: truncate(text, 190) });
        }),
      downloadFile: (fileId) =>
        attempt("Telegram file download failed", async () => {
          const file = await api().getFile(fileId);
          if (!file.file_path) throw new Error("Telegram returned no file path");
          const response = await fetch(
            `https://api.telegram.org/file/bot${requiredEnv("TELEGRAM_BOT_TOKEN")}/${file.file_path}`,
          );
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const bytes = new Uint8Array(await response.arrayBuffer());
          const ext = file.file_path.split(".").pop()?.toLowerCase();
          const mimeType = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
          let binary = "";
          for (const byte of bytes) binary += String.fromCharCode(byte);
          return { base64: btoa(binary), mimeType, bytes };
        }),
    });
  });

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
