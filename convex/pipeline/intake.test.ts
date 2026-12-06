import { Effect, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";
import type { Id } from "../_generated/dataModel";
import type { OpportunityDraft } from "../opportunities";
import { runChain } from "../services/chain";
import { ProviderCallError } from "../services/errors";
import { Llm } from "../services/Llm";
import { Notifier } from "../services/Notifier";
import { Store } from "../services/Store";
import { Web } from "../services/Web";
import { dedupeCandidates } from "../model/research";
import { IntakeRepo, MAX_CANDIDATES, researchAgain, runIntake, type ResearchFailure } from "./intake";
import type { SeenCard } from "../model/telegram";
import { STARTED_MESSAGE, processIntakeRun, type RunIo } from "./intakeRun";

function memoryRepo(
  profile = "# Applicant profile\nName: Tobi\nFirst Class BSc Computer Science",
  known: ReadonlyArray<SeenCard> = [],
  recorded = true,
) {
  const saved: Array<{ id: Id<"opportunities">; draft: OpportunityDraft }> = [];
  const researchFailures: Array<ResearchFailure> = [];
  const attached: Array<{ ids: Array<string>; text: string }> = [];
  const layer = Layer.succeed(
    IntakeRepo,
    IntakeRepo.of({
      profileContext: () => Effect.succeed({ compiled: profile, tracks: ["frontend", "research"] }),
      recordResearchFailure: (failure) => Effect.sync(() => (researchFailures.push(failure), recorded)),
      findSeen: (cs) => Effect.succeed(cs.map((c) => known.find((k) => k.title === c.title) ?? null)),
      attachIntake: (ids, intake) => Effect.sync(() => void attached.push({ ids: [...ids], text: intake.text })),
      save: (draft, targetId) =>
        Effect.sync(() => {
          const row = saved.find((s) => (targetId ? s.id === targetId : s.draft.dedupeKey === draft.dedupeKey));
          if (row) {
            row.draft = draft;
            return row.id;
          }
          const id = `opp${saved.length + 1}` as Id<"opportunities">;
          saved.push({ id, draft });
          return id;
        }),
    }),
  );
  return { layer, saved, researchFailures, attached };
}

const OFFICIAL = "https://www.ed.ac.uk/studying/postgraduate/msc-ai";
const longText = (s: string) => `${s} ${"Lorem ipsum dolor sit amet. ".repeat(30)}`;

const candidate = {
  title: "MSc Artificial Intelligence",
  organization: "University of Edinburgh",
  kind: "masters",
  urls: ["https://instagram.com/p/abc"],
  applyEmail: null,
  deadlineText: "March 1",
  deadlineIso: null,
  notes: "Funded places for Africans",
};

const researchReply = {
  title: "MSc Artificial Intelligence",
  organization: "University of Edinburgh",
  kind: "masters",
  summary: "A one-year taught MSc.",
  location: "Edinburgh, UK",
  officialUrl: OFFICIAL,
  deadlineIso: "2027-03-01",
  deadlineText: "1 March 2027",
  deadlineSourceUrl: OFFICIAL,
  cycleYear: 2027,
  funding: "Some scholarships",
  facts: [
    { label: "Eligibility: degree", value: "UK 2:1 or equivalent", sourceUrl: OFFICIAL },
    { label: "Funding", value: "Full scholarship for all", sourceUrl: "https://hallucinated.example" },
  ],
  requiredDocuments: ["CV", "Transcript"],
  applyMethod: "portal",
  applyEmail: null,
  applyUrl: "https://apply.ed.ac.uk",
  evidence: [],
  isOpen: true,
};

const assessmentReply = (score: number, hardUnmet = false) => ({
  requirements: [{ text: "IELTS 7.0", kind: "hard", status: hardUnmet ? "unmet" : "unknown", note: "No test on file" }],
  score,
  reasons: ["No IELTS on file"],
  referral: "no",
  suggestedTrack: "research",
});

const webFixtures = () =>
  Web.fixtures({
    search: {
      any: [
        { title: "Edinburgh MSc AI", url: OFFICIAL, snippet: "" },
        { title: "Desk", url: "https://opportunitydesk.org/x", snippet: "" },
      ],
    },
    pages: { [OFFICIAL]: { url: OFFICIAL, title: "MSc AI", text: longText("Deadline 1 March 2027"), via: "fixture" } },
  });

describe("runIntake", () => {
  it("extracts, researches within budget, verifies citations and saves", async () => {
    const llm = Llm.scripted({
      extract: [{ isOpportunity: true, candidates: [candidate] }, assessmentReply(64)],
      research: [researchReply],
    });
    const web = webFixtures();
    const repo = memoryRepo();

    const result = await Effect.runPromise(
      runIntake({ text: "Funded MSc AI at Edinburgh!", image: null, source: "telegram", imageStorageId: null }).pipe(
        Effect.provide(Layer.mergeAll(llm.layer, web.layer, repo.layer)),
      ),
    );

    expect(result.failures).toEqual([]);
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]).toMatchObject({ score: 64, verdict: "possible", deadlineVerified: true });
    // Instagram links are never fetched; search results are.
    expect(web.log.fetches).not.toContain("https://instagram.com/p/abc");
    expect(web.log.fetches).toContain(OFFICIAL);
    expect(web.log.searches.length).toBeLessThanOrEqual(3);
    expect(web.log.fetches.length).toBeLessThanOrEqual(6);

    const draft = repo.saved[0]!.draft;
    expect(draft.facts.find((f) => f.label === "Funding")).toMatchObject({ verified: false, sourceUrl: null });
    expect(draft.officialUrl).toBe(OFFICIAL);
    expect(draft.assessment?.suggestedTrack).toBe("research");

    // The assessment prompt carries the profile but no sensitive placeholders.
    const assessCall = llm.calls.find((c) => c.request.system.includes("assess"))!;
    expect(JSON.stringify(assessCall.request.messages)).toContain("First Class BSc");
  });

  it("caps and flags a hard requirement that is not met", async () => {
    const llm = Llm.scripted({
      extract: [{ isOpportunity: true, candidates: [candidate] }, assessmentReply(90, true)],
      research: [researchReply],
    });
    const repo = memoryRepo();
    const result = await Effect.runPromise(
      runIntake({ text: "x", image: null, source: "web", imageStorageId: null }).pipe(
        Effect.provide(Layer.mergeAll(llm.layer, webFixtures().layer, repo.layer)),
      ),
    );
    expect(result.cards[0]).toMatchObject({ score: 30, verdict: "ineligible" });
  });

  it("saves an unscored opportunity when research fails", async () => {
    const llm = Llm.scripted({ extract: [{ isOpportunity: true, candidates: [candidate] }], research: [] });
    const repo = memoryRepo();
    const result = await Effect.runPromise(
      runIntake({ text: "x", image: null, source: "web", imageStorageId: null }).pipe(
        Effect.provide(Layer.mergeAll(llm.layer, webFixtures().layer, repo.layer)),
      ),
    );
    expect(result.failures).toHaveLength(1);
    expect(result.cards[0]).toMatchObject({ score: null });
    expect(repo.saved[0]!.draft.assessment).toBeNull();
    // Noted for a retry, with what research needs and which providers were tried.
    expect(repo.researchFailures).toHaveLength(1);
    expect(repo.researchFailures[0]).toMatchObject({
      opportunityId: "opp1",
      candidate: { title: "MSc Artificial Intelligence" },
      intake: { source: "web", text: "x" },
      telegramChatId: null,
    });
  });

  it("a retry researches again and updates the opportunity it was saved as", async () => {
    const repo = memoryRepo();
    const failing = Llm.scripted({ extract: [{ isOpportunity: true, candidates: [candidate] }], research: [] });
    await Effect.runPromise(
      runIntake({ text: "x", image: null, source: "telegram", imageStorageId: null, telegramChatId: 42 }).pipe(
        Effect.provide(Layer.mergeAll(failing.layer, webFixtures().layer, repo.layer)),
      ),
    );
    expect(repo.researchFailures[0]!.telegramChatId).toBe(42);

    // Research now names it differently, so its dedupe key changes; it must still land on opp1.
    const working = Llm.scripted({
      research: [{ ...researchReply, title: "MSc in Artificial Intelligence (2027 entry)" }],
      extract: [assessmentReply(70)],
    });
    const card = await Effect.runPromise(
      researchAgain(
        candidate as never,
        { text: "x", image: null, source: "telegram", imageStorageId: null },
        "opp1" as never,
      ).pipe(Effect.provide(Layer.mergeAll(working.layer, webFixtures().layer, repo.layer))),
    );
    expect(card).toMatchObject({ id: "opp1", score: 70 });
    expect(repo.saved).toHaveLength(1);
    expect(repo.saved[0]!.draft.assessment?.score).toBe(70);
  });

  it("returns nothing for messages that are not opportunities", async () => {
    const llm = Llm.scripted({ extract: [{ isOpportunity: false, candidates: [] }] });
    const result = await Effect.runPromise(
      runIntake({ text: "hello", image: null, source: "web", imageStorageId: null }).pipe(
        Effect.provide(Layer.mergeAll(llm.layer, webFixtures().layer, memoryRepo().layer)),
      ),
    );
    expect(result.cards).toEqual([]);
  });

  it("dedupes the same opportunity sent twice", async () => {
    const llm = Llm.scripted({
      extract: [
        { isOpportunity: true, candidates: [candidate] },
        assessmentReply(60),
        { isOpportunity: true, candidates: [candidate] },
        assessmentReply(61),
      ],
      research: [researchReply, researchReply],
    });
    const repo = memoryRepo();
    const layer = Layer.mergeAll(llm.layer, webFixtures().layer, repo.layer);
    const input = { text: "x", image: null, source: "web" as const, imageStorageId: null };
    await Effect.runPromise(runIntake(input).pipe(Effect.provide(layer)));
    await Effect.runPromise(runIntake(input).pipe(Effect.provide(layer)));
    expect(repo.saved).toHaveLength(1);
    expect(repo.saved[0]!.draft.assessment?.score).toBe(61);
  });
});

describe("already seen", () => {
  const known: SeenCard = {
    id: "opp9",
    title: candidate.title,
    organization: candidate.organization,
    summary: "You applied on 3 Mar 2026.",
    settled: true,
  };
  const input = { text: "Funded MSc AI at Edinburgh!", image: null, source: "telegram" as const, imageStorageId: null };

  it("reports a saved, decided-on opportunity instead of researching it again", async () => {
    const llm = Llm.scripted({ extract: [{ isOpportunity: true, candidates: [candidate] }] });
    const web = webFixtures();
    const repo = memoryRepo(undefined, [known]);
    const result = await Effect.runPromise(
      runIntake(input).pipe(Effect.provide(Layer.mergeAll(llm.layer, web.layer, repo.layer))),
    );
    expect(result.seen).toEqual([known]);
    expect(result.cards).toEqual([]);
    // The post is kept under the opportunity's "What started this".
    expect(repo.attached).toEqual([{ ids: ["opp9"], text: "Funded MSc AI at Edinburgh!" }]);
    expect(web.log.searches).toEqual([]);
    expect(llm.calls).toHaveLength(1);
  });

  it("researches it anyway when asked to research again", async () => {
    const llm = Llm.scripted({
      extract: [{ isOpportunity: true, candidates: [candidate] }, assessmentReply(70)],
      research: [researchReply],
    });
    const repo = memoryRepo(undefined, [known]);
    const result = await Effect.runPromise(
      runIntake({ ...input, forceResearch: true }).pipe(
        Effect.provide(Layer.mergeAll(llm.layer, webFixtures().layer, repo.layer)),
      ),
    );
    expect(result.seen).toEqual([]);
    expect(result.cards).toHaveLength(1);
  });
});

describe("research again", () => {
  const input = {
    text: "MSc Artificial Intelligence — University of Edinburgh",
    image: null,
    source: "telegram" as const,
    imageStorageId: null,
    forceResearch: true,
    targetId: "opp1" as Id<"opportunities">,
  };

  it("updates the opportunity it was pressed on", async () => {
    const llm = Llm.scripted({
      extract: [{ isOpportunity: true, candidates: [candidate] }, assessmentReply(70)],
      research: [researchReply],
    });
    const repo = memoryRepo();
    repo.saved.push({ id: "opp1" as Id<"opportunities">, draft: { title: "Old" } as OpportunityDraft });
    const result = await Effect.runPromise(
      runIntake(input).pipe(Effect.provide(Layer.mergeAll(llm.layer, webFixtures().layer, repo.layer))),
    );
    expect(result.cards.map((c) => c.id)).toEqual(["opp1"]);
    expect(repo.saved).toHaveLength(1);
  });

  it("leaves it as it was when research fails, and says so instead of promising a retry", async () => {
    const llm = Llm.scripted({ extract: [{ isOpportunity: true, candidates: [candidate] }] });
    const repo = memoryRepo();
    const result = await Effect.runPromise(
      runIntake(input).pipe(Effect.provide(Layer.mergeAll(llm.layer, Web.fixtures({}).layer, repo.layer))),
    );
    expect(result.cards).toEqual([]);
    expect(result.failures).toEqual([]);
    expect(result.refreshFailures).toHaveLength(1);
    expect(repo.saved).toEqual([]);
  });

  it("a failed refresh of an already scored opportunity isn't reported as queued for retry", async () => {
    const llm = Llm.scripted({ extract: [{ isOpportunity: true, candidates: [candidate] }] });
    const repo = memoryRepo(undefined, [], false);
    const result = await Effect.runPromise(
      runIntake({ text: "x", image: null, source: "web", imageStorageId: null }).pipe(
        Effect.provide(Layer.mergeAll(llm.layer, Web.fixtures({}).layer, repo.layer)),
      ),
    );
    expect(result.failures).toEqual([]);
    expect(result.refreshFailures).toHaveLength(1);
  });
});

describe("screenshots", () => {
  const screenshot = { base64: "iVBORw0KGgo=", mimeType: "image/png" };

  it("uses the vision chain, merges repeated candidates and lists what it skipped", async () => {
    const many = Array.from({ length: MAX_CANDIDATES + 2 }, (_, i) => ({
      ...candidate,
      title: `Scholarship ${i}`,
      urls: [],
    }));
    const duplicate = { ...candidate, title: "Scholarship  0", urls: ["https://example.org/s0"] };
    const llm = Llm.scripted({
      vision: [{ isOpportunity: true, candidates: [...many, duplicate] }],
      // Research fails for all, so each is saved unscored; enough to count them.
      research: [],
    });
    const repo = memoryRepo();
    const result = await Effect.runPromise(
      runIntake({ text: "", image: screenshot, source: "telegram", imageStorageId: null }).pipe(
        Effect.provide(Layer.mergeAll(llm.layer, webFixtures().layer, repo.layer)),
      ),
    );
    expect(llm.calls[0]!.task).toBe("vision");
    expect(result.cards).toHaveLength(MAX_CANDIDATES);
    expect(result.skipped.map((c) => c.title)).toEqual([
      `Scholarship ${MAX_CANDIDATES}`,
      `Scholarship ${MAX_CANDIDATES + 1}`,
    ]);
    expect(repo.saved.map((s) => s.draft.title)).not.toContain("Scholarship  0");
  });

  it("reports one card when two candidates resolve to the same opportunity", async () => {
    const llm = Llm.scripted({
      extract: [
        { isOpportunity: true, candidates: [candidate, { ...candidate, title: "Edinburgh AI MSc" }] },
        assessmentReply(60),
        assessmentReply(60),
      ],
      research: [researchReply, researchReply],
    });
    const result = await Effect.runPromise(
      runIntake({ text: "x", image: null, source: "web", imageStorageId: null }).pipe(
        Effect.provide(Layer.mergeAll(llm.layer, webFixtures().layer, memoryRepo().layer)),
      ),
    );
    expect(result.cards).toHaveLength(1);
  });
});

describe("bare links", () => {
  it("reads a linked page before extraction so the model sees its content", async () => {
    const llm = Llm.scripted({ extract: [{ isOpportunity: false, candidates: [] }] });
    await Effect.runPromise(
      runIntake({ text: OFFICIAL, image: null, source: "telegram", imageStorageId: null }).pipe(
        Effect.provide(Layer.mergeAll(llm.layer, webFixtures().layer, memoryRepo().layer)),
      ),
    );
    expect(JSON.stringify(llm.calls[0]!.request.messages)).toContain("Deadline 1 March 2027");
  });
});

describe("dedupeCandidates", () => {
  it("merges by name or first link and pools URLs", () => {
    const a = { title: "The Chevening Scholarship", organization: "FCDO", urls: ["https://chevening.org/"] };
    const b = { title: "Chevening scholarship", organization: "fcdo", urls: ["https://x.com/post"] };
    const c = { title: "Other", organization: "", urls: ["https://www.chevening.org"] };
    expect(dedupeCandidates([a, b, c])).toEqual([{ ...a, urls: ["https://chevening.org/", "https://x.com/post"] }]);
  });
});

describe("processIntakeRun", () => {
  const run = {
    _id: "run1",
    _creationTime: 0,
    kind: "intake",
    status: "running",
    source: "telegram",
    input: { text: "post", imageStorageId: null, telegramFileId: null },
    telegramChatId: 42,
    opportunityIds: [],
    error: null,
    startedAt: 0,
    finishedAt: null,
  } as never;

  const io = (finished: Array<unknown>, batches: Array<Array<string>> = []): RunIo => ({
    siteUrl: "https://app.example",
    storeImage: () => Effect.succeed("st1" as Id<"_storage">),
    readImage: () => Effect.succeed({ base64: "", mimeType: "image/png" }),
    finish: (result) => Effect.sync(() => void finished.push(result)),
    scheduleNextBatch: (candidates) => Effect.sync(() => void batches.push(candidates.map((c) => c.title))),
  });

  const many = Array.from({ length: MAX_CANDIDATES + 2 }, (_, i) => ({
    ...candidate,
    title: `Scholarship ${i}`,
    urls: [],
  }));

  it("queues what a long post had beyond the limit as the next batch, instead of asking to resend", async () => {
    const notifier = Notifier.recording();
    const batches: Array<Array<string>> = [];
    // Research fails for all (nothing scripted), so each is saved unscored; enough to count them.
    const llm = Llm.scripted({ extract: [{ isOpportunity: true, candidates: many }] });
    await Effect.runPromise(
      processIntakeRun(run, io([], batches)).pipe(
        Effect.provide(Layer.mergeAll(notifier.layer, llm.layer, Web.fixtures({}).layer, memoryRepo().layer)),
      ),
    );
    expect(batches).toEqual([[`Scholarship ${MAX_CANDIDATES}`, `Scholarship ${MAX_CANDIDATES + 1}`]]);
    const last = notifier.sent.at(-1)!.message.text;
    expect(last).toContain("I'll research these next");
    expect(last).not.toContain("Send these separately");
  });

  it("researches a queued batch without reading the post again", async () => {
    const notifier = Notifier.recording();
    const llm = Llm.scripted({});
    const batchRun = {
      ...(run as object),
      input: { text: "post", imageStorageId: null, telegramFileId: null, candidates: many.slice(0, 2) },
    } as never;
    const finished: Array<{ opportunityIds: Array<string> }> = [];
    await Effect.runPromise(
      processIntakeRun(batchRun, io(finished as Array<unknown>)).pipe(
        Effect.provide(Layer.mergeAll(notifier.layer, llm.layer, Web.fixtures({}).layer, memoryRepo().layer)),
      ),
    );
    expect(notifier.sent[0]!.message.text).toBe("⏳ Researching the next 2 from your earlier post.");
    expect(llm.calls.filter((c) => c.task === "extract" || c.task === "vision")).toEqual([]);
    expect(finished[0]!.opportunityIds).toHaveLength(2);
  });

  it("says it started, then sends results", async () => {
    const notifier = Notifier.recording();
    const finished: Array<unknown> = [];
    const llm = Llm.scripted({
      extract: [{ isOpportunity: true, candidates: [candidate] }, assessmentReply(70)],
      research: [researchReply],
    });
    await Effect.runPromise(
      processIntakeRun(run, io(finished)).pipe(
        Effect.provide(Layer.mergeAll(notifier.layer, llm.layer, webFixtures().layer, memoryRepo().layer)),
      ),
    );
    expect(notifier.sent[0]!.message).toEqual(STARTED_MESSAGE);
    expect(notifier.sent[1]!.message.text).toContain("MSc Artificial Intelligence");
    // The web link and the actions sit below the card, after a blank line.
    expect(notifier.sent[1]!.message.text).toContain(
      '\n\n<a href="https://app.example/opportunities/opp1">[Open]</a> · <a href="https://app.example/opportunities/opp1?do=prepare">[Prepare]</a> · <a href="https://app.example/opportunities/opp1?do=later">[Save for later]</a>',
    );
    expect(notifier.sent[1]!.message.buttons.flat().map((b) => b.callback_data)).toContain("later:opp1");
    expect(finished).toEqual([{ status: "done", opportunityIds: ["opp1"], error: null }]);
  });

  it("refuses oversized uploads with a readable message", async () => {
    const notifier = Notifier.recording();
    const finished: Array<unknown> = [];
    const big: RunIo = {
      ...io(finished),
      readImage: () => Effect.succeed({ base64: "A".repeat(21 * 1024 * 1024), mimeType: "image/png" }),
    };
    const withUpload = {
      ...(run as object),
      input: { text: "", imageStorageId: "st9", telegramFileId: null },
    } as never;
    await Effect.runPromise(
      processIntakeRun(withUpload, big).pipe(
        Effect.provide(Layer.mergeAll(notifier.layer, Llm.scripted({}).layer, webFixtures().layer, memoryRepo().layer)),
      ),
    ).catch(() => undefined);
    expect(notifier.sent.at(-1)!.message.text).toContain("over 15 MB");
    // Retrying can't fix an oversized image, so no retry is queued or offered.
    expect(finished.at(-1)).toMatchObject({ status: "failed", permanent: true });
    expect(notifier.sent.at(-1)!.message.buttons).toEqual([]);
  });

  it("reports a failure to the user and marks the run failed", async () => {
    const notifier = Notifier.recording();
    const finished: Array<{ status: string }> = [];
    const llm = Llm.scripted({ extract: [] });
    await Effect.runPromise(
      processIntakeRun(run, io(finished)).pipe(
        Effect.provide(Layer.mergeAll(notifier.layer, llm.layer, webFixtures().layer, memoryRepo().layer)),
      ),
    ).catch(() => undefined);
    expect(notifier.sent.at(-1)!.message.text).toMatch(/^❌ Failed/);
    expect(notifier.sent.at(-1)!.message.buttons.flat()[0]).toMatchObject({ callback_data: "rt:all" });
    expect(finished.at(-1)).toMatchObject({ status: "failed", permanent: false });
  });
});

describe("runChain", () => {
  it("falls through rate-limited entries, cools them down and counts usage", async () => {
    const store = Store.memory();
    const rateLimited = new ProviderCallError({
      key: "a",
      message: "429",
      cause: Object.assign(new Error("Too Many Requests"), { status: 429 }),
    });
    const value = await Effect.runPromise(
      runChain("test", [
        { key: "none", available: false, run: Effect.succeed("never") },
        { key: "a", available: true, run: Effect.fail(rateLimited) },
        { key: "b", available: true, run: Effect.succeed("ok") },
      ]).pipe(Effect.provide(store.layer)),
    );
    expect(value).toBe("ok");
    expect(store.cooldowns.has("a")).toBe(true);
    expect(store.usage).toEqual([
      { key: "a", ok: false, error: expect.stringContaining("Too Many Requests") },
      { key: "b", ok: true, error: null },
    ]);
  });

  it("skips entries on cooldown and reports every attempt when all fail", async () => {
    const store = Store.memory();
    store.cooldowns.set("a", Date.now() + 60_000);
    const exit = await Effect.runPromiseExit(
      runChain("test", [
        { key: "a", available: true, run: Effect.succeed("x") },
        { key: "b", available: true, run: Effect.succeed(""), reject: (v: string) => (v ? null : "empty") },
      ]).pipe(Effect.provide(store.layer)),
    );
    expect(exit._tag).toBe("Failure");
    expect(String(exit)).toContain("cooling down");
    expect(String(exit)).toContain("empty");
  });
});
