# Opportunitist — design

A single-user assistant that finds, researches, scores and prepares applications for
opportunities (jobs, internships, Masters/PhD places, scholarships, fellowships,
research roles) for one new graduate. It runs at close to zero cost on free tiers,
and every paid or rate-limited dependency can be swapped from the web UI.

This document records the decisions made in the design interview (Q1–Q36) and the
reasons for them. Terms in **bold** are defined in [GLOSSARY.md](./GLOSSARY.md).

## 1. Shape of the system

```
 Telegram ──webhook──▶ Convex HTTP action ──▶ mutation (dedupe, allowlist, enqueue)
                                                  │ ctx.scheduler.runAfter(0)
                                                  ▼
                                    Node action: Effect program
                         ┌──────────────┬─────────┴──────┬──────────────┐
                     LlmRouter        Search          Scraper        Notifier
                 (TanStack AI       (Tavily →        (fetch →       (grammY Api,
                  provider chain)   Gemini ground →   Jina →         Telegram)
                                    Firecrawl)        Firecrawl)
                                                  │
                                                  ▼
                                     Convex DB + file storage
                                                  ▲
 Browser ──▶ TanStack Start app on Vercel ──(Convex client, session token)──┘
```

| Concern                   | Decision                                                                                                                                                                 | Why                                                                                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Chat channel (Q1)         | Telegram bot only, for v1                                                                                                                                                | Free, can push alerts, takes images and forwards, no second SIM. The bot logic is channel-agnostic so WhatsApp can be another adapter later.                                                                       |
| Backend (Q2)              | Convex for DB, files, crons, scheduled actions, HTTP webhooks                                                                                                            | Nothing depends on the laptop being on.                                                                                                                                                                            |
| Web UI (Q2, Q25)          | TanStack Start on Vercel, thin                                                                                                                                           | `/opportunities`, `/opportunities/:id`, `/profile`, `/chat`, `/settings/providers`, `/settings/notifications`.                                                                                                     |
| Headless ChatGPT (Q3)     | Dropped                                                                                                                                                                  | ToS risk, needs the laptop on, breaks on UI changes.                                                                                                                                                               |
| Pi (Q11)                  | Not used                                                                                                                                                                 | Built for a long-running process with a shell; the backend is serverless.                                                                                                                                          |
| AI SDK (Q9)               | TanStack AI 1.x                                                                                                                                                          | One API across Gemini, Groq, OpenRouter, OpenAI, Anthropic, Ollama; images, tools and structured output.                                                                                                           |
| Service wiring (Q10, Q33) | Effect v4 inside Convex actions only                                                                                                                                     | `LlmRouter`, `Search`, `Scraper`, `Notifier`, `ConvexStore` are `Context.Service`s provided as Layers. Queries and mutations stay plain Convex code.                                                               |
| Schemas (Q33)             | Convex `v` validators for tables; Effect `Schema` for domain types and LLM output                                                                                        | Effect Schema is passed to TanStack AI through `Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(s))` (verified: TanStack AI converts and validates it).                                                    |
| Telegram library (Q12)    | grammY `Api` for sending; the webhook is a Convex HTTP action                                                                                                            | The HTTP action only verifies, dedupes and enqueues, so it answers Telegram in milliseconds.                                                                                                                       |
| Auth (Q7, Q27)            | Single user. Our own Google OAuth flow in Convex HTTP actions, Google Cloud project with the **Personal** user type, scopes `openid email gmail.compose`, offline access | One sign-in gives both the web session and the Gmail refresh token. Only `OWNER_EMAIL` may sign in. If Personal rejects the restricted scope, switch the project to _In production, unverified_ (no 7-day expiry). |
| Web session               | Random 256-bit token, SHA-256 hash stored in `sessions`, sent as an argument to owner-only functions                                                                     | Simple, revocable, no third-party auth service.                                                                                                                                                                    |
| Secrets at rest           | Gmail refresh token encrypted with AES-GCM (`ENCRYPTION_KEY`)                                                                                                            | A DB export alone does not leak the token.                                                                                                                                                                         |
| Telegram access           | Only `TELEGRAM_OWNER_CHAT_ID`; webhook checks `X-Telegram-Bot-Api-Secret-Token`                                                                                          | Anyone else's messages are ignored.                                                                                                                                                                                |

## 2. The opportunity pipeline

1. **Intake.** A Telegram message (text, forwarded post, link, photo) or a web paste
   creates an `intake` run. The webhook mutation dedupes on Telegram `update_id`
   and schedules the worker. **"Researching…" is sent only from inside the worker**,
   so it proves the background job started (Q19). If scheduling fails, the HTTP
   action replies "❌ Couldn't start". If the worker fails, it replies "❌ Failed: reason".
2. **Extract** (`extract` chain). The LLM turns the input into one or more candidate
   opportunities. Screenshots use the `vision` chain (Q22).
3. **Dedupe.** Within one input, candidates with the same normalised title (and the
   same organisation, or one left blank), or the same first link, are merged
   first. Blank fields are filled from the duplicate. Saved opportunities are
   then matched by official URL, then by a normalised `name|organisation|cycle-year`
   key. That lookup runs inside the saving mutation, so concurrent workers can't
   create two rows. Two candidates that resolve to one saved row produce one card.
4. **Research** (deterministic, budgeted — Q21). At most 3 searches and 6 page
   fetches per opportunity. Pages are cached for 7 days. The pipeline, not the
   model, chooses what to fetch, so it works on providers without tool calling
   and the budget cannot be overrun.
   Links in the user's message (up to 2, social sites skipped) are read **before**
   extraction, so a bare link still yields candidates. Research re-reads them from
   the page cache.
5. **Report** (`research` chain). The LLM reads the fetched pages and returns facts.
   Every fact must cite one of the fetched URLs; any citation outside that set is
   rewritten to `unverified` in code. A deadline that only appears in the user's
   own input (e.g. an Instagram post) is `unverified` and carries ⚠️. The other
   report fields (summary, location, funding, required documents, how to apply) get
   provenance too. For each of the first four the report must give `evidence`: an
   exact quote and the fetched page it came from. A field counts as verified only
   when the quote really is on that page, agrees with it on negation ("fully
   funded" is not backed by "fully funded places are not available"), and
   contains its words. Location, funding and each document need one clause of one
   quote stating them word for word (stopwords aside) with the same number of
   negations, so "no tuition fees" is not backed by "no scholarships; tuition
   fees apply"; the paraphrased summary needs 60% across its quotes, and all
   of them must agree with it. The
   apply method is checked directly: its email or URL must be on, or be, a
   fetched page. `unverifiedFields` lists the rest; they show ⚠ on the page and
   are marked "(unverified)" in drafting prompts.
6. **Assess** (`extract` chain). The LLM compares the report with the compiled
   profile and returns a requirements checklist (hard/soft × met/unmet/unknown), a
   0–100 score and "why it isn't 100" reasons (Q8). Code clamps the score: an
   unmet hard requirement caps it at 30 and marks the verdict `ineligible`.
7. **Notify.** One Telegram message per run, ranked by score, with inline buttons
   `✍️ Prepare application`, `📋 Apply page`, `⏭ Skip`, `✅ Mark applied`.

Multi-opportunity screenshots are researched with concurrency 2 (Q22). At most 8
candidates are researched per input; the rest are listed back to the user to send
separately. Images over 15 MB are refused with a readable message (Gemini's inline
limit is 20 MB).

### Lifecycle (Q16)

`captured → researched → assessed → preparing → applied → interviewing → outcome`,
plus `skipped` from any state. `outcome` carries `accepted | rejected | expired`.

## 3. Provider chains (Q13, Q28)

Each task has an ordered list of `{provider, model}` entries stored in
`providerChains` and editable at `/settings/providers`. API keys live only in
Convex environment variables. An entry with no key is skipped.

| Task       | Default chain                               |
| ---------- | ------------------------------------------- |
| `vision`   | Gemini Flash → OpenRouter free vision model |
| `draft`    | Gemini Pro → Gemini Flash → Groq            |
| `extract`  | Groq → Gemini Flash                         |
| `research` | Gemini Flash → OpenRouter                   |
| `chat`     | same as `draft`                             |

On a 429/quota error the entry is put on **cooldown** (until `Retry-After`, else
60 s, or until 00:00 UTC for a daily-quota message) and the next entry is tried.
Other errors move to the next entry without a cooldown. Every call is counted in
`usage` by month.

Search and scraping are chains too:

- **Search:** Tavily → Gemini 2.5 Flash-Lite with Google Search grounding → Firecrawl search.
- **Scraper:** plain `fetch` + HTML-to-text → Jina Reader → Firecrawl. A step is
  used when the previous one is blocked or returns under 500 characters.

`/settings/providers` shows each task's chain with this month's calls and
failures, the last error and any active cooldown (which can be cleared). It also
shows which API keys are set; a provider without a key is struck through and
skipped. Chains are edited in place (add, reorder, remove, reset to default) and
saved to `providerChains`. `cleanChain` trims model ids, drops blanks and
duplicates, and allows 1 to 6 entries. Keys themselves stay in Convex environment
variables, never in the database.

## 4. The vault (Q14, Q23, Q29)

Four parts:

1. **Facts** — identity, education (class, CGPA and scale), tests, experience,
   skills, publications, awards, NYSC, preferences, links.
2. **Documents** — Convex file storage, each tagged with a kind. Several CVs are
   allowed, each with a **track** (frontend, backend, research…). The drafter picks
   the track; it never generates a CV in v1.
3. **Linked sources** — portfolio, blog, GitHub, LinkedIn PDF, Scholar. Fetched on
   demand, summarised, and blog posts become **writing samples**.
4. **Story bank** — reusable STAR stories and stock answers (why this field, career
   goals, short bio).

**Sensitive fields** (passport number, date of birth, phone, home address, referee
contact details) are never put in an LLM prompt. Prompts use placeholders such as
`{{passport_number}}`, and code substitutes the real values only in the final
outputs: the apply sheet, pre-filled Google Form URLs and Gmail drafts.

The **compiled profile** — a few thousand tokens of non-sensitive facts plus
document summaries — is sent in full with each request. There is no vector search
in v1 (Q15).

## 5. Writing pipeline (Q5, Q18)

1. Draft with 3–5 excerpts of the user's own writing, cached style traits, the
   "never do" rules and hard limits (cold email ≤ 200 words, no em dashes, no stock
   openers, concrete facts only).
2. Deterministic check (`convex/model/unslop.ts`): banned phrases, em dashes, three-item
   lists, "not only… but", "not X but Y", uniform sentence lengths. Rules adapted
   from [petems/unsloppify](https://github.com/petems/unsloppify) and
   [hardikpandya/stop-slop](https://github.com/hardikpandya/stop-slop) (MIT).
3. If anything is flagged, one rewrite call that names the flagged spans and keeps
   the facts. At most 2 rounds. Whatever is still flagged is shown as a flag on
   the draft. The uniform-sentence rule needs 6+ sentences and a length variation
   under 20%, because short human emails often vary by only about 25%.
4. No humanizer APIs (they inject errors) and no detector in the loop (high false
   positives for non-native writers).
5. Gmail gets a **draft only**. The app never sends email.

## 6. Applying (Q6)

`/opportunities/:id` shows the score and reasons, cited facts, the **apply sheet**
(each field with a copy button), the documents to attach and the Gmail draft link.

"Prepare application" (web button, or ✍️ on a Telegram card) queues a `draft` run
(`convex/applications.ts` → `applyWorker.ts` → `pipeline/apply.ts`). One route is
picked per opportunity:

| Apply method                         | Output                                                                                                                       |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| email (or unknown with an address)   | Gmail draft: CV for the suggested track plus documents the opportunity asks for                                              |
| Google Form                          | questions parsed from `FB_PUBLIC_LOAD_DATA_`, answered, pre-fill link built; date/time and invalid choices stay on the sheet |
| portal, or a form that can't be read | copy-ready apply sheet                                                                                                       |

Every route ends with **flags**: things to check before sending (missing profile
values, leftover slop findings, attachments that failed, choices to pick by hand).
The Telegram reply lists the flags and links to the page; it never contains the
draft or answers, since those hold filled-in sensitive values.

Sensitive values reach models only as `{{placeholders}}`. Flags never quote an
answer, since it may hold a filled-in value. An answer that isn't one of a
question's choices stays on the sheet but is left out of the pre-fill link.
Documents the opportunity requires but the vault lacks are flagged on every route,
the CV included. "Transcript and degree certificate" needs both; "transcript or
degree certificate" is met by either; "CV and either a transcript or a degree
certificate" needs the CV plus one of the two. Each part joined by "and" is
judged on its own, so "CV and passport scan" attaches the CV and flags the scan. Upload requirements no vault kind covers
(a passport scan) are flagged to check by hand. A failed auto-compaction after a
chat reply is logged and never touches the saved reply.

### Redaction boundaries

Two services redact everything that leaves the app, so no pipeline can forget
(`services/Redactor.ts`):

- **`Llm`** redacts the system prompt and every text part of every message before
  any provider call. That covers intake text, fetched pages, linked sources,
  discovery listings, chat history and summaries.
- **`Notifier`** redacts message and button text before Telegram. Messages are
  HTML with values already escaped (`A & B` → `A &amp; B`), so each text node is
  unescaped, redacted and escaped again; tags pass through.

`redactSensitive` swaps stored values back to their placeholders. Phone numbers
match however they are written (up to three separators of any kind between
digits, `+234…`, `+234 (0)…` or `0…`). Any other phone-like run of 10+ digits
becomes "[phone number removed]", whatever the separators (Unicode dashes
included) and even straight after `=` or `/`; only links keep their numeric
ids. The exceptions are dates, times, year ranges, decimals and
amounts with thousands separators. A phone-like run is left alone only when
every whole word it touches is one of those; a date-shaped piece of a longer
number (`06.12.34.56.78`, `080 12.34.5678`) gets the run masked.

**Known limit: images.** Text is redacted at the model boundary; images can't
be. Screenshots go to the `vision` chain unchanged, so one that shows the
owner's passport number, phone or address would reach that provider. The owner
accepted this (screenshots are forwarded opportunity posts); `/help` says to
crop personal details out first. Local OCR was considered and rejected: it adds
5–10 s per image and still misses things.

### Stuck work

A worker can die (timeout, crash, deploy) without closing what it started. Every
five minutes `runs.closeStale` fails runs open for over 15 minutes, and
`chat.closeStaleReplies` closes chat replies pending for over 10. Sending to a
thread whose reply is stale also closes it on the spot. Workers catch defects as
well as typed failures, so these sweeps only cover real deaths. Discovery
charges its daily budget as research starts, so a source that fails part-way
still uses its share. Telegram downloads count the bytes as they arrive and stop
at the limit, whatever the size headers say.

`/opportunities/:id?go=apply` redirects:

- to a pre-filled Google Form URL (`viewform?usp=pp_url&entry.N=…`) when the apply
  method is a Google Form and fields could be matched;
- otherwise to the official application URL.

## 7. Reminders (Q17)

An hourly cron (`convex/crons.ts` → `remindersWorker.tick`) does the work only at
the configured hour (default 07:00 UTC, 08:00 in Lagos) and only once per Lagos day
(`settings.lastDailyRunDay`). `reminders.claimDaily` decides everything in one
transaction and logs before sending, so a crash can drop a reminder but never
send it twice.

- **Deadline reminders** for items not yet applied to (`captured` to `preparing`),
  at 28/14/7/3/1/0 days. Only the tightest offset reached is sent, so an item
  captured 5 days out gets the 7-day reminder once rather than three at once. Each
  `(opportunity, offset, deadline)` is sent once; a moved deadline re-arms it.
  Unprepared items get a ✍️ Prepare button.
- **Weekly digest** on the configured weekday: counts by status and everything due
  in the next 28 days.
- **Follow-up nudge** once, 14 days after `appliedAt`.

`/settings/notifications` edits the offsets, hour (shown in Lagos time), digest day
and follow-up days. It also has a "send now" button. Daily crons prune expired
sessions and old Telegram update ids, and a weekly cron prunes the reminder log.

## 8. General chat (Q30)

`/chat` on the web, and any Telegram message that is not a command, link, post or
photo (`/chat <text>` forces it). Telegram keeps one running thread; `/new` starts
another.

Each message saves the user turn plus a pending reply and schedules
`chatWorker.reply` → `pipeline/chat.ts`. The model gets the compiled profile, story
bank, tracked opportunities, the thread summary and up to 24 recent messages. User
turns pass through `redactSensitive`, so a phone number typed into the chat reaches
the model as `{{phone}}`. If the latest message has a link, that page is fetched and
included. This is deterministic, not a tool loop, for the same reason as research.

The reply is structured (`ChatReply`):

- `isWriting` marks a piece of writing the user will send. Those go through the
  writing check (`polish`), and leftover findings show as flags.
- `memory` holds suggested vault additions (story, skill, test, award, experience,
  note). They are validated per kind (`model/memory.ts`). Nothing is saved until
  the user taps ✅ in Telegram or "save" on the web; `/memory` lists pending ones.

`/compact` (or 30 messages after the last summary) folds all but the last 6
messages into the thread summary. Replies are stored with placeholders. The web
"copy" button fills them in on the owner's side only. "Save as document" stores a
filled Markdown file as a `generated` document. The story bank is edited on
`/profile`, with prompts for common interview questions.

## 9. Discovery (slice 7)

The user lists **watch sources** (job boards, scholarship roundups, a lab's openings
page) at `/settings/discovery`, at most 15. A daily cron at 05:00 UTC
(`discoveryWorker.run`) reads each active source, oldest-checked first:

1. Fetch the listing through the scraper chain with a 20-hour cache (not the
   usual 7 days), since listings change daily.
2. Extract candidates with `DISCOVER_SYSTEM`, which receives the compiled profile
   and keeps only what fits the user's preferences.
3. `pickNew` drops candidates already in the source's `seenKeys` (normalised
   name|organisation) and those whose deadline has passed.
4. Research the new ones with the normal pipeline (`researchCandidates`). Each
   source contributes at most 3, and a run researches at most 6 in total. The
   overflow stays unseen, so a later run picks it up.
5. Send one Telegram message: a header, the ranked cards, and any problems.

`seenKeys` is capped at 500, newest first. A per-source "check now" button
schedules the same worker for one source. This is the last slice because it is
the most expensive and fragile part.

## 10. Theme (Q36)

Copied from blog.codej.studio: grays only, `--radius: 0.25rem`, no shadows, 1px
borders at 25% opacity, Inter for UI, Roboto Mono for metadata (dates, scores,
statuses, URLs). `html[data-theme]` toggle defaulting to `prefers-color-scheme`.
Red and green are used only for status. Fonts are self-hosted via `@fontsource`.

| Token                | Light       | Dark        |
| -------------------- | ----------- | ----------- |
| background           | `#ebebeb`   | `#212121`   |
| secondary background | `#f5f5f5`   | `#333333`   |
| foreground           | `#232323`   | `#e5e7eb`   |
| accent               | `#1a1a1a`   | `#d1d5db`   |
| muted                | `#d0d0d0`   | `#565962`   |
| border               | `#00000040` | `#ffffff40` |

## 11. Code layout (Q26)

```
convex/
  schema.ts            tables
  http.ts              /telegram, /auth/google/*
  model/               pure domain logic, no I/O (unit tested)
  services/            Effect services + layers (LlmRouter, Search, Scraper, Notifier, Gmail)
  lib/                 owner auth wrappers, crypto, env
  *.ts                 queries, mutations, actions grouped by feature
src/
  routes/              TanStack Start file routes
  components/          UI (shadcn, restyled)
  lib/                 client helpers (session, theme)
docs/                  this file, GLOSSARY.md
```

Tooling: Vite+ (`vp dev`, `vp check`, `vp test`), Oxlint with the TanStack Router and
Query ESLint plugins loaded as `jsPlugins`, Vitest + `convex-test` with recorded
fixtures so tests never spend free-tier quota.

## 12. Slices (Q4, Q34)

1. Thin slice: auth, profile facts + CV upload, Telegram webhook, paste → extract →
   research → assess → result message, `/opportunities/:id`.
2. Apply: linked sources and writing samples, writing pipeline, Gmail drafts,
   apply sheet, Google Form pre-fill, `?go=apply`, sensitive placeholders.
3. Reminders: cron, digest, follow-ups, `/settings/notifications`.
4. Screenshots: vision extraction, multi-opportunity fan-out.
5. General chat, story bank UI, memory suggestions, `/compact`.
6. Provider settings UI with usage and cooldowns.
7. Discovery.

Each slice is reviewed twice by GPT 6.1 Sol (Fable was the first choice but had no
credits): functionality, then code quality. A slice is done only when the
code-quality rating is at least 90%.

## 13. Environment variables (Convex)

| Name                                                                                          | Purpose                                                              |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `SITE_URL`                                                                                    | Public URL of the web app (links in Telegram, OAuth redirect target) |
| `OWNER_EMAIL`                                                                                 | The only Google account allowed to sign in                           |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                                    | OAuth client (Personal user type)                                    |
| `ENCRYPTION_KEY`                                                                              | Base64 32-byte AES key for the Gmail refresh token                   |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_OWNER_CHAT_ID`                     | Bot                                                                  |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | Model providers (any subset)                                         |
| `TAVILY_API_KEY`, `JINA_API_KEY`, `FIRECRAWL_API_KEY`                                         | Search and scraping (any subset)                                     |

## 14. Open risks

- Whether a **Personal** OAuth client accepts the restricted `gmail.compose`
  scope for an @gmail.com account. Test on day one; the fallback is documented above.
- Gemini's free tier may use prompts to improve Google's products. Sensitive
  fields never reach a prompt, but the CV and stories do.
- Free-tier limits change without notice; the chains and cooldowns absorb this,
  and `/settings/providers` shows usage.
- Instagram-sourced opportunities are often stale; every unverified fact is marked.
