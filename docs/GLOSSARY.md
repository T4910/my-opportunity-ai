# Glossary

**Opportunity** — anything the user might apply for: a job, internship, Masters or
PhD place, scholarship, fellowship, research role, grant or conference. One row in
`opportunities`, with a lifecycle status.

**Intake** — one thing the user sent (a post, a link, a screenshot, a paste). It
becomes a `run` and yields zero or more opportunities.

**Run** — one background job (intake, reminder sweep, discovery sweep). Holds its
status so the bot can report "started", "done" or "failed".

**Candidate** — an opportunity extracted from an intake before dedupe and research.

**Research report** — the facts found about an opportunity, each with a source URL
and a verified flag.

**Verified / unverified** — a fact is verified only when it was read on a fetched
page whose URL is cited. Anything else, including deadlines taken from the user's
own forwarded post, is unverified and shown with ⚠️.

**Assessment** — the requirements checklist, 0–100 score, verdict and the reasons
the score is not 100.

**Hard / soft requirement** — a hard requirement is a gate (degree class,
nationality, a test score, a deadline). A soft one improves the odds.

**Verdict** — `strong`, `possible`, `unlikely` or `ineligible`, derived from the
score and the checklist.

**Vault** — everything the app knows about the user: facts, documents, linked
sources and the story bank.

**Compiled profile** — the non-sensitive text summary of the vault sent to models.

**Sensitive field** — a vault value that never goes into a prompt (passport
number, date of birth, phone, address, referee contacts). Prompts use a
**placeholder** like `{{passport_number}}`, filled in by code at the last step. Age
and birth year, derived from the date of birth, are not sensitive and are sent.

**Track** — the career direction a CV variant targets (frontend, backend,
research…).

**Linked source** — an external page about the user (portfolio, blog, GitHub,
LinkedIn PDF, Scholar) that is fetched and summarised.

**Writing sample** — an excerpt of the user's own writing, used to match their style.

**Story bank** — reusable STAR stories and stock answers.

**Apply sheet** — the list of application fields with ready answers and copy buttons.

**Apply method** — how to apply: `email`, `googleForm`, `portal` or `unknown`.

**Provider chain** — the ordered list of `{provider, model}` entries tried for one
task (`vision`, `draft`, `extract`, `research`, `chat`).

**Cooldown** — a time during which a provider entry is skipped after a rate-limit
or quota error.

**Watch source** — a page the discovery cron checks for new opportunities.

**Owner** — the single user. Identified by `OWNER_EMAIL` on the web and
`TELEGRAM_OWNER_CHAT_ID` on Telegram.
