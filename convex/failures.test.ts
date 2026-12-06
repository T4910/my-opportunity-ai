import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./lib/crypto";
import { MAX_TRIES, RETRY_DELAYS_MS } from "./model/failures";

const modules = import.meta.glob(["./**/*.ts", "./**/*.js", "!./**/*.test.ts"]);
type T = ReturnType<typeof convexTest>;

// Scheduled work (the retries themselves) is queued but not run: these tests check what gets queued.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function withSession(t: T) {
  const token = "a".repeat(43);
  const tokenHash = await sha256Hex(token);
  await t.run((ctx) => ctx.db.insert("sessions", { tokenHash, expiresAt: Date.now() + 60_000 }));
  return token;
}

const draft = {
  title: "MSc AI",
  organization: "Edinburgh",
  kind: "masters" as const,
  summary: "",
  location: "",
  officialUrl: null,
  deadline: null,
  deadlineText: "",
  deadlineVerified: false,
  cycleYear: null,
  funding: "",
  facts: [],
  requiredDocuments: [],
  applyMethod: { type: "unknown" as const, email: null, url: null },
  assessment: null,
  sources: [],
  unverifiedFields: [],
  dedupeKey: "msc ai|edinburgh|?",
  intake: { source: "telegram" as const, text: "Funded MSc AI", imageStorageId: null },
  statusChangedAt: 1,
};
const candidate = {
  title: "MSc AI",
  organization: "Edinburgh",
  kind: "masters" as const,
  urls: [],
  applyEmail: null,
  deadlineText: "",
  deadlineIso: null,
  notes: "",
};
const assessment = {
  score: 70,
  verdict: "possible" as const,
  reasons: [],
  requirements: [],
  referral: "no" as const,
  suggestedTrack: null,
  assessedAt: 1,
};

const failures = (t: T) => t.run((ctx) => ctx.db.query("failures").collect());

async function intakeRun(t: T): Promise<Id<"runs">> {
  return t.run((ctx) =>
    ctx.db.insert("runs", {
      kind: "intake",
      status: "running",
      source: "telegram",
      input: { text: "Funded MSc AI at Edinburgh", imageStorageId: null, telegramFileId: null },
      telegramChatId: 42,
      opportunityIds: [],
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
    }),
  );
}

describe("failed runs", () => {
  it("are recorded once per run, retried later each time, and closed when the run works", async () => {
    const t = convexTest(schema, modules);
    const runId = await intakeRun(t);
    const fail = () =>
      t.mutation(internal.runs.finish, {
        runId,
        status: "failed",
        opportunityIds: [],
        error: "No extract model provider succeeded",
        attempts: [{ key: "llm:groq:x", outcome: "unknown 500" }],
      });

    const before = Date.now();
    await fail();
    let [f] = await failures(t);
    expect(f).toMatchObject({ task: "intake", status: "waiting", tries: 1, runId, telegramChatId: 42 });
    expect(f!.label).toContain("Funded MSc AI");
    expect(f!.nextRetryAt! - before).toBeGreaterThanOrEqual(RETRY_DELAYS_MS[0]!);

    await fail();
    [f] = await failures(t);
    expect((await failures(t)).length).toBe(1);
    expect(f).toMatchObject({ tries: 2 });
    expect(f!.nextRetryAt! - Date.now()).toBeGreaterThan(RETRY_DELAYS_MS[0]!);

    // Due now: the cron requeues the same run.
    await t.run((ctx) => ctx.db.patch(f!._id, { nextRetryAt: Date.now() - 1 }));
    expect(await t.mutation(internal.failures.retryDue, {})).toBe(1);
    expect((await failures(t))[0]!.status).toBe("retrying");
    expect(await t.run((ctx) => ctx.db.get(runId))).toMatchObject({ status: "queued", error: null });
    // Stamped, or closeStale would measure an old run from its creation and close it before the worker starts.
    expect((await t.run((ctx) => ctx.db.get(runId)))!.startedAt).toBeGreaterThanOrEqual(f!.lastTriedAt);

    await t.mutation(internal.runs.finish, { runId, status: "done", opportunityIds: [], error: null });
    expect((await failures(t))[0]).toMatchObject({ status: "resolved" });
  });

  it("wait for the first provider to recover when every provider tried is cooling down", async () => {
    const t = convexTest(schema, modules);
    const runId = await intakeRun(t);
    const quotaReset = Date.now() + 8 * 60 * 60 * 1000;
    await t.run(async (ctx) => {
      await ctx.db.insert("cooldowns", { key: "llm:gemini:a", until: quotaReset, reason: "dailyQuota" });
      await ctx.db.insert("cooldowns", { key: "llm:groq:b", until: quotaReset + 1000, reason: "rateLimit" });
    });
    await t.mutation(internal.runs.finish, {
      runId,
      status: "failed",
      opportunityIds: [],
      error: "No vision model provider succeeded",
      attempts: [
        { key: "llm:gemini:a", outcome: "cooling down" },
        { key: "llm:groq:b", outcome: "rateLimit 429" },
        { key: "llm:openai:c", outcome: "not configured" },
      ],
    });
    expect((await failures(t))[0]!.nextRetryAt).toBe(quotaReset + 60_000);
  });

  it("gives up after the last try and logs every failure", async () => {
    const t = convexTest(schema, modules);
    const runId = await intakeRun(t);
    for (let i = 0; i < MAX_TRIES; i++) {
      await t.mutation(internal.runs.finish, { runId, status: "failed", opportunityIds: [], error: `boom ${i}` });
    }
    expect((await failures(t))[0]).toMatchObject({ status: "gaveUp", tries: MAX_TRIES, nextRetryAt: null });
    const log = await t.run((ctx) => ctx.db.query("errorLog").collect());
    expect(log).toHaveLength(MAX_TRIES);
    expect(log.at(-1)).toMatchObject({ scope: "task:intake", kind: "gave up", message: `boom ${MAX_TRIES - 1}` });
  });

  it("are logged but not retried when retrying can't help", async () => {
    const t = convexTest(schema, modules);
    const runId = await intakeRun(t);
    await t.mutation(internal.runs.finish, {
      runId,
      status: "failed",
      opportunityIds: [],
      error: "That image is over 15 MB",
      permanent: true,
    });
    expect(await failures(t)).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.query("errorLog").collect())).toHaveLength(1);
  });
});

describe("failed research", () => {
  it("is retried for the same opportunity and closed once it is scored", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const id = await t.mutation(internal.opportunities.saveFromPipeline, { draft });
    await t.mutation(internal.failures.recordResearch, {
      opportunityId: id,
      candidate,
      intake: draft.intake,
      telegramChatId: 42,
      error: "No research model provider succeeded",
      attempts: [],
    });
    const open = await t.query(api.failures.forOpportunity, { sessionToken, id });
    expect(open).toMatchObject({ task: "research", status: "waiting", label: "Research: MSc AI" });

    expect(await t.mutation(api.failures.retryNow, { sessionToken, id: open!._id })).toBe(1);
    expect((await failures(t))[0]!.status).toBe("retrying");

    // The retry saves into this opportunity even though research renamed it.
    const saved = await t.mutation(internal.opportunities.saveFromPipeline, {
      draft: { ...draft, title: "MSc in AI (2027)", dedupeKey: "other", assessment },
      targetId: id,
    });
    expect(saved).toBe(id);
    expect(await t.query(api.failures.forOpportunity, { sessionToken, id })).toBeNull();
    expect((await failures(t))[0]!.status).toBe("resolved");
  });

  it("is not recorded for an opportunity that is already scored", async () => {
    const t = convexTest(schema, modules);
    const id = await t.mutation(internal.opportunities.saveFromPipeline, { draft: { ...draft, assessment } });
    await t.mutation(internal.failures.recordResearch, {
      opportunityId: id,
      candidate,
      intake: draft.intake,
      telegramChatId: null,
      error: "x",
      attempts: [],
    });
    expect(await failures(t)).toHaveLength(0);
  });

  it("is queued for opportunities saved unscored before failures were recorded", async () => {
    const t = convexTest(schema, modules);
    const id = await t.mutation(internal.opportunities.saveFromPipeline, {
      draft: { ...draft, officialUrl: "https://ed.ac.uk/msc-ai" },
    });
    await t.mutation(internal.opportunities.saveFromPipeline, { draft: { ...draft, dedupeKey: "b", assessment } });
    expect(await t.mutation(internal.failures.backfillUnresearched, {})).toBe(1);
    expect(await t.mutation(internal.failures.backfillUnresearched, {})).toBe(0);
    expect((await failures(t))[0]).toMatchObject({
      opportunityId: id,
      research: { candidate: { title: "MSc AI", urls: ["https://ed.ac.uk/msc-ai"] } },
    });
  });
});

describe("the error log and manual controls", () => {
  it("logs failed provider calls with what they were for", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    await t.mutation(internal.providers.recordUsage, {
      key: "llm:groq:openai/gpt-oss-120b",
      ok: false,
      error: "413 Request too large",
      detail: { label: "research model", kind: "tooLarge", status: 413 },
    });
    await t.mutation(internal.providers.recordUsage, { key: "llm:groq:openai/gpt-oss-120b", ok: true, error: null });
    expect(await t.query(api.failures.recentLog, { sessionToken })).toEqual([
      expect.objectContaining({ scope: "llm:groq:openai/gpt-oss-120b", kind: "tooLarge", status: 413 }),
    ]);
  });

  it("lists, retries all and dismisses", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const runA = await intakeRun(t);
    const runB = await intakeRun(t);
    for (const runId of [runA, runB])
      await t.mutation(internal.runs.finish, { runId, status: "failed", opportunityIds: [], error: "x" });
    const { open } = await t.query(api.failures.list, { sessionToken });
    expect(open).toHaveLength(2);

    await t.mutation(api.failures.dismiss, { sessionToken, id: open[0]!._id });
    expect(await t.mutation(internal.failures.retryFromTelegram, { id: null })).toBe(1);
    const after = await t.query(api.failures.list, { sessionToken });
    expect(after.open.map((f) => f.status)).toEqual(["retrying"]);
    expect(after.closed.map((f) => f.status)).toEqual(["dismissed"]);
    // A bad id from a Telegram button is ignored.
    expect(await t.mutation(internal.failures.retryFromTelegram, { id: "nonsense" })).toBe(0);
  });

  it("adds the recommended fallbacks to saved chains", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) =>
      ctx.db.insert("providerChains", {
        task: "extract",
        entries: [
          { provider: "groq", model: "openai/gpt-oss-120b" },
          { provider: "openrouter", model: "google/gemma-4-31b-it:free" },
        ],
      }),
    );
    const changed = await t.mutation(internal.providers.applyRecommendedFallbacks, {});
    expect(changed).toEqual([
      {
        task: "extract",
        entries: [
          "llm:groq:openai/gpt-oss-120b",
          "llm:openrouter:deepseek/deepseek-v4-flash",
          "llm:openrouter:qwen/qwen4-35b-a3b",
        ],
      },
    ]);
    expect(await t.mutation(internal.providers.applyRecommendedFallbacks, {})).toEqual([]);
  });
});
