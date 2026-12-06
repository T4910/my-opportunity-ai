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

    const byLink = (
      await t.query(internal.opportunities.seenFor, {
        candidates: [
          { title: "Chevening", organization: "", urls: ["https://chevening.org/scholarships/"], deadlineIso: null },
        ],
      })
    )[0];
    expect(byLink).toMatchObject({ id, summary: "You applied on 3 Mar 2026.", settled: true });
    expect(
      (
        await t.query(internal.opportunities.seenFor, {
          candidates: [{ title: "Chevening Scholarship", organization: "", urls: [], deadlineIso: null }],
        })
      )[0],
    ).toMatchObject({ id });

    const found = await t.query(internal.opportunities.lookup, { query: "chevening" });
    expect(found.map((f) => f.summary)).toEqual(["You applied on 3 Mar 2026."]);
    expect(await t.query(internal.opportunities.lookup, { query: "fulbright" })).toEqual([]);
  });

  it("researches an undecided opportunity again once its check is old", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) => ctx.db.insert("opportunities", opportunity("assessed", Date.now() - 40 * 86_400_000)));
    expect(
      (
        await t.query(internal.opportunities.seenFor, {
          candidates: [{ title: "Chevening Scholarship", organization: "", urls: [], deadlineIso: null }],
        })
      )[0],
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
        targetId: id,
        text: "Chevening Scholarship — UK Government\nhttps://www.chevening.org/scholarships",
      },
    });
  });
});

describe("saving a new round", () => {
  it("keeps next year's round on the same page apart from the one you applied to", async () => {
    const t = convexTest(schema, modules);
    const old = await t.run((ctx) => ctx.db.insert("opportunities", opportunity("applied", Date.now())));
    const {
      status: _s,
      outcome: _o,
      appliedAt: _a,
      draft: _d,
      applySheet: _as,
      prefilledFormUrl: _p,
      gmailDraftId: _g,
      followUpSentAt: _f,
      ...draft
    } = opportunity("assessed", Date.now());
    const next = { ...draft, cycleYear: 2028, dedupeKey: "chevening scholarship|uk government|2028" };
    // Also when "Research again" was pressed on the old round.
    const id = await t.mutation(internal.opportunities.saveFromPipeline, { draft: next, targetId: old });
    expect(id).not.toBe(old);
    const rows = await t.run((ctx) => ctx.db.query("opportunities").collect());
    expect(rows.map((r) => [r.cycleYear, r.status])).toEqual([
      [2027, "applied"],
      [2028, "assessed"],
    ]);
  });
});

describe("a repeat post", () => {
  it("is kept under the opportunity's “What started this”", async () => {
    const t = convexTest(schema, modules);
    const id = await t.run((ctx) => ctx.db.insert("opportunities", opportunity("applied", Date.now())));
    await t.mutation(internal.opportunities.attachIntake, {
      ids: [id],
      intake: { source: "telegram", text: "Chevening again!", imageStorageId: null, receivedAt: 5 },
    });
    const o = await t.run((ctx) => ctx.db.get(id));
    expect(o?.intake.text).toBe("Chevening again!");
    expect(o?.earlierIntakes?.map((i) => i.text)).toEqual([
      "Chevening is open! https://www.chevening.org/scholarships",
    ]);
  });
});
