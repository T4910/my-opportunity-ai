/**
 * Effect Schemas for everything a model returns.
 *
 * `forLlm` turns a schema into the Standard Schema + Standard JSON Schema
 * object that TanStack AI's `chat({ outputSchema })` accepts: it converts it to
 * JSON Schema for the provider and validates the reply with it.
 *
 * LLM-facing fields use `NullOr` rather than optional keys, because several
 * providers' strict JSON modes require every property to be present.
 */
import { Schema } from "effect";

export function forLlm<S extends Schema.Top & Schema.ConstraintDecoder<unknown>>(schema: S) {
  return Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema));
}

const s = (description: string) => Schema.String.annotate({ description });
const nullableString = (description: string) => Schema.NullOr(Schema.String).annotate({ description });

export const OpportunityKind = Schema.Literals([
  "job",
  "internship",
  "masters",
  "phd",
  "scholarship",
  "fellowship",
  "research",
  "grant",
  "conference",
  "other",
]);
export type OpportunityKind = typeof OpportunityKind.Type;

export const Candidate = Schema.Struct({
  title: s("Name of the role, programme or award, as written"),
  organization: s("Employer, university or funder. Empty string if not stated"),
  kind: OpportunityKind,
  urls: Schema.Array(Schema.String).annotate({ description: "Every URL that appears for this opportunity" }),
  applyEmail: nullableString("Email address applications should be sent to, if stated"),
  deadlineText: s("Deadline exactly as written, or empty string"),
  deadlineIso: nullableString("Deadline as YYYY-MM-DD if a full date can be read, else null"),
  notes: s("Anything else stated: eligibility, funding, location, required documents"),
});
export type Candidate = typeof Candidate.Type;

export const Extraction = Schema.Struct({
  isOpportunity: Schema.Boolean.annotate({
    description: "False when the input is not about any opportunity (e.g. small talk or a question)",
  }),
  candidates: Schema.Array(Candidate),
});
export type Extraction = typeof Extraction.Type;

export const ReportFact = Schema.Struct({
  label: s("Short label, e.g. 'Eligibility: nationality', 'Funding', 'Language test'"),
  value: s("What the page says, in one or two sentences"),
  sourceUrl: nullableString("URL of the fetched page this was read on. Null if it came only from the user's input"),
});

export const ResearchReport = Schema.Struct({
  title: s("Official name of the opportunity"),
  organization: s("Official organisation name"),
  kind: OpportunityKind,
  summary: s("Two or three plain sentences: what it is and who it is for"),
  location: s("City/country or 'Remote'; empty string if unknown"),
  officialUrl: nullableString("Official page URL among the fetched pages, else null"),
  deadlineIso: nullableString("Application deadline YYYY-MM-DD for the current or next cycle, else null"),
  deadlineText: s("Deadline as written on the source, or empty string"),
  deadlineSourceUrl: nullableString("Fetched page URL where the deadline was read, else null"),
  cycleYear: Schema.NullOr(Schema.Int).annotate({ description: "Intake/cycle year, e.g. 2027" }),
  funding: s("Funding/salary summary, or empty string"),
  facts: Schema.Array(ReportFact),
  requiredDocuments: Schema.Array(Schema.String),
  applyMethod: Schema.Literals(["email", "googleForm", "portal", "unknown"]),
  applyEmail: nullableString("Email to apply to, if the method is email"),
  applyUrl: nullableString("Application form or portal URL"),
  evidence: Schema.Array(
    Schema.Struct({
      field: Schema.Literals(["summary", "location", "funding", "requiredDocuments"]),
      sourceUrl: s("URL of the fetched page the quote is from"),
      quote: s("Exact words copied from that page that support the field"),
    }),
  ).annotate({ description: "Quotes from fetched pages backing summary, location, funding and required documents" }),
  isOpen: Schema.NullOr(Schema.Boolean).annotate({
    description: "Whether applications appear open now; null if unclear",
  }),
});
export type ResearchReport = typeof ResearchReport.Type;

export const AssessmentOutput = Schema.Struct({
  requirements: Schema.Array(
    Schema.Struct({
      text: s("The requirement, as stated by the opportunity"),
      kind: Schema.Literals(["hard", "soft"]),
      status: Schema.Literals(["met", "unmet", "unknown"]),
      note: s("Why, with reference to the profile"),
    }),
  ),
  score: Schema.Int.annotate({ description: "0-100: the applicant's realistic chance" }),
  reasons: Schema.Array(Schema.String).annotate({
    description: "Why the score is not 100, most important first. Concrete and actionable",
  }),
  referral: Schema.Literals(["required", "helpful", "no", "unknown"]),
  suggestedTrack: nullableString("Which CV track fits best (from the listed tracks), else null"),
});
export type AssessmentOutput = typeof AssessmentOutput.Type;

export const SearchQueries = Schema.Struct({
  queries: Schema.Array(Schema.String).annotate({ description: "Up to 3 web search queries, most useful first" }),
});

// ---- apply ----------------------------------------------------------------

export const EmailDraft = Schema.Struct({
  subject: Schema.String.annotate({ description: "Short, specific subject line" }),
  body: Schema.String.annotate({ description: "Plain-text email body with placeholders for sensitive values" }),
});

export const FormAnswers = Schema.Struct({
  answers: Schema.Array(
    Schema.Struct({
      entryId: Schema.String,
      value: Schema.String.annotate({
        description: "The answer. For choice questions, one of the options exactly. Empty if unknown.",
      }),
    }),
  ),
});

export const ApplySheetOutput = Schema.Struct({
  fields: Schema.Array(
    Schema.Struct({
      field: Schema.String.annotate({ description: "The form field or question as the portal is likely to ask it" }),
      answer: Schema.String,
    }),
  ),
});

export const SourceDigest = Schema.Struct({
  summary: Schema.String.annotate({ description: "What this page says about the applicant, under 120 words" }),
  styleTraits: Schema.Array(Schema.String).annotate({
    description: "For the applicant's own writing only: up to 6 short notes on their voice. Empty otherwise.",
  }),
});

// ---- chat -----------------------------------------------------------------

export const MemoryKind = Schema.Literals(["story", "skill", "test", "award", "experience", "note"]);

export const ChatReply = Schema.Struct({
  reply: Schema.String.annotate({ description: "Your reply to the user, plain text" }),
  isWriting: Schema.Boolean.annotate({
    description: "True when the reply is a piece of writing the user will send or submit (letter, essay, email)",
  }),
  memory: Schema.Array(
    Schema.Struct({
      kind: MemoryKind,
      summary: Schema.String.annotate({ description: "One line the user reads to confirm, e.g. 'Skill: Rust'" }),
      payload: Schema.String.annotate({ description: "JSON object with the fields for this kind" }),
    }),
  ).annotate({ description: "New facts about the user worth saving to their profile. Usually empty." }),
});

// ---- review ---------------------------------------------------------------

export const ReviewOutput = Schema.Struct({
  readiness: Schema.Literals(["ready", "close", "needsWork", "longShot"]).annotate({
    description:
      "ready: could reach an ~80% chance now; close: a few to-dos away; needsWork: months of work; longShot: unlikely even then",
  }),
  chance: Schema.Int.annotate({ description: "0-100: the realistic chance if they applied today" }),
  summary: s("One or two plain sentences: where the applicant stands and what reaching ~80% needs"),
  todos: Schema.Array(
    Schema.Struct({
      text: s("A short tag, under 6 words, e.g. 'IELTS 7.0+', 'Certified transcript', 'Lead a project'"),
      detail: s("What exactly to do, why it matters for this opportunity, and by when"),
      priority: Schema.Literals(["high", "medium", "low"]),
    }),
  ).annotate({ description: "What to do to get ready, most important first. At most 8. Empty if nothing is needed" }),
  nextDeadline: Schema.Struct({
    iso: nullableString("The next open application deadline YYYY-MM-DD read on a fetched page, else null"),
    text: s("That deadline as written, or an expected window like 'usually opens in October'; empty if unknown"),
    sourceUrl: nullableString("URL of the fetched page it was read on, else null"),
  }),
  costs: Schema.Struct({
    summary: s("One short line, e.g. '£80 application fee; waiver for Nigerian applicants'"),
    applicationFee: s("The application fee as stated, 'none', or empty if not found"),
    otherFees: s("Other costs to apply: tests, transcripts, courier, deposits, visa. Empty if none found"),
    waiver: s("Any fee waiver and who qualifies, or empty if none found"),
    waiverApplies: Schema.Literals(["yes", "no", "unknown"]).annotate({
      description: "Whether the waiver applies to this applicant, from their profile",
    }),
    sourceUrl: nullableString("URL of the fetched page the fees were read on, else null"),
  }),
});
export type ReviewOutput = typeof ReviewOutput.Type;

export const CHECKLIST_KINDS = [
  "exam",
  "certificate",
  "program",
  "experience",
  "leadership",
  "conference",
  "publication",
  "document",
  "other",
] as const;

export const ChecklistOutput = Schema.Struct({
  summary: s("One or two plain sentences: the few moves that would lift the most chances at once"),
  items: Schema.Array(
    Schema.Struct({
      task: s(
        "A short action, under 8 words, e.g. 'Take IELTS, aim 7.5', 'Get AWS Cloud Practitioner', 'Lead a student project'",
      ),
      detail: s("What exactly to do, how it helps each opportunity it lists, and the time or cost if known"),
      kind: Schema.Literals(CHECKLIST_KINDS),
      helps: Schema.Array(s("An opportunity ref from the list, e.g. 'o3'")).annotate({
        description: "Refs of the opportunities this raises the chances for. At least one",
      }),
      via: nullableString(
        "Ref of an opportunity on the list that is itself this step (e.g. attending a listed conference that helps a fellowship), else null",
      ),
      priority: Schema.Literals(["high", "medium", "low"]),
      doBy: nullableString(
        "YYYY-MM-DD to finish it by so results are ready before the earliest deadline it helps with, else null",
      ),
      doByText: s("A short timing note, e.g. 'results take 2 weeks; book by June'. Empty if none"),
    }),
  ).annotate({
    description:
      "Most valuable first: things that help several opportunities beat things that help one. At most 12. Empty if nothing is needed",
  }),
});
export type ChecklistOutput = typeof ChecklistOutput.Type;
