import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import { sha256Hex } from "./lib/crypto";

const modules = import.meta.glob(["./**/*.ts", "./**/*.js", "!./**/*.test.ts"]);
type T = ReturnType<typeof convexTest>;

// The run itself is queued but not run: these tests check what gets queued and saved.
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

const draft = (n: number, verdict: "strong" | "possible" | "ineligible", deadline: number | null) => ({
  title: `Scholarship ${n}`,
  organization: "Uni",
  kind: "scholarship" as const,
  summary: "",
  location: "",
  officialUrl: null,
  deadline,
  deadlineText: "",
  deadlineVerified: false,
  cycleYear: null,
  funding: "",
  facts: [],
  requiredDocuments: [],
  applyMethod: { type: "unknown" as const, email: null, url: null },
  assessment: {
    score: 50,
    verdict,
    reasons: ["No IELTS"],
    requirements: [{ text: "IELTS 7.0", kind: "hard" as const, status: "unmet" as const, note: "" }],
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

const scheduled = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((f) => f.name.startsWith("checklistWorker")),
  );

const suggestion = (task: string, helps: Array<string>, doBy: number | null = null) => ({
  task,
  detail: "Why it helps.",
  kind: "exam" as const,
  priority: "high" as const,
  helps: helps as never,
  via: null,
  doBy,
  doByText: "",
});

describe("checklist", () => {
  it("runs once at a time, saves the reviewer's list and lets the owner tick, dismiss and add", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const later = Date.now() + 30 * 86_400_000;
    const a = await t.mutation(internal.opportunities.saveFromPipeline, { draft: draft(1, "possible", later) });
    const b = await t.mutation(internal.opportunities.saveFromPipeline, { draft: draft(2, "strong", null) });

    expect(await t.mutation(api.checklist.refresh, { sessionToken })).toBe(true);
    expect(await t.mutation(api.checklist.refresh, { sessionToken })).toBe(false);
    expect(await scheduled(t)).toHaveLength(1);
    expect(await t.query(api.checklist.list, { sessionToken })).toMatchObject({ running: true, open: [] });

    // What the worker reads: best chances first, unmet requirements included.
    const context = await t.query(internal.checklist.context, {});
    expect(context.opportunities.map((o) => o.id)).toEqual([b, a]);
    expect(context.opportunities[1]).toMatchObject({ unmet: ["IELTS 7.0"], deadline: later });

    await t.mutation(internal.checklist.save, {
      summary: "IELTS unlocks both.",
      items: [suggestion("Take IELTS", [a, b], later), suggestion("Get a CFA", [b])],
    });
    let list = await t.query(api.checklist.list, { sessionToken });
    expect(list).toMatchObject({ running: false, summary: "IELTS unlocks both.", error: null });
    expect(list.open.map((i) => i.task)).toEqual(["Take IELTS", "Get a CFA"]);
    expect(list.open[0]!.helps.map((h) => h.title)).toEqual(["Scholarship 1", "Scholarship 2"]);

    const [ielts, cfa] = list.open;
    await t.mutation(api.checklist.setDone, { sessionToken, id: ielts!._id, done: true });
    await t.mutation(api.checklist.dismiss, { sessionToken, id: cfa!._id });
    await t.mutation(api.checklist.add, {
      sessionToken,
      task: "Email Prof Ade",
      kind: "other",
      helps: [a],
      doBy: null,
    });
    await expect(
      t.mutation(api.checklist.add, { sessionToken, task: "email prof ade", kind: "other", helps: [], doBy: null }),
    ).rejects.toThrow("already on the checklist");

    // The next run: done, dismissed and own items stay as they are.
    await t.mutation(api.checklist.refresh, { sessionToken });
    const next = await t.query(internal.checklist.context, {});
    expect(next).toMatchObject({ open: [], done: ["Take IELTS"], dismissed: ["Get a CFA"], own: ["Email Prof Ade"] });
    await t.mutation(internal.checklist.save, {
      summary: "",
      items: [suggestion("Take IELTS", [a]), suggestion("Get a CFA", [b]), suggestion("Lead a project", [a])],
    });
    list = await t.query(api.checklist.list, { sessionToken });
    expect(list.open.map((i) => i.task).sort()).toEqual(["Email Prof Ade", "Lead a project"]);
    expect(list.done.map((i) => i.task)).toEqual(["Take IELTS"]);
  });

  it("shows a failed run on the tab, and the weekly run skips an empty list", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    expect(await t.mutation(internal.checklist.sweep, {})).toBe(false);
    await t.mutation(internal.opportunities.saveFromPipeline, { draft: draft(1, "possible", null) });
    expect(await t.mutation(internal.checklist.sweep, {})).toBe(true);
    await t.mutation(internal.checklist.fail, { error: "No research model provider succeeded" });
    expect(await t.query(api.checklist.list, { sessionToken })).toMatchObject({
      running: false,
      error: "No research model provider succeeded",
    });
  });
});
