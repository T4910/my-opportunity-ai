/**
 * Preparing an application: an email draft in Gmail, a pre-filled Google Form
 * link, or a copy-ready answer sheet for a portal.
 *
 * Models only ever see placeholders for sensitive values (see
 * model/placeholders.ts). Code fills them in after the model is done, and the
 * filled text goes only to Gmail and the database, never back to a model or
 * to Telegram.
 */
import { Clock, Context, Effect, Layer } from "effect";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { toBase64 } from "../lib/crypto";
import { chooseAttachments, chooseCv, type DocRef } from "../model/apply";
import { buildPrefillUrl, isGoogleFormUrl, parseGoogleForm, type FormQuestion } from "../model/googleForms";
import type { MimeAttachment } from "../model/mime";
import { PLACEHOLDER_HELP, fillPlaceholders, redactSensitive } from "../model/placeholders";
import { COVER_LETTER_GUIDE, DRAFT_EMAIL_SYSTEM, FORM_SYSTEM, REWRITE_SYSTEM, SHEET_SYSTEM } from "../model/prompts";
import { ApplySheetOutput, EmailDraft, FormAnswers } from "../model/schemas";
import { truncate } from "../model/text";
import { DEFAULT_WORD_LIMIT, WRITING_RULES, autoFix, checkSlop } from "../model/unslop";
import { OpportunityNotFound, StoreError } from "../services/errors";
import { Gmail } from "../services/Gmail";
import { Llm } from "../services/Llm";
import { Web } from "../services/Web";

export const MAX_REWRITE_ROUNDS = 2;
const PARAGRAPH_WORD_LIMIT = 150;
const SAMPLE_CHARS = 1_500;

export type ApplyOpportunity = Pick<
  Doc<"opportunities">,
  | "_id"
  | "title"
  | "organization"
  | "kind"
  | "status"
  | "summary"
  | "location"
  | "officialUrl"
  | "deadlineText"
  | "funding"
  | "facts"
  | "requiredDocuments"
  | "applyMethod"
  | "assessment"
  | "unverifiedFields"
>;

export type ApplyContext = {
  opportunity: ApplyOpportunity;
  /** Compiled profile without sensitive fields. */
  profile: string;
  styleTraits: ReadonlyArray<string>;
  samples: ReadonlyArray<string>;
  /** The owner's cover letter for this kind of opportunity, read from their upload (model/apply.ts chooseCoverLetter). */
  coverLetter: { title: string; text: string } | null;
  documents: ReadonlyArray<DocRef>;
  /** Sensitive values by placeholder name. Never put these in a prompt. */
  placeholders: Record<string, string>;
};

export type ApplyField = { field: string; answer: string; googleEntryId: string | null };

export type PreparedApplication = {
  draft: {
    to: string;
    subject: string;
    body: string;
    attachmentIds: Array<Id<"documents">>;
    flags: Array<string>;
    createdAt: number;
  } | null;
  gmailDraftId: string | null;
  prefilledFormUrl: string | null;
  applySheet: Array<ApplyField>;
  /** Everything the user should check before sending or submitting. */
  flags: Array<string>;
};

export class ApplyRepo extends Context.Service<
  ApplyRepo,
  {
    context(id: Id<"opportunities">): Effect.Effect<ApplyContext | null, StoreError>;
    attachment(id: Id<"documents">): Effect.Effect<MimeAttachment, StoreError>;
    save(id: Id<"opportunities">, prepared: PreparedApplication): Effect.Effect<void, StoreError>;
  }
>()("opportunitist/pipeline/ApplyRepo") {
  static fromActionCtx(ctx: Pick<ActionCtx, "runQuery" | "runMutation" | "storage">): Layer.Layer<ApplyRepo> {
    const call = <A>(label: string, f: () => Promise<A>): Effect.Effect<A, StoreError> =>
      Effect.tryPromise({ try: f, catch: (cause) => new StoreError({ message: `${label} failed`, cause }) });
    return Layer.succeed(
      ApplyRepo,
      ApplyRepo.of({
        context: (id) =>
          call<ApplyContext | null>("applyContext", () => ctx.runQuery(internal.applications.context, { id })),
        attachment: (id) =>
          call<MimeAttachment>("attachment", async () => {
            const doc = await ctx.runQuery(internal.applications.documentFile, { id });
            if (!doc) throw new Error("Document not found");
            const blob = await ctx.storage.get(doc.storageId);
            if (!blob) throw new Error(`File missing for ${doc.fileName}`);
            return {
              fileName: doc.fileName,
              mimeType: doc.mimeType,
              base64: toBase64(new Uint8Array(await blob.arrayBuffer())),
            };
          }),
        save: (id, prepared) =>
          call<null>("saveApplication", () => ctx.runMutation(internal.applications.save, { id, ...prepared })),
      }),
    );
  }
}

// ---- prompt building -------------------------------------------------------

function opportunityBlock(o: ApplyOpportunity): string {
  const facts = o.facts.map((f) => `- ${f.label}: ${f.value}${f.verified ? "" : " (unverified)"}`).join("\n");
  const mark = (field: NonNullable<ApplyOpportunity["unverifiedFields"]>[number]) =>
    o.unverifiedFields?.includes(field) ? " (unverified; do not rely on it)" : "";
  return [
    "<opportunity>",
    `Title: ${o.title}`,
    `Organisation: ${o.organization}`,
    `Kind: ${o.kind}`,
    o.location && `Location: ${o.location}${mark("location")}`,
    o.deadlineText && `Deadline: ${o.deadlineText}`,
    o.funding && `Funding: ${o.funding}${mark("funding")}`,
    `Summary: ${o.summary}${mark("summary")}`,
    o.requiredDocuments.length
      ? `Required documents: ${o.requiredDocuments.join("; ")}${mark("requiredDocuments")}`
      : null,
    facts && `Facts:\n${facts}`,
    o.assessment?.reasons.length ? `Known gaps:\n${o.assessment.reasons.map((r) => `- ${r}`).join("\n")}` : null,
    "</opportunity>",
  ]
    .filter(Boolean)
    .join("\n");
}

const COVER_LETTER_CHARS = 6_000;

function applicantBlocks(c: ApplyContext): string {
  // Samples come from the vault and might quote contact details; redact them.
  const samples = c.samples
    .slice(0, 3)
    .map(
      (s, i) => `<sample index="${i + 1}">\n${redactSensitive(truncate(s, SAMPLE_CHARS), c.placeholders)}\n</sample>`,
    )
    .join("\n");
  return [
    `<profile>\n${redactSensitive(c.profile, c.placeholders)}\n</profile>`,
    c.styleTraits.length ? `<voice>\n${c.styleTraits.map((t) => `- ${t}`).join("\n")}\n</voice>` : null,
    samples ? `<writing_samples>\n${samples}\n</writing_samples>` : null,
    c.coverLetter
      ? `${COVER_LETTER_GUIDE}\n<base_cover_letter title="${c.coverLetter.title.replace(/"/g, "'")}">\n${redactSensitive(truncate(c.coverLetter.text, COVER_LETTER_CHARS), c.placeholders)}\n</base_cover_letter>`
      : null,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const system = (base: string) => [base, WRITING_RULES, PLACEHOLDER_HELP].join("\n\n");

// ---- writing loop -----------------------------------------------------------

/**
 * Fix punctuation in code, then ask the model to rewrite what the slop check
 * still flags, at most `MAX_REWRITE_ROUNDS` times. Remaining findings become
 * flags shown next to the draft.
 */
export const polish = Effect.fn("polish")(function* (text: string, wordLimit?: number) {
  const llm = yield* Llm;
  let current = autoFix(text);
  for (let round = 0; round < MAX_REWRITE_ROUNDS; round++) {
    const findings = checkSlop(current, { wordLimit });
    if (findings.length === 0) break;
    const problems = findings.map((f) => `- ${f.rule}: "${f.excerpt}". ${f.advice}`).join("\n");
    const rewritten = yield* llm
      .text("draft", {
        system: system(REWRITE_SYSTEM),
        messages: [{ role: "user", content: `<problems>\n${problems}\n</problems>\n\n<text>\n${current}\n</text>` }],
      })
      .pipe(Effect.option);
    if (rewritten._tag === "None") break;
    current = autoFix(rewritten.value.trim());
  }
  return { text: current, flags: checkSlop(current, { wordLimit }).map((f) => `${f.rule}: ${f.excerpt}`) };
});

const fill = (text: string, c: ApplyContext, flags: Set<string>) => {
  const result = fillPlaceholders(text, c.placeholders);
  for (const name of result.missing) flags.add(`missing: {{${name}}}; add it to your profile`);
  return result.text;
};

// ---- the three routes -----------------------------------------------------

const prepareEmail = Effect.fn("prepareEmail")(function* (c: ApplyContext, attachments: ReadonlyArray<DocRef>) {
  const llm = yield* Llm;
  const gmail = yield* Gmail;
  const repo = yield* ApplyRepo;
  const o = c.opportunity;
  const flags = new Set<string>();
  const attachmentList = attachments.length
    ? attachments.map((a) => `- ${a.title} (${a.kind})`).join("\n")
    : "None. Do not mention attachments.";

  const written = yield* llm.structured("draft", EmailDraft, {
    system: system(DRAFT_EMAIL_SYSTEM),
    messages: [
      {
        role: "user",
        content: [opportunityBlock(o), applicantBlocks(c), `<attachments>\n${attachmentList}\n</attachments>`].join(
          "\n\n",
        ),
      },
    ],
  });
  const polished = yield* polish(written.body, DEFAULT_WORD_LIMIT);
  for (const f of polished.flags) flags.add(f);

  const to = o.applyMethod.email ?? "";
  if (!to) flags.add("no recipient address found; add one in Gmail");
  const subject = fill(autoFix(written.subject), c, flags);
  const body = fill(polished.text, c, flags);
  if (!attachments.some((a) => a.kind === "cv")) flags.add("no CV in your vault; attach one in Gmail");

  const files = yield* Effect.forEach(attachments, (a) => repo.attachment(a.id).pipe(Effect.option), {
    concurrency: 2,
  });
  const loaded = files.flatMap((f) => (f._tag === "Some" ? [f.value] : []));
  if (loaded.length < attachments.length) flags.add("some attachments could not be read; attach them in Gmail");

  const created = yield* gmail.createDraft({ to, subject, body, attachments: loaded }).pipe(Effect.result);
  if (created._tag === "Failure") flags.add(`Gmail draft not created: ${created.failure.message}`);

  return {
    draft: {
      to,
      subject,
      body,
      attachmentIds: attachments.map((a) => a.id),
      flags: [...flags],
      createdAt: yield* Clock.currentTimeMillis,
    },
    gmailDraftId: created._tag === "Success" ? created.success.id : null,
    prefilledFormUrl: null,
    applySheet: [],
    flags: [...flags],
  } satisfies PreparedApplication;
});

const answerKind = (q: FormQuestion) =>
  q.type === "paragraph" ? `paragraph` : q.options.length ? `${q.type}; options: ${q.options.join(" | ")}` : q.type;

const prepareForm = Effect.fn("prepareForm")(function* (c: ApplyContext, formUrl: string) {
  const llm = yield* Llm;
  const web = yield* Web;
  const page = yield* web.fetchHtml(formUrl).pipe(Effect.option);
  const form = page._tag === "Some" ? parseGoogleForm(page.value.html) : null;
  if (!form || form.questions.length === 0) return null;

  const questions = form.questions
    .map(
      (q) =>
        `- entryId ${q.entryId} [${answerKind(q)}${q.required ? ", required" : ""}]: ${q.title}${q.description ? ` (${q.description})` : ""}`,
    )
    .join("\n");
  const reply = yield* llm.structured("draft", FormAnswers, {
    system: system(FORM_SYSTEM),
    messages: [
      {
        role: "user",
        content: [
          opportunityBlock(c.opportunity),
          applicantBlocks(c),
          `<form title="${form.title}">\n${questions}\n</form>`,
        ].join("\n\n"),
      },
    ],
  });

  const flags = new Set<string>();
  const byId = new Map(reply.answers.map((a) => [a.entryId, a.value.trim()]));
  const sheet: Array<ApplyField> = [];
  const prefill: Array<{ entryId: string; value: string }> = [];
  for (const q of form.questions) {
    let answer = byId.get(q.entryId) ?? "";
    if (q.type === "paragraph" && answer) {
      const polished = yield* polish(answer, PARAGRAPH_WORD_LIMIT);
      answer = polished.text;
      for (const f of polished.flags) flags.add(`${q.title}: ${f}`);
    }
    answer = fill(answer, c, flags);
    // Flags never quote the answer: it may hold a filled-in sensitive value.
    const invalidChoice = q.options.length > 0 && answer !== "" && !q.options.includes(answer);
    if (invalidChoice) flags.add(`${q.title}: the suggested answer isn't one of the options; pick one on the form`);
    if (q.required && !answer) flags.add(`${q.title}: required, no answer`);
    // Invalid choices stay on the sheet as a suggestion but are not pre-filled.
    sheet.push({ field: q.title, answer, googleEntryId: q.entryId });
    // Dates and times need Google's split format, so they stay on the sheet too.
    if (answer && !invalidChoice && q.type !== "date" && q.type !== "time")
      prefill.push({ entryId: q.entryId, value: answer });
  }

  const formPageUrl = page._tag === "Some" ? page.value.url : formUrl;
  return {
    url: buildPrefillUrl(formPageUrl, prefill),
    sheet,
    flags: [...flags],
  };
});

const prepareSheet = Effect.fn("prepareSheet")(function* (c: ApplyContext) {
  const llm = yield* Llm;
  const reply = yield* llm.structured("draft", ApplySheetOutput, {
    system: system(SHEET_SYSTEM),
    messages: [{ role: "user", content: [opportunityBlock(c.opportunity), applicantBlocks(c)].join("\n\n") }],
  });
  const flags = new Set<string>();
  const sheet: Array<ApplyField> = [];
  for (const f of reply.fields) {
    let answer = f.answer.trim();
    if (answer.split(/\s+/).length > 40) {
      const polished = yield* polish(answer, PARAGRAPH_WORD_LIMIT);
      answer = polished.text;
      for (const flag of polished.flags) flags.add(`${f.field}: ${flag}`);
    }
    sheet.push({ field: f.field, answer: fill(answer, c, flags), googleEntryId: null });
  }
  return { sheet, flags: [...flags] };
});

export type PrepareSummary = {
  title: string;
  route: "email" | "form" | "sheet";
  gmailDraftId: string | null;
  flags: Array<string>;
};

/** Prepares and saves an application. Fails with OpportunityNotFound if the id is stale. */
export const prepareApplication = Effect.fn("prepareApplication")(function* (id: Id<"opportunities">) {
  const repo = yield* ApplyRepo;
  const c = yield* repo.context(id);
  if (!c) return yield* new OpportunityNotFound({ id });
  const o = c.opportunity;
  const cv = chooseCv(c.documents, o.assessment?.suggestedTrack ?? null);
  const { chosen: attachments, missing, unmatched } = chooseAttachments(c.documents, o.requiredDocuments, cv);

  const formUrl = [o.applyMethod.url, o.officialUrl].find((u): u is string => !!u && isGoogleFormUrl(u)) ?? null;
  const useEmail = o.applyMethod.type === "email" || (o.applyMethod.type === "unknown" && !!o.applyMethod.email);

  let prepared: PreparedApplication;
  let route: PrepareSummary["route"];
  if (useEmail) {
    prepared = yield* prepareEmail(c, attachments);
    route = "email";
  } else {
    const form = formUrl ? yield* prepareForm(c, formUrl) : null;
    if (form) {
      prepared = {
        draft: null,
        gmailDraftId: null,
        prefilledFormUrl: form.url,
        applySheet: form.sheet,
        flags: form.flags,
      };
      route = "form";
    } else {
      const sheet = yield* prepareSheet(c);
      const note = formUrl ? ["Couldn't read the Google Form; answers are on the sheet instead"] : [];
      prepared = {
        draft: null,
        gmailDraftId: null,
        prefilledFormUrl: null,
        applySheet: sheet.sheet,
        flags: [...note, ...sheet.flags],
      };
      route = "sheet";
    }
  }
  // Every route needs the documents, so missing ones are flagged for all of them.
  // The email route already says when there is no CV to attach.
  const missingFlags = missing
    .filter((m) => !(route === "email" && m === "CV"))
    .map((m) => `${m} is required but isn't in your vault; upload it on /profile`)
    .concat(unmatched.map((r) => `check by hand: "${truncate(r, 80)}" is required and isn't something I can attach`));
  prepared = { ...prepared, flags: [...prepared.flags, ...missingFlags] };
  if (prepared.draft) prepared = { ...prepared, draft: { ...prepared.draft, flags: prepared.flags } };
  yield* repo.save(id, prepared);
  return { title: o.title, route, gmailDraftId: prepared.gmailDraftId, flags: prepared.flags } satisfies PrepareSummary;
});
