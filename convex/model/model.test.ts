import { describe, expect, it } from "vite-plus/test";
import { canonicalUrl, dedupeKey, extractUrls, htmlToText, parseDeadline } from "./text";
import { dedupeCandidates, finalizeAssessment, rankResults, unverifiedFields, verifyCitations } from "./research";
import { MAX_CHAIN_LENGTH, classifyFailure, cleanChain, cooldownUntil, withRecommendedFallbacks } from "./providers";
import {
  daysUntil,
  formatCard,
  formatFailures,
  formatRunResult,
  looksLikeOpportunity,
  parseCallback,
  parseCommand,
  parseUpdate,
} from "./telegram";
import type { AssessmentOutput, ResearchReport } from "./schemas";
import { ageLine } from "./profile";

describe("text", () => {
  it("canonicalises URLs for dedupe", () => {
    expect(canonicalUrl("http://WWW.Example.org/apply/?utm_source=ig&id=4#top")).toBe("https://example.org/apply?id=4");
    expect(canonicalUrl("mailto:a@b.c")).toBeNull();
    expect(canonicalUrl("not a url")).toBeNull();
  });

  it("extracts URLs without trailing punctuation", () => {
    expect(extractUrls("Apply at https://a.org/x. Or (https://b.org/y)!")).toEqual([
      "https://a.org/x",
      "https://b.org/y",
    ]);
  });

  it("builds the same dedupe key for cosmetic variations", () => {
    const a = dedupeKey({ title: "The Chevening Scholarship", organization: "UK Government", cycleYear: 2027 });
    const b = dedupeKey({ title: "chevening  scholarship!", organization: "uk government", cycleYear: 2027 });
    expect(a).toBe(b);
  });

  it("turns HTML into readable text", () => {
    const { title, text } = htmlToText(
      "<html><head><title>Apply &amp; win</title><script>x()</script></head><body><nav>menu</nav><p>Deadline: 1 March</p><ul><li>CV</li></ul></body></html>",
    );
    expect(title).toBe("Apply & win");
    expect(text).toContain("Deadline: 1 March");
    expect(text).toContain("- CV");
    expect(text).not.toContain("menu");
    expect(text).not.toContain("x()");
  });

  it("parses deadlines as end of day in Lagos and rejects impossible dates", () => {
    expect(new Date(parseDeadline("2027-03-01")!).toISOString()).toBe("2027-03-01T22:59:59.000Z");
    expect(parseDeadline("2027-02-30")).toBeNull();
    expect(parseDeadline("March 1")).toBeNull();
  });
});

const report = (overrides: Partial<ResearchReport> = {}): ResearchReport => ({
  title: "MSc AI",
  organization: "University of Edinburgh",
  kind: "masters",
  summary: "",
  location: "",
  officialUrl: "https://www.ed.ac.uk/msc-ai",
  deadlineIso: "2027-03-01",
  deadlineText: "1 March 2027",
  deadlineSourceUrl: "https://www.ed.ac.uk/msc-ai",
  cycleYear: 2027,
  funding: "",
  facts: [
    { label: "Eligibility", value: "First class degree", sourceUrl: "https://ed.ac.uk/msc-ai/" },
    { label: "Funding", value: "Full", sourceUrl: "https://made-up.example/page" },
    { label: "Deadline", value: "1 March", sourceUrl: null },
  ],
  requiredDocuments: [],
  applyMethod: "portal",
  applyEmail: null,
  applyUrl: null,
  evidence: [],
  isOpen: true,
  ...overrides,
});

describe("research rules", () => {
  it("only verifies facts that cite a fetched page", () => {
    const result = verifyCitations(report(), ["https://www.ed.ac.uk/msc-ai"]);
    expect(result.facts.map((f) => f.verified)).toEqual([true, false, false]);
    expect(result.facts[1]!.sourceUrl).toBeNull();
    expect(result.deadlineVerified).toBe(true);
    expect(result.officialUrl).toBe("https://www.ed.ac.uk/msc-ai");
  });

  it("marks a deadline unverified when its source was not fetched", () => {
    const result = verifyCitations(report({ deadlineSourceUrl: "https://instagram.com/p/1" }), [
      "https://www.ed.ac.uk/msc-ai",
    ]);
    expect(result.deadline).not.toBeNull();
    expect(result.deadlineVerified).toBe(false);
  });

  const assessment = (overrides: Partial<AssessmentOutput> = {}): AssessmentOutput => ({
    requirements: [{ text: "First class", kind: "hard", status: "met", note: "" }],
    score: 82,
    reasons: ["Competitive"],
    referral: "no",
    suggestedTrack: null,
    ...overrides,
  });

  it("caps the score when a hard requirement is unmet", () => {
    const result = finalizeAssessment(
      assessment({ requirements: [{ text: "IELTS 7", kind: "hard", status: "unmet", note: "" }] }),
      0,
    );
    expect(result.score).toBe(30);
    expect(result.verdict).toBe("ineligible");
    expect(result.reasons[0]).toMatch(/capped/);
  });

  it("derives verdicts from the score", () => {
    expect(finalizeAssessment(assessment({ score: 82 }), 0).verdict).toBe("strong");
    expect(finalizeAssessment(assessment({ score: 50 }), 0).verdict).toBe("possible");
    expect(finalizeAssessment(assessment({ score: 140 }), 0).score).toBe(100);
  });

  it("ranks official domains above aggregators", () => {
    const ranked = rankResults(
      [
        { url: "https://www.linkedin.com/jobs/1" },
        { url: "https://opportunitydesk.org/x" },
        { url: "https://www.ed.ac.uk/x" },
      ],
      "University of Edinburgh",
    );
    expect(ranked[0]!.url).toBe("https://www.ed.ac.uk/x");
  });
});

describe("provider failures", () => {
  it("classifies rate limits, daily quotas and auth errors", () => {
    expect(classifyFailure(Object.assign(new Error("Too Many Requests"), { status: 429 })).kind).toBe("rateLimit");
    expect(classifyFailure(new Error("RESOURCE_EXHAUSTED: requests per day limit reached")).kind).toBe("dailyQuota");
    expect(classifyFailure(Object.assign(new Error("bad key"), { status: 401 })).kind).toBe("auth");
    expect(classifyFailure(new Error("fetch failed")).kind).toBe("transient");
  });

  it("treats an over-long prompt as too large, with no cooldown", () => {
    // What Groq returned in production for research prompts.
    const groq = classifyFailure(
      new Error(
        "413 Request too large for model `openai/gpt-oss-120b` in organization `org_x` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Requested 9400",
      ),
    );
    expect(groq.kind).toBe("tooLarge");
    expect(cooldownUntil(groq.kind, 0, null)).toBeNull();
  });

  it("swaps retired models in a saved chain for the recommended OpenRouter fallbacks", () => {
    const saved = [
      { provider: "gemini" as const, model: "gemini-4-hydrogen" },
      { provider: "groq" as const, model: "openai/gpt-oss-120b" },
      { provider: "openrouter" as const, model: "google/gemma-4-31b-it:free" },
    ];
    expect(withRecommendedFallbacks("extract", saved)).toEqual([
      { provider: "gemini", model: "gemini-4-hydrogen" },
      { provider: "groq", model: "openai/gpt-oss-120b" },
      { provider: "openrouter", model: "deepseek/deepseek-v4-flash" },
      { provider: "openrouter", model: "qwen/qwen4-35b-a3b" },
    ]);
    const full = Array.from({ length: MAX_CHAIN_LENGTH }, (_, i) => ({ provider: "gemini" as const, model: `m${i}` }));
    expect(withRecommendedFallbacks("draft", full)).toEqual(full);
  });

  it("reads retry-after hints", () => {
    expect(classifyFailure(new Error("429 rate limited, retry after 12s")).retryAfterMs).toBe(12_000);
  });

  it("cools daily quotas down until midnight UTC", () => {
    const now = Date.UTC(2026, 11, 5, 15, 0, 0);
    expect(cooldownUntil("dailyQuota", now, null)).toBe(Date.UTC(2026, 11, 6));
    expect(cooldownUntil("badRequest", now, null)).toBeNull();
    expect(cooldownUntil("rateLimit", now, 1_000)).toBe(now + 5_000);
  });
});

describe("report provenance", () => {
  const PAGE = "https://apply.ed.ac.uk";
  const base = {
    summary: "A funded MSc in Edinburgh.",
    location: "Edinburgh, UK",
    funding: "Fully funded tuition and stipend",
    requiredDocuments: ["Transcript"],
    applyEmail: null,
    applyUrl: PAGE,
    evidence: [] as ResearchReport["evidence"],
  };

  it("marks every filled field unverified when no page was read", () => {
    expect(unverifiedFields(base, [])).toEqual(["summary", "location", "funding", "requiredDocuments", "applyMethod"]);
  });

  it("verifies only fields whose quote is on the cited page and contains their words", () => {
    const pages = [
      { url: PAGE, text: "This funded MSc is taught in Edinburgh, UK.\nApplicants must upload a transcript." },
    ];
    const report = {
      ...base,
      evidence: [
        { field: "summary", sourceUrl: PAGE, quote: "This funded MSc is taught in Edinburgh" },
        { field: "location", sourceUrl: `${PAGE}/`, quote: "taught in  Edinburgh, UK" },
        { field: "requiredDocuments", sourceUrl: PAGE, quote: "must upload a transcript" },
        // Not on the page, so it backs nothing.
        { field: "funding", sourceUrl: PAGE, quote: "Fully funded tuition and stipend" },
      ] as ResearchReport["evidence"],
    };
    expect(unverifiedFields(report, pages)).toEqual(["funding"]);
  });

  it("does not verify claims the quotes contradict or leave out", () => {
    const page = { url: PAGE, text: "Tuition fees apply. The programme is based in Toronto, Canada. Submit a CV." };
    const report = {
      ...base,
      summary: "A Harvard scholarship covering everything.",
      location: "UK",
      funding: "No tuition fees",
      requiredDocuments: ["CV", "ID"],
      evidence: [
        { field: "summary", sourceUrl: PAGE, quote: "The programme is based in Toronto, Canada." },
        { field: "location", sourceUrl: PAGE, quote: "The programme is based in Toronto, Canada." },
        { field: "funding", sourceUrl: PAGE, quote: "Tuition fees apply." },
        { field: "requiredDocuments", sourceUrl: PAGE, quote: "Submit a CV." },
        // A quote from a page that was never fetched.
        { field: "location", sourceUrl: "https://elsewhere.example", quote: "based in the UK" },
      ] as ResearchReport["evidence"],
    };
    expect(unverifiedFields(report, [page])).toEqual(["summary", "location", "funding", "requiredDocuments"]);
  });

  it("rejects quotes whose negation is about something else", () => {
    const text = "No scholarships are offered; tuition fees apply. Not fully funded: no tuition fees are covered.";
    const evidence = (quote: string) => [{ field: "funding", sourceUrl: PAGE, quote }] as ResearchReport["evidence"];
    const check = (funding: string, quote: string) =>
      unverifiedFields({ ...base, funding, evidence: evidence(quote) }, [{ url: PAGE, text }]);
    expect(check("No tuition fees", "No scholarships are offered; tuition fees apply.")).toContain("funding");
    expect(check("Fully funded with no tuition fees", "Not fully funded: no tuition fees are covered.")).toContain(
      "funding",
    );
    expect(check("Tuition fees apply", "No scholarships are offered; tuition fees apply.")).not.toContain("funding");
  });

  it("rejects quotes that negate the claim, and claims pieced together from separate quotes", () => {
    const text =
      "Fully funded tuition and stipend are not available. Do not submit a CV. Tuition is covered. A stipend is paid.";
    const report = {
      ...base,
      funding: "Tuition and stipend covered",
      requiredDocuments: ["CV"],
      evidence: [
        { field: "funding", sourceUrl: PAGE, quote: "Fully funded tuition and stipend are not available." },
        { field: "funding", sourceUrl: PAGE, quote: "Tuition is covered." },
        { field: "funding", sourceUrl: PAGE, quote: "A stipend is paid." },
        { field: "requiredDocuments", sourceUrl: PAGE, quote: "Do not submit a CV." },
      ] as ResearchReport["evidence"],
    };
    const unverified = unverifiedFields(report, [{ url: PAGE, text }]);
    expect(unverified).toContain("funding");
    expect(unverified).toContain("requiredDocuments");
    expect(
      unverifiedFields({ ...report, funding: "Fully funded tuition and stipend" }, [{ url: PAGE, text }]),
    ).toContain("funding");
  });
});

describe("candidate merging", () => {
  it("keeps details only the duplicate had", () => {
    const base = {
      title: "Chevening",
      organization: "",
      urls: [],
      applyEmail: null,
      deadlineIso: null,
      deadlineText: "",
      notes: "Title card",
    };
    const caption = {
      ...base,
      organization: "FCDO",
      applyEmail: "apply@x.org",
      deadlineIso: "2027-11-05",
      notes: "From caption",
    };
    expect(dedupeCandidates([base, { ...caption, title: "chevening" }])[0]).toMatchObject({
      title: "Chevening",
      applyEmail: "apply@x.org",
      deadlineIso: "2027-11-05",
      notes: "Title card\nFrom caption",
    });
  });
});

describe("chain editing", () => {
  it("trims, drops blanks and duplicates, and enforces bounds", () => {
    expect(
      cleanChain([
        { provider: "gemini", model: " gemini-3.5-flash " },
        { provider: "gemini", model: "gemini-3.5-flash" },
        { provider: "groq", model: "" },
        { provider: "groq", model: "bad model" },
      ]),
    ).toEqual({ entries: [{ provider: "gemini", model: "gemini-3.5-flash" }] });
    expect(cleanChain([])).toEqual({ error: "A chain needs at least one model" });
    const many = Array.from({ length: MAX_CHAIN_LENGTH + 1 }, (_, i) => ({
      provider: "groq" as const,
      model: `m${i}`,
    }));
    expect("error" in cleanChain(many)).toBe(true);
  });
});

describe("telegram", () => {
  it("lists failed work with when it is retried and a button per item", () => {
    const now = 0;
    const message = formatFailures(
      [
        {
          _id: "f1",
          label: "Research: MSc <AI>",
          status: "waiting",
          tries: 1,
          nextRetryAt: 25 * 60_000,
          error: "No research model",
        },
        { _id: "f2", label: "Reading a screenshot", status: "gaveUp", tries: 6, nextRetryAt: null, error: "boom" },
        { _id: "f3", label: "Preparing: X", status: "retrying", tries: 2, nextRetryAt: null, error: "e" },
      ],
      now,
    );
    expect(message.text).toContain("MSc &lt;AI&gt;");
    expect(message.text).toContain("try 2 in 25 min");
    expect(message.text).toContain("gave up after 6 tries");
    expect(message.text).toContain("retrying now");
    expect(message.buttons.flat().map((b) => b.callback_data)).toEqual(["rt:f1", "rt:f2", "rt:all"]);
    expect(formatFailures([], now).buttons).toEqual([]);
    expect(parseCommand("/retry")).toEqual({ name: "retry" });
    expect(parseCommand("/errors")).toEqual({ name: "errors" });
  });

  const message = (extra: Record<string, unknown>) => ({
    update_id: 1,
    message: { message_id: 1, chat: { id: 42 }, ...extra },
  });

  it("routes links, forwards and long posts to intake and short text to chat", () => {
    expect(parseUpdate(message({ text: "see https://jobs.example.com/1" })).type).toBe("intake");
    expect(parseUpdate(message({ text: "hi", forward_origin: { type: "user" } })).type).toBe("intake");
    expect(parseUpdate(message({ text: "can you help me write a bio?" })).type).toBe("chat");
    expect(
      parseUpdate(
        message({
          photo: [
            { file_id: "small", width: 1, height: 1 },
            { file_id: "big", width: 9, height: 9 },
          ],
        }),
      ),
    ).toMatchObject({
      type: "intake",
      imageFileId: "big",
    });
  });

  it("parses commands and callbacks", () => {
    expect(parseCommand("/skip abc123")).toEqual({ name: "skip", id: "abc123" });
    expect(parseCommand("/due@MyBot")).toEqual({ name: "due" });
    expect(parseCommand("/nope")).toBeNull();
    expect(parseCallback("applied:xyz")).toEqual({ kind: "applied", opportunityId: "xyz" });
    expect(parseCallback("mem:id1:y")).toEqual({ kind: "memory", suggestionId: "id1", accept: true });
    expect(parseCallback("rt:all")).toEqual({ kind: "retry", failureId: null });
    expect(parseCallback("rt:abc")).toEqual({ kind: "retry", failureId: "abc" });
  });

  it("detects opportunity-like text", () => {
    expect(looksLikeOpportunity("We are hiring a frontend engineer, send your CV to jobs@acme.com", false)).toBe(true);
    expect(looksLikeOpportunity("thanks!", false)).toBe(false);
  });

  it("escapes HTML in cards and flags unverified deadlines", () => {
    const now = Date.UTC(2026, 11, 5, 12);
    const text = formatCard(
      {
        id: "1",
        title: "R&D <Intern>",
        organization: "Acme",
        score: 60,
        verdict: "possible",
        reasons: ["Needs <b>Go</b>"],
        deadline: now + 3 * 86_400_000,
        deadlineVerified: false,
        deadlineText: "",
        referral: "helpful",
      },
      now,
    );
    expect(text).toContain("R&amp;D &lt;Intern&gt;");
    expect(text).toContain("Needs &lt;b&gt;Go&lt;/b&gt;");
    expect(text).toContain("in 3 days");
    expect(text).toContain("⚠️ unverified");
    expect(text).toContain("referral would help");
  });

  it("groups ineligible results into one message", () => {
    const base = {
      organization: "",
      reasons: ["no"],
      deadline: null,
      deadlineVerified: false,
      deadlineText: "",
      referral: null,
    };
    const messages = formatRunResult(
      [
        { ...base, id: "a", title: "A", score: 20, verdict: "ineligible" },
        { ...base, id: "b", title: "B", score: 80, verdict: "strong" },
        { ...base, id: "c", title: "C", score: 25, verdict: "ineligible" },
      ],
      "https://app.example",
      0,
    );
    expect(messages).toHaveLength(2);
    expect(messages[0]!.text).toContain("B");
    expect(messages[1]!.text).toContain("Not eligible (2)");
  });

  it("counts days in Lagos time", () => {
    const now = Date.UTC(2026, 11, 5, 22, 30); // 23:30 in Lagos
    expect(daysUntil(Date.UTC(2026, 11, 5, 23, 30), now)).toBe(1); // 00:30 next day in Lagos
  });
});

describe("age from date of birth", () => {
  const now = Date.UTC(2026, 11, 6);
  it.each([
    ["14/03/2001", "25 (born 2001)"],
    ["03/14/2001", "25 (born 2001)"],
    ["2001-12-25", "24 (born 2001)"],
    ["06/12/2001", "25 (born 2001)"],
    ["7/12/2001", "24 (born 2001)"],
    ["25 December 2001", "24 (born 2001)"],
    ["March 14th, 2001", "25 (born 2001)"],
    ["2001", "24 or 25 (born 2001)"],
  ])("%s → %s", (dob, expected) => {
    expect(ageLine(dob, now)).toBe(expected);
  });

  it("says nothing for an empty or unreadable date", () => {
    expect(ageLine("", now)).toBeNull();
    expect(ageLine("sometime in spring", now)).toBeNull();
  });
});
