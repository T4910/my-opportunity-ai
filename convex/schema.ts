import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const opportunityKind = v.union(
  v.literal("job"),
  v.literal("internship"),
  v.literal("masters"),
  v.literal("phd"),
  v.literal("scholarship"),
  v.literal("fellowship"),
  v.literal("research"),
  v.literal("grant"),
  v.literal("conference"),
  v.literal("other"),
);

export const opportunityStatus = v.union(
  v.literal("captured"),
  v.literal("researched"),
  v.literal("assessed"),
  v.literal("preparing"),
  v.literal("applied"),
  v.literal("interviewing"),
  v.literal("outcome"),
  v.literal("skipped"),
  /** Saved for later: the owner means to apply in a later cycle (often next year). */
  v.literal("later"),
);

export const outcome = v.union(v.literal("accepted"), v.literal("rejected"), v.literal("expired"));

export const fact = v.object({
  label: v.string(),
  value: v.string(),
  sourceUrl: v.union(v.string(), v.null()),
  verified: v.boolean(),
});

export const requirement = v.object({
  text: v.string(),
  kind: v.union(v.literal("hard"), v.literal("soft")),
  status: v.union(v.literal("met"), v.literal("unmet"), v.literal("unknown")),
  note: v.string(),
});

export const assessment = v.object({
  score: v.number(),
  verdict: v.union(v.literal("strong"), v.literal("possible"), v.literal("unlikely"), v.literal("ineligible")),
  reasons: v.array(v.string()),
  requirements: v.array(requirement),
  referral: v.union(v.literal("required"), v.literal("helpful"), v.literal("no"), v.literal("unknown")),
  suggestedTrack: v.union(v.string(), v.null()),
  assessedAt: v.number(),
});

export const applyMethod = v.object({
  type: v.union(v.literal("email"), v.literal("googleForm"), v.literal("portal"), v.literal("unknown")),
  email: v.union(v.string(), v.null()),
  url: v.union(v.string(), v.null()),
});

export const reportField = v.union(
  v.literal("summary"),
  v.literal("location"),
  v.literal("funding"),
  v.literal("requiredDocuments"),
  v.literal("applyMethod"),
);

export const applyField = v.object({
  field: v.string(),
  answer: v.string(),
  googleEntryId: v.union(v.string(), v.null()),
});

export const readiness = v.union(v.literal("ready"), v.literal("close"), v.literal("needsWork"), v.literal("longShot"));

/** What the reviewer found (pipeline/review.ts). Only the reviewer writes it; the owner's edits live in `tracker`. */
export const review = v.object({
  readiness,
  /** The realistic chance today, 0-100. */
  chance: v.number(),
  summary: v.string(),
  todos: v.array(
    v.object({
      text: v.string(),
      detail: v.string(),
      priority: v.union(v.literal("high"), v.literal("medium"), v.literal("low")),
    }),
  ),
  /** The next cycle's deadline, when the current one has passed or is unknown. */
  nextDeadline: v.union(
    v.object({
      deadline: v.union(v.number(), v.null()),
      text: v.string(),
      sourceUrl: v.union(v.string(), v.null()),
      verified: v.boolean(),
    }),
    v.null(),
  ),
  costs: v.object({
    summary: v.string(),
    applicationFee: v.string(),
    otherFees: v.string(),
    waiver: v.string(),
    waiverApplies: v.union(v.literal("yes"), v.literal("no"), v.literal("unknown")),
    sourceUrl: v.union(v.string(), v.null()),
    verified: v.boolean(),
  }),
  sources: v.array(v.string()),
  reviewedAt: v.number(),
});

/**
 * The owner's edits in the tracker table, kept apart from what the models
 * wrote so a re-review or re-research never overwrites them (model/review.ts
 * merges the two). Texts are matched case- and space-insensitively.
 */
export const tracker = v.object({
  requirementsAdded: v.array(v.object({ text: v.string(), note: v.string() })),
  requirementsRemoved: v.array(v.string()),
  /** Requirements the owner says they meet, whatever the assessment said. */
  requirementsMet: v.array(v.string()),
  todosAdded: v.array(v.object({ text: v.string(), detail: v.string() })),
  /** Reviewer to-dos the owner removed (done or not relevant); the reviewer is told not to suggest them again. */
  todosRemoved: v.array(v.string()),
  /** The owner's own cost note; shown instead of the reviewer's summary while set. */
  costNote: v.union(v.string(), v.null()),
});

/** What a checklist task is, for its tag. */
export const checklistKind = v.union(
  v.literal("exam"),
  v.literal("certificate"),
  v.literal("program"),
  v.literal("experience"),
  v.literal("leadership"),
  v.literal("conference"),
  v.literal("publication"),
  v.literal("document"),
  v.literal("other"),
);

export const priority = v.union(v.literal("high"), v.literal("medium"), v.literal("low"));

export const intakeSource = v.union(v.literal("telegram"), v.literal("web"), v.literal("discovery"), v.literal("chat"));

/** The message (text and/or screenshot) that started research on an opportunity. */
export const intake = v.object({
  source: intakeSource,
  text: v.string(),
  imageStorageId: v.union(v.id("_storage"), v.null()),
  /** When it arrived; missing on opportunities saved before this was recorded. */
  receivedAt: v.optional(v.number()),
});

/** One opportunity read from a message (model/schemas.ts `Candidate`). */
export const chatAttachment = v.object({
  storageId: v.id("_storage"),
  name: v.string(),
  mimeType: v.string(),
  size: v.number(),
  /** Null until read; then the file's text (or a description of an image). */
  text: v.union(v.string(), v.null()),
  /** Why it couldn't be read, when it couldn't. */
  error: v.union(v.string(), v.null()),
});

export const candidate = v.object({
  title: v.string(),
  organization: v.string(),
  kind: opportunityKind,
  urls: v.array(v.string()),
  applyEmail: v.union(v.string(), v.null()),
  deadlineText: v.string(),
  deadlineIso: v.union(v.string(), v.null()),
  notes: v.string(),
});

export const failureTask = v.union(
  v.literal("research"),
  v.literal("intake"),
  v.literal("prepare"),
  v.literal("readSource"),
  v.literal("review"),
);
export const failureStatus = v.union(
  v.literal("waiting"),
  v.literal("retrying"),
  v.literal("resolved"),
  v.literal("gaveUp"),
  v.literal("dismissed"),
);

export const documentKind = v.union(
  v.literal("cv"),
  v.literal("transcript"),
  v.literal("degree"),
  v.literal("certificate"),
  v.literal("referenceLetter"),
  /** A cover letter of the owner's; `track` holds the opportunity kind it's for (null: any). */
  v.literal("coverLetter"),
  v.literal("project"),
  v.literal("paper"),
  v.literal("nysc"),
  v.literal("generated"),
  v.literal("other"),
);

export const llmTask = v.union(
  v.literal("vision"),
  v.literal("draft"),
  v.literal("extract"),
  v.literal("research"),
  v.literal("chat"),
);

export const providerName = v.union(
  v.literal("gemini"),
  v.literal("groq"),
  v.literal("openrouter"),
  v.literal("openai"),
  v.literal("anthropic"),
);

const education = v.object({
  institution: v.string(),
  degree: v.string(),
  field: v.string(),
  classOfDegree: v.string(),
  cgpa: v.union(v.number(), v.null()),
  cgpaScale: v.union(v.number(), v.null()),
  startYear: v.union(v.number(), v.null()),
  endYear: v.union(v.number(), v.null()),
});

const testScore = v.object({
  name: v.string(),
  status: v.union(v.literal("taken"), v.literal("planned"), v.literal("none")),
  score: v.string(),
  date: v.string(),
  expiry: v.string(),
});

const experience = v.object({
  organization: v.string(),
  role: v.string(),
  start: v.string(),
  end: v.string(),
  summary: v.string(),
});

const publication = v.object({
  title: v.string(),
  venue: v.string(),
  year: v.union(v.number(), v.null()),
  url: v.string(),
});

const award = v.object({
  title: v.string(),
  year: v.union(v.number(), v.null()),
  detail: v.string(),
});

export const profileFields = {
  fullName: v.string(),
  headline: v.string(),
  summary: v.string(),
  email: v.string(),
  nationality: v.string(),
  currentCountry: v.string(),
  passportExpiry: v.string(),
  // Sensitive: never sent to a model. See convex/model/placeholders.ts.
  phone: v.string(),
  dateOfBirth: v.string(),
  passportNumber: v.string(),
  address: v.string(),
  education: v.array(education),
  tests: v.array(testScore),
  experience: v.array(experience),
  skills: v.array(v.string()),
  publications: v.array(publication),
  awards: v.array(award),
  nyscStatus: v.string(),
  preferences: v.object({
    countries: v.array(v.string()),
    fields: v.array(v.string()),
    kinds: v.array(opportunityKind),
    fundedOnly: v.boolean(),
    earliestStart: v.string(),
    willingToRelocate: v.boolean(),
  }),
  links: v.object({
    portfolio: v.string(),
    blog: v.string(),
    github: v.string(),
    linkedin: v.string(),
    scholar: v.string(),
  }),
  styleTraits: v.array(v.string()),
};

export default defineSchema({
  // ---- auth -------------------------------------------------------------
  sessions: defineTable({
    tokenHash: v.string(),
    expiresAt: v.number(),
  }).index("by_tokenHash", ["tokenHash"]),

  oauthStates: defineTable({
    state: v.string(),
    returnTo: v.string(),
    expiresAt: v.number(),
  }).index("by_state", ["state"]),

  googleAccount: defineTable({
    email: v.string(),
    refreshTokenEnc: v.string(),
    scope: v.string(),
    updatedAt: v.number(),
  }),

  // ---- vault ------------------------------------------------------------
  profile: defineTable(profileFields),

  referees: defineTable({
    name: v.string(),
    title: v.string(),
    organization: v.string(),
    relationship: v.string(),
    email: v.string(), // sensitive
    phone: v.string(), // sensitive
    notes: v.string(),
  }),

  documents: defineTable({
    storageId: v.id("_storage"),
    kind: documentKind,
    title: v.string(),
    track: v.union(v.string(), v.null()),
    fileName: v.string(),
    mimeType: v.string(),
    size: v.number(),
    text: v.union(v.string(), v.null()),
    summary: v.union(v.string(), v.null()),
  }).index("by_kind", ["kind"]),

  stories: defineTable({
    title: v.string(),
    prompt: v.string(),
    situation: v.string(),
    task: v.string(),
    action: v.string(),
    result: v.string(),
    tags: v.array(v.string()),
  }),

  linkedSources: defineTable({
    url: v.string(),
    kind: v.union(
      v.literal("portfolio"),
      v.literal("blog"),
      v.literal("github"),
      v.literal("linkedin"),
      v.literal("scholar"),
      v.literal("other"),
    ),
    status: v.union(v.literal("pending"), v.literal("ok"), v.literal("failed")),
    summary: v.union(v.string(), v.null()),
    error: v.union(v.string(), v.null()),
    lastFetchedAt: v.union(v.number(), v.null()),
  }).index("by_url", ["url"]),

  writingSamples: defineTable({
    sourceId: v.union(v.id("linkedSources"), v.null()),
    title: v.string(),
    url: v.union(v.string(), v.null()),
    text: v.string(),
  }).index("by_source", ["sourceId"]),

  // ---- opportunities ------------------------------------------------------
  opportunities: defineTable({
    title: v.string(),
    organization: v.string(),
    kind: opportunityKind,
    status: opportunityStatus,
    outcome: v.union(outcome, v.null()),
    summary: v.string(),
    location: v.string(),
    officialUrl: v.union(v.string(), v.null()),
    deadline: v.union(v.number(), v.null()),
    deadlineText: v.string(),
    deadlineVerified: v.boolean(),
    cycleYear: v.union(v.number(), v.null()),
    funding: v.string(),
    facts: v.array(fact),
    requiredDocuments: v.array(v.string()),
    applyMethod: applyMethod,
    assessment: v.union(assessment, v.null()),
    sources: v.array(v.string()),
    unverifiedFields: v.optional(v.array(reportField)),
    dedupeKey: v.string(),
    intake,
    /** Messages that started earlier research on the same opportunity, oldest first. */
    earlierIntakes: v.optional(v.array(intake)),
    applySheet: v.array(applyField),
    prefilledFormUrl: v.union(v.string(), v.null()),
    gmailDraftId: v.union(v.string(), v.null()),
    /** Things to check before sending or submitting; set when an application is prepared. */
    applyFlags: v.optional(v.array(v.string())),
    preparedAt: v.optional(v.number()),
    draft: v.union(
      v.object({
        to: v.string(),
        subject: v.string(),
        body: v.string(),
        attachmentIds: v.array(v.id("documents")),
        flags: v.array(v.string()),
        createdAt: v.number(),
      }),
      v.null(),
    ),
    appliedAt: v.union(v.number(), v.null()),
    statusChangedAt: v.number(),
    followUpSentAt: v.union(v.number(), v.null()),
    review: v.optional(review),
    tracker: v.optional(tracker),
    /** When a review was last started; a review is running while this is newer than `review.reviewedAt`. */
    reviewStartedAt: v.optional(v.number()),
  })
    .index("by_dedupeKey", ["dedupeKey"])
    .index("by_officialUrl", ["officialUrl"])
    .index("by_status", ["status"])
    .index("by_deadline", ["deadline"]),

  runs: defineTable({
    kind: v.union(
      v.literal("intake"),
      v.literal("reminders"),
      v.literal("discovery"),
      v.literal("draft"),
      v.literal("ingestSource"),
      v.literal("chat"),
    ),
    status: v.union(v.literal("queued"), v.literal("running"), v.literal("done"), v.literal("failed")),
    source: intakeSource,
    input: v.object({
      text: v.string(),
      imageStorageId: v.union(v.id("_storage"), v.null()),
      telegramFileId: v.union(v.string(), v.null()),
      /** Research even candidates already saved ("Research again"); otherwise the bot says it has seen them. */
      forceResearch: v.optional(v.boolean()),
      /**
       * The rest of a post that listed more than MAX_CANDIDATES: researched
       * as they are, without reading the post again.
       */
      candidates: v.optional(v.array(candidate)),
      /** With forceResearch: the opportunity being researched again, which the result updates. */
      targetId: v.optional(v.id("opportunities")),
    }),
    telegramChatId: v.union(v.number(), v.null()),
    opportunityIds: v.array(v.id("opportunities")),
    error: v.union(v.string(), v.null()),
    startedAt: v.union(v.number(), v.null()),
    finishedAt: v.union(v.number(), v.null()),
  })
    .index("by_status", ["status"])
    .index("by_kind_status", ["kind", "status"]),

  // ---- failures ---------------------------------------------------------
  /** Failed work that is retried on a schedule (model/failures.ts) or by hand. */
  failures: defineTable({
    task: failureTask,
    label: v.string(),
    opportunityId: v.union(v.id("opportunities"), v.null()),
    runId: v.union(v.id("runs"), v.null()),
    sourceId: v.union(v.id("linkedSources"), v.null()),
    /** What research needs to run again for a candidate saved unscored. */
    research: v.union(v.object({ candidate, intake }), v.null()),
    /** Where to say how a retry went; null for work started from the web. */
    telegramChatId: v.union(v.number(), v.null()),
    status: failureStatus,
    error: v.string(),
    attempts: v.array(v.object({ key: v.string(), outcome: v.string() })),
    tries: v.number(),
    nextRetryAt: v.union(v.number(), v.null()),
    lastTriedAt: v.number(),
    resolvedAt: v.union(v.number(), v.null()),
  })
    .index("by_status_next", ["status", "nextRetryAt"])
    .index("by_opportunity", ["opportunityId"])
    .index("by_run", ["runId"])
    .index("by_source", ["sourceId"]),

  /** Every failed provider call and failed task, kept 14 days for debugging. */
  errorLog: defineTable({
    /** "llm:gemini:gemini-3.5-flash", "search:tavily", "task:research"… */
    scope: v.string(),
    /** What was being done, e.g. "research model" or the failure's label. */
    label: v.string(),
    /** rateLimit, dailyQuota, tooLarge…, "rejected", or a failure status for tasks. */
    kind: v.string(),
    status: v.union(v.number(), v.null()),
    message: v.string(),
  }),

  telegramUpdates: defineTable({
    updateId: v.number(),
  }).index("by_updateId", ["updateId"]),

  // ---- providers --------------------------------------------------------
  providerChains: defineTable({
    task: llmTask,
    entries: v.array(v.object({ provider: providerName, model: v.string() })),
  }).index("by_task", ["task"]),

  cooldowns: defineTable({
    key: v.string(), // e.g. "llm:gemini:gemini-2.5-flash", "search:tavily"
    until: v.number(),
    reason: v.string(),
  }).index("by_key", ["key"]),

  usage: defineTable({
    key: v.string(),
    month: v.string(), // YYYY-MM
    calls: v.number(),
    failures: v.number(),
    lastError: v.union(v.string(), v.null()),
    lastUsedAt: v.number(),
  }).index("by_key_month", ["key", "month"]),

  pageCache: defineTable({
    url: v.string(),
    text: v.string(),
    title: v.string(),
    via: v.string(),
    fetchedAt: v.number(),
  }).index("by_url", ["url"]),

  // ---- reminders --------------------------------------------------------
  settings: defineTable({
    reminderOffsets: v.array(v.number()),
    reminderHourUtc: v.number(),
    digestWeekday: v.number(), // 0 = Sunday
    followUpDays: v.number(),
    /** Lagos day ("YYYY-MM-DD") the daily reminder job last ran, so it runs once a day. */
    lastDailyRunDay: v.optional(v.string()),
  }),

  reminderLog: defineTable({
    opportunityId: v.id("opportunities"),
    offset: v.number(),
    deadline: v.number(),
    sentAt: v.number(),
  }).index("by_opportunity_offset", ["opportunityId", "offset"]),

  // ---- chat -------------------------------------------------------------
  chatThreads: defineTable({
    title: v.string(),
    channel: v.union(v.literal("web"), v.literal("telegram")),
    summary: v.union(v.string(), v.null()),
    summarizedThrough: v.union(v.number(), v.null()),
    updatedAt: v.number(),
    /** Model usage for this thread: replies, rewrites and compaction. */
    usage: v.optional(
      v.object({
        calls: v.number(),
        promptTokens: v.number(),
        completionTokens: v.number(),
        /** USD the providers reported; calls that report none add nothing. */
        cost: v.number(),
        /** Calls whose provider reported no cost. */
        unpricedCalls: v.number(),
      }),
    ),
  }).index("by_channel_updatedAt", ["channel", "updatedAt"]),

  chatMessages: defineTable({
    threadId: v.id("chatThreads"),
    role: v.union(v.literal("user"), v.literal("assistant")),
    content: v.string(),
    pending: v.boolean(),
    error: v.union(v.string(), v.null()),
    /** Writing-check findings left after rewriting (see model/unslop.ts). */
    flags: v.optional(v.array(v.string())),
    /** Files sent with a user message. `text` is what was read from it (once), for the model. */
    attachments: v.optional(v.array(chatAttachment)),
  })
    .index("by_thread", ["threadId"])
    .index("by_pending", ["pending"]),

  memorySuggestions: defineTable({
    threadId: v.union(v.id("chatThreads"), v.null()),
    kind: v.union(
      v.literal("story"),
      v.literal("skill"),
      v.literal("test"),
      v.literal("award"),
      v.literal("experience"),
      v.literal("note"),
    ),
    summary: v.string(),
    payload: v.string(), // JSON, validated on accept
    status: v.union(v.literal("pending"), v.literal("accepted"), v.literal("rejected")),
  }).index("by_status", ["status"]),

  // ---- checklist ----------------------------------------------------------
  /**
   * Things to do that raise the chances across several opportunities at once
   * (pipeline/checklist.ts). The reviewer's open items are replaced on each
   * run; done and dismissed ones are kept so they're never suggested again.
   */
  checklist: defineTable({
    task: v.string(),
    detail: v.string(),
    kind: checklistKind,
    priority,
    /** The opportunities this raises the chances for. */
    helps: v.array(v.id("opportunities")),
    /** An opportunity on the list that is itself the step, e.g. a conference that helps a fellowship. */
    via: v.union(v.id("opportunities"), v.null()),
    /** When to finish it by: before the earliest deadline it helps with. */
    doBy: v.union(v.number(), v.null()),
    doByText: v.string(),
    source: v.union(v.literal("reviewer"), v.literal("owner")),
    status: v.union(v.literal("open"), v.literal("done"), v.literal("dismissed")),
    doneAt: v.union(v.number(), v.null()),
    /** textKey(task), to match a suggestion against what's already on the list. */
    key: v.string(),
    updatedAt: v.number(),
  }).index("by_status", ["status"]),

  /** One row: the last checklist run. */
  checklistState: defineTable({
    startedAt: v.union(v.number(), v.null()),
    finishedAt: v.union(v.number(), v.null()),
    summary: v.string(),
    error: v.union(v.string(), v.null()),
  }),

  // ---- discovery --------------------------------------------------------
  watchSources: defineTable({
    url: v.string(),
    label: v.string(),
    active: v.boolean(),
    lastCheckedAt: v.union(v.number(), v.null()),
    lastError: v.union(v.string(), v.null()),
    seenKeys: v.array(v.string()),
    /** Set while a check runs, so overlapping checks don't research the same items twice. */
    checkingSince: v.optional(v.union(v.number(), v.null())),
  }),
});
