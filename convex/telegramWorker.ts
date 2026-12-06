"use node";

/**
 * Handles Telegram commands, button presses and chat messages. Intake runs
 * are handled by intakeWorker.ts.
 */
import { v } from "convex/values";
import { Effect } from "effect";
import { internalAction, type ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import {
  HELP_TEXT,
  deadlineLabel,
  formatErrorLog,
  formatFailures,
  formatMemorySuggestion,
  parseUpdate,
  type Command,
  type OutgoingMessage,
  type TgUpdate,
} from "./model/telegram";
import { escapeHtml } from "./model/text";
import { Notifier } from "./services/Notifier";
import { runApp } from "./services/runtime";

const DAY = 24 * 60 * 60 * 1000;

const call = <A>(f: () => Promise<A>) =>
  Effect.tryPromise({ try: f, catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))) });

function listMessage(
  heading: string,
  rows: ReadonlyArray<{
    id: string;
    title: string;
    organization: string;
    status: string;
    deadline: number | null;
    deadlineVerified: boolean;
    deadlineText: string;
    score: number | null;
  }>,
  now: number,
): OutgoingMessage {
  if (rows.length === 0) return { text: `${heading}\nNothing here.`, buttons: [] };
  const lines = rows.map(
    (r) =>
      `• <b>${escapeHtml(r.title)}</b>${r.organization ? ` — ${escapeHtml(r.organization)}` : ""}\n  <code>${r.score ?? "–"}/100</code> · ${r.status} · ${deadlineLabel(r, now)}\n  <code>${r.id}</code>`,
  );
  return { text: `${heading}\n${lines.join("\n")}`, buttons: [] };
}

const handleCommand = (ctx: ActionCtx, chatId: number, command: Command) =>
  Effect.gen(function* () {
    const notifier = yield* Notifier;
    const now = Date.now();
    switch (command.name) {
      case "start":
      case "help":
        return yield* notifier.send(chatId, { text: HELP_TEXT, buttons: [] });
      case "list": {
        const rows = yield* call(() => ctx.runQuery(internal.opportunities.openSummary, { dueWithinMs: null, now }));
        return yield* notifier.send(chatId, listMessage("<b>Open opportunities</b>", rows, now));
      }
      case "due": {
        const rows = yield* call(() =>
          ctx.runQuery(internal.opportunities.openSummary, { dueWithinMs: 14 * DAY, now }),
        );
        return yield* notifier.send(chatId, listMessage("<b>Due in the next 14 days</b>", rows, now));
      }
      case "providers": {
        const rows = yield* call(() => ctx.runQuery(internal.providers.cooldownList, { now }));
        const text = rows.length
          ? `<b>Cooling down</b>\n${rows
              .map(
                (r) =>
                  `• <code>${escapeHtml(r.key)}</code> until ${new Date(r.until).toISOString().slice(11, 16)} UTC — ${escapeHtml(r.reason.slice(0, 120))}`,
              )
              .join("\n")}`
          : "All providers are available.";
        return yield* notifier.send(chatId, { text, buttons: [] });
      }
      case "retry": {
        const rows = yield* call(() => ctx.runQuery(internal.failures.openList, {}));
        return yield* notifier.send(chatId, formatFailures(rows, now));
      }
      case "errors": {
        const rows = yield* call(() => ctx.runQuery(internal.failures.logTail, { limit: 10 }));
        return yield* notifier.send(chatId, formatErrorLog(rows));
      }
      case "skip":
      case "applied": {
        const id = yield* call(() => ctx.runQuery(internal.opportunities.resolveId, { id: command.id }));
        if (!id)
          return yield* notifier.send(chatId, {
            text: "No opportunity with that id. Use /list to see ids.",
            buttons: [],
          });
        const { title } = yield* call(() =>
          ctx.runMutation(internal.opportunities.setStatusInternal, {
            id,
            status: command.name === "skip" ? "skipped" : "applied",
          }),
        );
        return yield* notifier.send(chatId, {
          text: `${command.name === "skip" ? "⏭ Skipped" : "✅ Marked applied"}: <b>${escapeHtml(title)}</b>`,
          buttons: [],
        });
      }
      case "chat":
        if (!command.text) {
          return yield* notifier.send(chatId, {
            text: "Send /chat followed by your message, or just type it.",
            buttons: [],
          });
        }
        return yield* call(() => ctx.runMutation(internal.chat.sendFromTelegram, { chatId, text: command.text }));
      case "new":
        yield* call(() => ctx.runMutation(internal.chat.newTelegramThread, {}));
        return yield* notifier.send(chatId, { text: "🆕 New chat started.", buttons: [] });
      case "compact": {
        const threadId = yield* call(() => ctx.runQuery(internal.chat.telegramThread, {}));
        if (!threadId) return yield* notifier.send(chatId, { text: "No chat to compact yet.", buttons: [] });
        return yield* call(() =>
          ctx.scheduler.runAfter(0, internal.chatWorker.compact, { threadId, telegramChatId: chatId }),
        );
      }
      case "memory": {
        const pending = yield* call(() => ctx.runQuery(internal.chat.pendingSuggestionsInternal, {}));
        if (pending.length === 0)
          return yield* notifier.send(chatId, { text: "Nothing waiting to be remembered.", buttons: [] });
        for (const s of pending.slice(0, 10)) yield* notifier.send(chatId, formatMemorySuggestion(s));
        return;
      }
    }
  });

export const handleUpdate = internalAction({
  args: { update: v.any() },
  handler: async (ctx, { update }) => {
    const inbound = parseUpdate(update as TgUpdate);
    await runApp(
      ctx,
      Effect.gen(function* () {
        const notifier = yield* Notifier;
        switch (inbound.type) {
          case "command":
            return yield* handleCommand(ctx, inbound.chatId, inbound.command);
          case "chat":
            return yield* call(() =>
              ctx.runMutation(internal.chat.sendFromTelegram, { chatId: inbound.chatId, text: inbound.text }),
            ).pipe(
              Effect.asVoid,
              Effect.catch((error) =>
                notifier.send(inbound.chatId, { text: `❌ ${escapeHtml(error.message)}`, buttons: [] }),
              ),
            );
          case "callback": {
            const action = inbound.action;
            if (action.kind === "memory") {
              const outcome = yield* call(() =>
                ctx.runMutation(internal.chat.resolveSuggestionInternal, {
                  id: action.suggestionId,
                  accept: action.accept,
                }),
              );
              return yield* notifier.answerCallback(inbound.callbackId, outcome);
            }
            if (action.kind === "retry") {
              const started = yield* call(() =>
                ctx.runMutation(internal.failures.retryFromTelegram, { id: action.failureId }),
              );
              return yield* notifier.answerCallback(
                inbound.callbackId,
                started ? `🔁 Retrying ${started} item${started === 1 ? "" : "s"}…` : "Nothing left to retry.",
              );
            }
            const id = yield* call(() => ctx.runQuery(internal.opportunities.resolveId, { id: action.opportunityId }));
            if (!id) return yield* notifier.answerCallback(inbound.callbackId, "That opportunity no longer exists.");
            if (action.kind === "draft") {
              yield* call(() =>
                ctx.runMutation(internal.applications.prepareFromTelegram, { id, chatId: inbound.chatId }),
              );
              return yield* notifier.answerCallback(inbound.callbackId, "Preparing…");
            }
            const { title } = yield* call(() =>
              ctx.runMutation(internal.opportunities.setStatusInternal, {
                id,
                status: action.kind === "skip" ? "skipped" : "applied",
              }),
            );
            return yield* notifier.answerCallback(
              inbound.callbackId,
              `${action.kind === "skip" ? "Skipped" : "Marked applied"}: ${title}`,
            );
          }
          case "intake":
          case "ignored":
            return;
        }
      }).pipe(
        Effect.catch((error) =>
          Effect.gen(function* () {
            const notifier = yield* Notifier;
            if (inbound.chatId === null) return;
            yield* notifier
              .send(inbound.chatId, { text: `❌ ${escapeHtml(error.message.slice(0, 500))}`, buttons: [] })
              .pipe(Effect.ignore);
          }),
        ),
      ),
    );
  },
});
