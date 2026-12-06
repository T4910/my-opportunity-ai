/**
 * Parsing Telegram updates and formatting replies. Pure.
 *
 * Replies use Telegram's HTML parse mode, so every interpolated value goes
 * through `escapeHtml`.
 */
import { escapeHtml, extractUrls, truncate } from "./text";
import { READINESS_LABELS, type Review } from "./review";

export type InlineButton = { text: string; callback_data?: string; url?: string };
export type OutgoingMessage = { text: string; buttons: Array<Array<InlineButton>> };

type TgUser = { id: number };
type TgChat = { id: number };
type TgPhotoSize = { file_id: string; width: number; height: number; file_size?: number };
type TgMessage = {
  message_id: number;
  chat: TgChat;
  from?: TgUser;
  text?: string;
  caption?: string;
  photo?: Array<TgPhotoSize>;
  document?: { file_id: string; mime_type?: string; file_name?: string };
  forward_origin?: unknown;
};
export type TgUpdate = {
  update_id: number;
  message?: TgMessage;
  edited_message?: TgMessage;
  callback_query?: { id: string; from: TgUser; data?: string; message?: { message_id: number; chat: TgChat } };
};

export type Command =
  | { name: "start" | "help" | "due" | "list" | "providers" | "compact" | "memory" | "new" | "retry" | "errors" }
  /** `/chat <text>` forces the general chat, e.g. for a long message that looks like a post. */
  | { name: "chat"; text: string }
  /** `/find <words>`: what I already know about saved opportunities matching the words. */
  | { name: "find"; text: string }
  | { name: "skip" | "applied"; id: string }
  /** With an id, acts on that opportunity; without, lists the saved-for-later ones. */
  | { name: "later" | "review"; id: string | null };

export type Inbound =
  | { type: "command"; chatId: number; command: Command }
  | { type: "intake"; chatId: number; text: string; imageFileId: string | null }
  | { type: "chat"; chatId: number; text: string }
  | { type: "callback"; chatId: number; callbackId: string; action: CallbackAction }
  | { type: "ignored"; chatId: number | null; reason: string };

export type CallbackAction =
  | { kind: "skip" | "applied" | "draft" | "later" | "review"; opportunityId: string }
  /** Research a saved opportunity again although it was already seen. */
  | { kind: "research"; opportunityId: string }
  | { kind: "memory"; suggestionId: string; accept: boolean }
  /** Retry one failure, or every waiting one (`failureId` null). */
  | { kind: "retry"; failureId: string | null };

const COMMANDS = new Set([
  "start",
  "help",
  "due",
  "list",
  "providers",
  "compact",
  "memory",
  "chat",
  "new",
  "retry",
  "errors",
]);

export function parseCommand(text: string): Command | null {
  const match = /^\/([a-z]+)(?:@\w+)?(?:\s+(.*))?$/is.exec(text.trim());
  if (!match) return null;
  const name = match[1]!.toLowerCase();
  const arg = match[2]?.trim() ?? "";
  if ((name === "skip" || name === "applied") && arg) return { name, id: arg };
  if (name === "later" || name === "review") return { name, id: arg || null };
  if (name === "chat" || name === "find") return { name, text: arg };
  if (COMMANDS.has(name)) return { name } as Command;
  return null;
}

export function parseCallback(data: string): CallbackAction | null {
  const [kind, id, extra] = data.split(":");
  if (!id) return null;
  if (kind === "skip" || kind === "applied" || kind === "draft" || kind === "later") return { kind, opportunityId: id };
  if (kind === "rv") return { kind: "review", opportunityId: id };
  if (kind === "rr") return { kind: "research", opportunityId: id };
  if (kind === "rt") return { kind: "retry", failureId: id === "all" ? null : id };
  if (kind === "mem" && (extra === "y" || extra === "n"))
    return { kind: "memory", suggestionId: id, accept: extra === "y" };
  return null;
}

/**
 * Looks like an opportunity? Links, forwards, photos and long pasted posts go
 * to intake; short conversational messages go to the general chat.
 */
export function looksLikeOpportunity(text: string, forwarded: boolean): boolean {
  if (forwarded) return true;
  if (extractUrls(text).length > 0) return true;
  const signals =
    /\b(apply|application|deadline|scholarship|fellowship|internship|vacancy|hiring|job|role|position|phd|masters|msc|funded|stipend|grant|send (your )?cv|resume)\b/i;
  return text.length >= 280 || (text.length >= 60 && signals.test(text));
}

export function parseUpdate(update: TgUpdate): Inbound {
  if (update.callback_query) {
    const cq = update.callback_query;
    const chatId = cq.message?.chat.id ?? cq.from.id;
    const action = cq.data ? parseCallback(cq.data) : null;
    if (!action) return { type: "ignored", chatId, reason: "unknown callback" };
    return { type: "callback", chatId, callbackId: cq.id, action };
  }
  const message = update.message ?? update.edited_message;
  if (!message) return { type: "ignored", chatId: null, reason: "unsupported update" };
  const chatId = message.chat.id;
  const text = (message.text ?? message.caption ?? "").trim();

  const photo = message.photo?.length ? message.photo[message.photo.length - 1]! : null;
  const imageDoc = message.document?.mime_type?.startsWith("image/") ? message.document : null;
  const imageFileId = photo?.file_id ?? imageDoc?.file_id ?? null;
  if (imageFileId) return { type: "intake", chatId, text, imageFileId };

  if (!text) return { type: "ignored", chatId, reason: "empty message" };
  const command = parseCommand(text);
  if (command) return { type: "command", chatId, command };
  if (text.startsWith("/")) return { type: "ignored", chatId, reason: "unknown command" };
  if (looksLikeOpportunity(text, message.forward_origin !== undefined)) {
    return { type: "intake", chatId, text, imageFileId: null };
  }
  return { type: "chat", chatId, text };
}

// ---- formatting --------------------------------------------------------

export type OpportunityCard = {
  id: string;
  title: string;
  organization: string;
  score: number | null;
  verdict: string | null;
  reasons: ReadonlyArray<string>;
  deadline: number | null;
  deadlineVerified: boolean;
  deadlineText: string;
  referral: string | null;
};

const VERDICT_ICON: Record<string, string> = { strong: "🟢", possible: "🟡", unlikely: "🟠", ineligible: "🔴" };

export function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Lagos",
  });
}

export function daysUntil(deadline: number, now: number): number {
  const day = 24 * 60 * 60 * 1000;
  const lagos = (ms: number) => Math.floor((ms + 60 * 60 * 1000) / day);
  return lagos(deadline) - lagos(now);
}

export function deadlineLabel(
  card: Pick<OpportunityCard, "deadline" | "deadlineVerified" | "deadlineText">,
  now: number,
): string {
  if (card.deadline === null)
    return card.deadlineText ? `deadline “${escapeHtml(truncate(card.deadlineText, 40))}” ⚠️` : "deadline unknown ⚠️";
  const days = daysUntil(card.deadline, now);
  const when = days < 0 ? "closed" : days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
  return `due ${formatDate(card.deadline)} (${when})${card.deadlineVerified ? "" : " ⚠️ unverified"}`;
}

// ---- links ----------------------------------------------------------------

/**
 * Web-app actions linked under a message. `prepare`, `later` and `review` open
 * the opportunity's page with `?do=…`, which runs the action once signed in.
 */
export type LinkAction = "open" | "prepare" | "later" | "review" | "apply";

const LINK_LABELS: Record<LinkAction, string> = {
  open: "Open",
  prepare: "Prepare",
  later: "Save for later",
  review: "Review",
  apply: "Apply",
};

export function opportunityUrl(siteUrl: string, id: string, action: LinkAction = "open"): string {
  const base = `${siteUrl}/opportunities/${encodeURIComponent(id)}`;
  if (action === "open") return base;
  if (action === "apply") return `${base}?go=apply`;
  return `${base}?do=${action}`;
}

const escapeAttr = (value: string) => escapeHtml(value).replace(/"/g, "&quot;");

/** One inline link, e.g. `[Open]`. Empty when SITE_URL is unset. */
export function actionLink(siteUrl: string, id: string, action: LinkAction = "open"): string {
  return siteUrl ? `<a href="${escapeAttr(opportunityUrl(siteUrl, id, action))}">[${LINK_LABELS[action]}]</a>` : "";
}

/**
 * The links block that ends a message about one opportunity: a blank line,
 * then `[Open] · [Prepare] · [Save for later]`. Empty when SITE_URL is unset.
 */
export function actionLinks(siteUrl: string, id: string, actions: ReadonlyArray<LinkAction>): string {
  if (!siteUrl || actions.length === 0) return "";
  return `\n\n${actions.map((a) => actionLink(siteUrl, id, a)).join(" · ")}`;
}

/** Buttons that act in the chat itself; the web links are in the message text. */
export function opportunityButtons(id: string): Array<Array<InlineButton>> {
  return [
    [
      { text: "✍️ Prepare", callback_data: `draft:${id}` },
      { text: "🗓 Save for later", callback_data: `later:${id}` },
    ],
    [
      { text: "⏭ Skip", callback_data: `skip:${id}` },
      { text: "✅ Mark applied", callback_data: `applied:${id}` },
    ],
  ];
}

/** A saved opportunity a new post matched, with where the owner stands (model/lookup.ts). */
export type SeenCard = {
  id: string;
  title: string;
  organization: string;
  /** One sentence: "You applied on 3 Mar 2026.", "I told you you're ineligible (…)." */
  summary: string;
  /** Decided on (applied, skipped, later…) or ineligible: no "save for later" button. */
  settled: boolean;
};

/**
 * Fields are cut before escaping, so a message never ends mid-tag or mid-entity
 * and five /find results stay well under Telegram's 4,096 characters.
 */
const seenTitle = (c: SeenCard, max = 120) =>
  `<b>${escapeHtml(truncate(c.title, max))}</b>${c.organization ? ` — ${escapeHtml(truncate(c.organization, 60))}` : ""}`;
const seenSummary = (c: SeenCard, max = 300) => escapeHtml(truncate(c.summary, max));

/** More seen items than this from one post are listed in one message, not one message each. */
export const SEEN_SEPARATELY = 3;
const SEEN_LISTED = 8;

/** "You've already seen this", with a button to research it again anyway. */
export function formatSeen(card: SeenCard, siteUrl: string): OutgoingMessage {
  const buttons: Array<InlineButton> = [{ text: "🔄 Research again", callback_data: `rr:${card.id}` }];
  if (!card.settled) buttons.push({ text: "🗓 Save for later", callback_data: `later:${card.id}` });
  return {
    text: `👀 You've already seen this: ${seenTitle(card)}\n${seenSummary(card)}${actionLinks(siteUrl, card.id, ["open"])}`,
    buttons: [buttons],
  };
}

/** The reply to `/find <words>`. */
export function formatFind(query: string, matches: ReadonlyArray<SeenCard>, siteUrl: string): OutgoingMessage {
  const q = escapeHtml(truncate(query, 80));
  if (!query) return { text: "Tell me what to look for, e.g. <code>/find chevening</code>.", buttons: [] };
  if (matches.length === 0)
    return {
      text: `Nothing saved matches “${q}”. Send me the post or link and I'll research it.`,
      buttons: [],
    };
  const lines = matches.map(
    (c) => `${seenTitle(c)}\n${seenSummary(c)}${siteUrl ? ` ${actionLink(siteUrl, c.id)}` : ""}`,
  );
  const head = matches.length === 1 ? `🔎 Found 1 match for “${q}”` : `🔎 Found ${matches.length} matches for “${q}”`;
  return { text: `${head}\n\n${lines.join("\n\n")}`, buttons: [] };
}

/** Many already-seen items from one post (a roundup): one message, with "Research again" for the first few. */
export function formatSeenList(seen: ReadonlyArray<SeenCard>, siteUrl: string): OutgoingMessage {
  const shown = seen.slice(0, SEEN_LISTED);
  const lines = shown.map(
    (c) => `• ${seenTitle(c, 80)}\n${seenSummary(c, 160)}${siteUrl ? ` ${actionLink(siteUrl, c.id)}` : ""}`,
  );
  const more = seen.length > shown.length ? `\n\n…and ${seen.length - shown.length} more.` : "";
  return {
    text: `👀 You've already seen ${seen.length} of these:\n\n${lines.join("\n\n")}${more}`,
    buttons: shown
      .slice(0, 5)
      .map((c) => [{ text: `🔄 Research again: ${truncate(c.title, 30)}`, callback_data: `rr:${c.id}` }]),
  };
}

export function formatRunResult(
  cards: ReadonlyArray<OpportunityCard>,
  siteUrl: string,
  now: number,
  seen: ReadonlyArray<SeenCard> = [],
): Array<OutgoingMessage> {
  const seenMessages =
    seen.length > SEEN_SEPARATELY ? [formatSeenList(seen, siteUrl)] : seen.map((card) => formatSeen(card, siteUrl));
  if (cards.length === 0 && seenMessages.length) return seenMessages;
  if (cards.length === 0) {
    return [
      { text: "I couldn't find an opportunity in that. Send the post text, a link or a screenshot.", buttons: [] },
    ];
  }
  const ranked = [...cards].sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  const eligible = ranked.filter((c) => c.verdict !== "ineligible");
  const ineligible = ranked.filter((c) => c.verdict === "ineligible");
  const messages: Array<OutgoingMessage> = eligible.map((card) => ({
    text: formatCard(card, now) + actionLinks(siteUrl, card.id, ["open", "prepare", "later"]),
    buttons: opportunityButtons(card.id),
  }));
  if (ineligible.length) {
    const lines = ineligible.map(
      (c) =>
        `🔴 <b>${escapeHtml(truncate(c.title, 120))}</b> — ${escapeHtml(truncate(c.reasons[0] ?? "not eligible", 140))}${siteUrl ? ` ${actionLink(siteUrl, c.id)}` : ""}`,
    );
    messages.push({ text: `<b>Not eligible (${ineligible.length})</b>\n${lines.join("\n")}`, buttons: [] });
  }
  return [...seenMessages, ...messages];
}

export function formatCard(card: OpportunityCard, now: number): string {
  const icon = card.verdict ? (VERDICT_ICON[card.verdict] ?? "⚪") : "⚪";
  const header = `${icon} <b>${escapeHtml(truncate(card.title, 150))}</b>${card.organization ? ` — ${escapeHtml(truncate(card.organization, 80))}` : ""}`;
  const score = card.score === null ? "not scored" : `<code>${card.score}/100</code> ${card.verdict ?? ""}`;
  const reasons = card.reasons.slice(0, 3).map((r) => `• ${escapeHtml(truncate(r, 180))}`);
  const referral =
    card.referral === "required"
      ? "\n🤝 Referral required"
      : card.referral === "helpful"
        ? "\n🤝 A referral would help"
        : "";
  return (
    [header, `${score} · ${deadlineLabel(card, now)}`, ...(reasons.length ? ["Why not 100:", ...reasons] : [])].join(
      "\n",
    ) + referral
  );
}

/** Splits long text on paragraph, then line, boundaries to fit Telegram's limit. */
export function splitForTelegram(text: string, limit = 3_900): Array<string> {
  const chunks: Array<string> = [];
  let rest = text.trim();
  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    const cut = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const at = cut > limit / 2 ? cut : limit;
    chunks.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

/** Chat replies are plain text, escaped; flags and memory suggestions follow as their own messages. */
export function formatChatReply(result: {
  content: string;
  flags: ReadonlyArray<string>;
  suggestions: ReadonlyArray<{ id: string; summary: string }>;
}): Array<OutgoingMessage> {
  const messages: Array<OutgoingMessage> = splitForTelegram(result.content).map((chunk) => ({
    text: escapeHtml(chunk),
    buttons: [],
  }));
  if (result.flags.length) {
    messages.push({
      text: `<i>Writing check: ${escapeHtml(result.flags.slice(0, 4).join("; "))}</i>`,
      buttons: [],
    });
  }
  for (const s of result.suggestions) messages.push(formatMemorySuggestion(s));
  return messages;
}

export function formatMemorySuggestion(s: { id: string; summary: string }): OutgoingMessage {
  return {
    text: `🧠 Remember this? ${escapeHtml(s.summary)}`,
    buttons: [
      [
        { text: "✅ Save", callback_data: `mem:${s.id}:y` },
        { text: "✖️ No", callback_data: `mem:${s.id}:n` },
      ],
    ],
  };
}

export const PREPARE_STARTED = "✍️ Preparing your application…";

const ROUTE_LINE = {
  email: "Email drafted",
  form: "Google Form pre-filled",
  sheet: "Apply sheet ready",
} as const;

/**
 * The reply after an application is prepared. It never includes the draft or
 * answers themselves, since those may hold sensitive values; it links to the
 * web page instead.
 */
export function formatPrepared(
  summary: { title: string; route: keyof typeof ROUTE_LINE; gmailDraftId: string | null; flags: ReadonlyArray<string> },
  id: string,
  siteUrl: string,
): OutgoingMessage {
  const where =
    summary.route === "email"
      ? summary.gmailDraftId
        ? " (in your Gmail drafts; not sent)"
        : " (saved on the apply page; Gmail draft failed)"
      : "";
  const checks = summary.flags.slice(0, 6).map((f) => `• ${escapeHtml(truncate(f, 160))}`);
  const more = summary.flags.length > 6 ? [`…and ${summary.flags.length - 6} more`] : [];
  const text =
    [
      `✅ <b>${escapeHtml(summary.title)}</b>: ${ROUTE_LINE[summary.route]}${where}.`,
      ...(checks.length ? ["Check before sending:", ...checks, ...more] : []),
    ].join("\n") + actionLinks(siteUrl, id, summary.route === "email" ? ["open"] : ["open", "apply"]);
  const buttons: Array<Array<InlineButton>> = summary.gmailDraftId
    ? [[{ text: "📧 Gmail drafts", url: "https://mail.google.com/mail/#drafts" }]]
    : [];
  return { text, buttons };
}

/** The reviewer's findings for one opportunity (see model/review.ts). */
export function formatReview(
  o: { id: string; title: string; organization: string },
  review: Review,
  siteUrl: string,
  heading = "🧭 Review",
): OutgoingMessage {
  const todos = review.todos
    .slice(0, 6)
    .map((t) => `• <b>${escapeHtml(t.text)}</b> — ${escapeHtml(truncate(t.detail, 160))}`);
  const next = review.nextDeadline;
  const nextLine = next
    ? `Next deadline: ${next.deadline !== null ? formatDate(next.deadline) : escapeHtml(next.text)}${next.verified ? "" : " ⚠️ unverified"}`
    : null;
  const c = review.costs;
  const waiver = c.waiver
    ? ` · waiver: ${escapeHtml(truncate(c.waiver, 120))} (${c.waiverApplies === "yes" ? "applies to you" : c.waiverApplies === "no" ? "doesn't apply" : "may apply"})`
    : "";
  const text = [
    `${heading}: <b>${escapeHtml(o.title)}</b>${o.organization ? ` — ${escapeHtml(o.organization)}` : ""}`,
    `Readiness: <b>${READINESS_LABELS[review.readiness]}</b> · <code>${review.chance}/100</code> today`,
    escapeHtml(review.summary),
    ...(todos.length ? ["", "<b>To get to ~80%:</b>", ...todos] : []),
    ...(review.todos.length > 6 ? [`…and ${review.todos.length - 6} more`] : []),
    "",
    ...(nextLine ? [nextLine] : []),
    `Costs: ${escapeHtml(c.summary || "not found")}${waiver}`,
  ].join("\n");
  return { text: text + actionLinks(siteUrl, o.id, ["open", "prepare", "review"]), buttons: [] };
}

export const HELP_TEXT = [
  "<b>Send me</b> a job post, a link, a forwarded message or a screenshot and I'll research it and score your chances.",
  "Screenshots go to the vision model as they are, so crop out your own passport, phone or address first.",
  "Anything else goes to the general chat, which knows your profile.",
  "",
  "/due — deadlines in the next 14 days",
  "/list — open opportunities",
  "/later — saved for later · /later &lt;id&gt; — save one for later",
  "/review — review a saved one now · /review &lt;id&gt;",
  "/find &lt;words&gt; — have I seen it? Applied, skipped, ineligible…",
  "/skip &lt;id&gt; · /applied &lt;id&gt;",
  "/providers — which models are cooling down",
  "/chat &lt;text&gt; — send to the chat even if it looks like a post",
  "/new — start a new chat thread · /compact — summarise this thread",
  "/memory — pending things I'd remember about you",
  "/retry — what failed and when I'll try again, with retry buttons",
  "/errors — the latest errors, for debugging",
].join("\n");

export type FailureRow = {
  _id: string;
  label: string;
  status: string;
  tries: number;
  nextRetryAt: number | null;
  error: string;
};

/** "in 25 min", "in 3 h", "now". */
export function untilLabel(at: number, now: number): string {
  const minutes = Math.round((at - now) / 60_000);
  if (minutes <= 0) return "now";
  if (minutes < 90) return `in ${minutes} min`;
  return `in ${Math.round(minutes / 60)} h`;
}

const MAX_RETRY_BUTTONS = 8;

export function formatFailures(rows: ReadonlyArray<FailureRow>, now: number): OutgoingMessage {
  if (rows.length === 0) return { text: "✅ Nothing failed. Nothing is waiting to be retried.", buttons: [] };
  const lines = rows.slice(0, 15).map((f, i) => {
    const when =
      f.status === "retrying"
        ? "retrying now"
        : f.status === "gaveUp"
          ? `gave up after ${f.tries} tries`
          : `try ${f.tries + 1} ${untilLabel(f.nextRetryAt ?? now, now)}`;
    return `${i + 1}. <b>${escapeHtml(truncate(f.label, 90))}</b>\n   ${when} — ${escapeHtml(truncate(f.error, 140))}`;
  });
  const more = rows.length > 15 ? `\n…and ${rows.length - 15} more on the Failures page.` : "";
  const buttons = rows
    .filter((f) => f.status !== "retrying")
    .slice(0, MAX_RETRY_BUTTONS)
    .map((f) => [{ text: `🔁 ${truncate(f.label, 40)}`, callback_data: `rt:${f._id}` }]);
  if (buttons.length > 1) buttons.push([{ text: "🔁 Retry all", callback_data: "rt:all" }]);
  return { text: `<b>Failed work</b> (${rows.length})\n${lines.join("\n")}${more}`, buttons };
}

export function formatErrorLog(
  rows: ReadonlyArray<{ _creationTime: number; scope: string; kind: string; status: number | null; message: string }>,
): OutgoingMessage {
  if (rows.length === 0) return { text: "No errors in the last 14 days.", buttons: [] };
  const lines = rows.map(
    (r) =>
      `<code>${new Date(r._creationTime).toISOString().slice(5, 16).replace("T", " ")}</code> <code>${escapeHtml(r.scope)}</code> ${escapeHtml(r.kind)}${r.status ? ` ${r.status}` : ""}\n   ${escapeHtml(truncate(r.message.replace(/\s+/g, " "), 160))}`,
  );
  return { text: `<b>Latest errors</b> (UTC)\n${lines.join("\n")}\n\nFull details: Settings → Failures.`, buttons: [] };
}
