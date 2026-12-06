import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import schema from "./schema";
import { internal } from "./_generated/api";
import { dedupeKey } from "./model/text";

const modules = import.meta.glob(["./**/*.ts", "./**/*.js", "!./**/*.test.ts"]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const opportunity = (status: "applied" | "assessed", assessedAt: number) => ({
  title: "Chevening Scholarship",
  organization: "UK Government",
  kind: "scholarship" as const,
  summary: "",
  location: "",
  officialUrl: "https://www.chevening.org/scholarships",
  deadline: null,
  deadlineText: "",
  deadlineVerified: false,
  cycleYear: 2027,
  funding: "",
  facts: [],
  requiredDocuments: [],
  applyMethod: { type: "portal" as const, email: null, url: null },
  assessment: {
    score: 70,
    verdict: "possible" as const,
    reasons: [],
    requirements: [],
    referral: "no" as const,
    suggestedTrack: null,
    assessedAt,
  },
  sources: [],
  unverifiedFields: [],
  dedupeKey: dedupeKey({ title: "Chevening Scholarship", organization: "UK Government", cycleYear: 2027 }),
  intake: {
    source: "telegram" as const,
    text: "Chevening is open! https://www.chevening.org/scholarships",
    imageStorageId: null,
  },
  status,
  outcome: null,
  appliedAt: status === "applied" ? Date.UTC(2026, 2, 3, 12) : null,
  statusChangedAt: Date.now(),
  draft: null,
  applySheet: [],
  prefilledFormUrl: null,
  gmailDraftId: null,
  followUpSentAt: null,
});

describe("already seen", () => {
  it("finds an applied opportunity by link or name, and /find reports where it stands", async () => {
    const t = convexTest(schema, modules);
    const id = await t.run((ctx) => ctx.db.insert("opportunities", opportunity("applied", Date.now())));

    const byLink = await t.query(internal.opportunities.seenFor, {
      title: "Some post",
      organization: "",
      urls: ["https://chevening.org/scholarships/"],
    });
    expect(byLink).toMatchObject({ id, summary: "You applied on 3 Mar 2026.", settled: true });
    expect(
      await t.query(internal.opportunities.seenFor, { title: "Chevening Scholarship", organization: "", urls: [] }),
    ).toMatchObject({ id });

    const found = await t.query(internal.opportunities.lookup, { query: "chevening" });
    expect(found.map((f) => f.summary)).toEqual(["You applied on 3 Mar 2026."]);
    expect(await t.query(internal.opportunities.lookup, { query: "fulbright" })).toEqual([]);
  });

  it("researches an undecided opportunity again once its check is old", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) => ctx.db.insert("opportunities", opportunity("assessed", Date.now() - 40 * 86_400_000)));
    expect(
      await t.query(internal.opportunities.seenFor, { title: "Chevening Scholarship", organization: "", urls: [] }),
    ).toBeNull();
  });

  it("“Research again” queues an intake run that skips the seen check", async () => {
    const t = convexTest(schema, modules);
    const id = await t.run((ctx) => ctx.db.insert("opportunities", opportunity("applied", Date.now())));
    expect(await t.mutation(internal.opportunities.researchAgain, { id, telegramChatId: 42 })).toEqual({
      title: "Chevening Scholarship",
    });
    const runs = await t.run((ctx) => ctx.db.query("runs").collect());
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      telegramChatId: 42,
      input: {
        forceResearch: true,
        text: "Chevening Scholarship — UK Government\nhttps://www.chevening.org/scholarships",
      },
    });
  });
});
