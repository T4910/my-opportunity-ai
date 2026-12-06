import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { sha256Hex } from "./lib/crypto";
import type { Review } from "./model/review";

const modules = import.meta.glob(["./**/*.ts", "./**/*.js", "!./**/*.test.ts"]);
type T = ReturnType<typeof convexTest>;

// Scheduled work (the reviews themselves) is queued but not run: these tests check what gets queued and saved.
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

const draft = (n: number) => ({
  title: `Scholarship ${n}`,
  organization: "Uni",
  kind: "scholarship" as const,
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
  assessment: {
    score: 50,
    verdict: "possible" as const,
    reasons: [],
    requirements: [
      { text: "IELTS 7.0", kind: "hard" as const, status: "unknown" as const, note: "" },
      { text: "First Class", kind: "hard" as const, status: "met" as const, note: "" },
    ],
    referral: "no" as const,
    suggestedTrack: null,
    assessedAt: 1,
  },
  sources: [],
  unverifiedFields: [],
  dedupeKey: `s${n}|uni|?`,
  intake: { source: "telegram" as const, text: "", imageStorageId: null },
  statusChangedAt: 1,
});

const review = (over: Partial<Review> = {}): Review => ({
  readiness: "close",
  chance: 55,
  summary: "Needs IELTS.",
  todos: [{ text: "IELTS 7.0+", detail: "Book it.", priority: "high" }],
  nextDeadline: null,
  costs: {
    summary: "£80",
    applicationFee: "£80",
    otherFees: "",
    waiver: "",
    waiverApplies: "unknown",
    sourceUrl: null,
    verified: false,
  },
  sources: [],
  reviewedAt: Date.now(),
  ...over,
});

async function saved(t: T, n: number, status: "later" | "preparing" | "assessed" = "later") {
  const id = await t.mutation(internal.opportunities.saveFromPipeline, { draft: draft(n) });
  if (status !== "assessed") await t.mutation(internal.opportunities.setStatusInternal, { id, status });
  return id;
}

const scheduledReviews = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.startsWith("reviewWorker")),
  );

describe("save for later", () => {
  it("is a status the web and Telegram can set, and re-research keeps it", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const id = await saved(t, 1, "assessed");
    await t.mutation(api.opportunities.setStatus, { sessionToken, id, status: "later" });
    expect((await t.run((ctx) => ctx.db.get(id)))!.status).toBe("later");
    await t.mutation(internal.opportunities.saveFromPipeline, { draft: draft(1) });
    expect((await t.run((ctx) => ctx.db.get(id)))!.status).toBe("later");
  });
});

describe("reviews", () => {
  it("start once from the web, and a failed one is retried by the failures cron", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const id = await saved(t, 1);
    expect(await t.mutation(api.reviews.reviewNow, { sessionToken, id })).toBe(true);
    // Already running: not started twice.
    expect(await t.mutation(api.reviews.reviewNow, { sessionToken, id })).toBe(false);
    expect(await scheduledReviews(t)).toHaveLength(1);
    expect(await t.query(api.reviews.status, { sessionToken, id })).toMatchObject({ reviewing: true, failure: null });

    await t.mutation(internal.reviews.fail, {
      id,
      error: "No research model provider succeeded",
      attempts: [],
      telegramChatId: null,
    });
    const status = await t.query(api.reviews.status, { sessionToken, id });
    expect(status).toMatchObject({ reviewing: false, failure: { status: "waiting" } });
    const [failure] = await t.run((ctx) => ctx.db.query("failures").collect());
    expect(failure).toMatchObject({ task: "review", label: "Review: Scholarship 1", opportunityId: id });

    // Due: the retry cron starts the review again.
    await t.run((ctx) => ctx.db.patch(failure!._id, { nextRetryAt: Date.now() - 1 }));
    expect(await t.mutation(internal.failures.retryDue, {})).toBe(1);
    expect(await scheduledReviews(t)).toHaveLength(2);

    // It worked: the review is saved and the failure closed.
    const result = await t.mutation(internal.reviews.save, { id, review: review() });
    expect(result).toMatchObject({ title: "Scholarship 1", news: [] });
    expect((await t.run((ctx) => ctx.db.get(failure!._id)))!.status).toBe("resolved");
    expect(await t.query(api.reviews.status, { sessionToken, id })).toMatchObject({ reviewing: false, failure: null });
  });

  it("a retry is dropped once the opportunity is no longer saved for later or preparing", async () => {
    const t = convexTest(schema, modules);
    const id = await saved(t, 1);
    await t.mutation(internal.reviews.fail, { id, error: "boom", attempts: [], telegramChatId: null });
    await t.mutation(internal.opportunities.setStatusInternal, { id, status: "applied" });
    const [failure] = await t.run((ctx) => ctx.db.query("failures").collect());
    await t.run((ctx) => ctx.db.patch(failure!._id, { nextRetryAt: Date.now() - 1 }));
    expect(await t.mutation(internal.failures.retryDue, {})).toBe(0);
    expect((await t.run((ctx) => ctx.db.get(failure!._id)))!.status).toBe("resolved");
  });

  it("the daily sweep reviews a few tracked opportunities, never-reviewed first", async () => {
    const t = convexTest(schema, modules);
    const reviewed = await saved(t, 1);
    await t.mutation(internal.reviews.save, { id: reviewed, review: review() });
    const ids: Array<Id<"opportunities">> = [];
    for (const n of [2, 3, 4, 5]) ids.push(await saved(t, n, n === 5 ? "preparing" : "later"));
    await saved(t, 6, "assessed");
    expect(await t.mutation(internal.reviews.sweep, {})).toBe(3);
    const queued = (await scheduledReviews(t)).map((f) => (f.args[0] as { opportunityId: string }).opportunityId);
    expect(queued).toHaveLength(3);
    expect(queued).not.toContain(reviewed);
    // Running now, so a second sweep starts only the one left.
    expect(await t.mutation(internal.reviews.sweep, {})).toBe(1);
  });
});

describe("the tracker table", () => {
  it("lists saved and preparing opportunities with the owner's edits over the reviewer's", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const id = await saved(t, 1);
    await saved(t, 2, "assessed");
    await t.mutation(internal.reviews.save, { id, review: review() });
    const edit = (e: Parameters<typeof t.mutation<typeof api.reviews.editTracker>>[1]["edit"]) =>
      t.mutation(api.reviews.editTracker, { sessionToken, id, edit: e });
    await edit({ op: "addRequirement", text: "Passport" });
    await edit({ op: "setRequirementMet", text: "IELTS 7.0", met: true });
    await edit({ op: "removeTodo", text: "IELTS 7.0+" });
    await edit({ op: "addTodo", text: "Ask for a reference" });
    await edit({ op: "setCostNote", note: "Fee waived by email" });

    // A re-review suggests the removed to-do again; the owner's edits survive.
    await t.mutation(internal.reviews.save, { id, review: review({ readiness: "ready" }) });

    const rows = await t.query(api.reviews.table, { sessionToken });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.requirements.map((r) => [r.text, r.met])).toEqual([
      ["Passport", false],
      ["IELTS 7.0", true],
      ["First Class", true],
    ]);
    expect(rows[0]!.todos.map((x) => x.text)).toEqual(["Ask for a reference"]);
    expect(rows[0]!.cost).toMatchObject({ text: "Fee waived by email", own: true });
    expect(rows[0]!.review).toMatchObject({ readiness: "ready", chance: 55 });

    // And the reviewer is told what the owner removed.
    const context = await t.query(internal.reviews.context, { id });
    expect(context?.todosRemoved).toEqual(["IELTS 7.0+"]);
    expect(context?.todosAdded).toEqual(["Ask for a reference"]);
  });
});
