import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import schema from "./schema";
import { internal } from "./_generated/api";
import { NEXT_BATCH_DELAY_MS } from "./runs";

const modules = import.meta.glob(["./**/*.ts", "./**/*.js", "!./**/*.test.ts"]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const candidate = (title: string) => ({
  title,
  organization: "",
  kind: "scholarship" as const,
  urls: [],
  applyEmail: null,
  deadlineText: "",
  deadlineIso: null,
  notes: "",
});

describe("the next batch of a long post", () => {
  it("is queued as its own run, a couple of minutes later, with the same chat and post", async () => {
    const t = convexTest(schema, modules);
    const runId = await t.run((ctx) =>
      ctx.db.insert("runs", {
        kind: "intake",
        status: "running",
        source: "telegram",
        input: { text: "Ten scholarships!", imageStorageId: null, telegramFileId: "file1" },
        telegramChatId: 42,
        opportunityIds: [],
        error: null,
        startedAt: 1,
        finishedAt: null,
      }),
    );
    const next = await t.mutation(internal.runs.enqueueNextBatch, {
      runId,
      imageStorageId: null,
      candidates: [candidate("MSc AI and Digital Chemistry"), candidate("MSc Artificial Intelligence")],
    });
    const row = await t.run((ctx) => ctx.db.get(next!));
    expect(row).toMatchObject({
      status: "queued",
      telegramChatId: 42,
      input: { text: "Ten scholarships!", telegramFileId: null },
    });
    expect(row!.input.candidates?.map((c) => c.title)).toEqual([
      "MSc AI and Digital Chemistry",
      "MSc Artificial Intelligence",
    ]);
    const scheduled = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(scheduled.at(-1)!.scheduledTime - Date.now()).toBeGreaterThan(NEXT_BATCH_DELAY_MS - 5_000);
  });
});

describe("cover letters", () => {
  it("are read after upload and saved for drafting", async () => {
    const t = convexTest(schema, modules);
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["Dear team, …"], { type: "text/plain" })));
    const id = await t.run((ctx) =>
      ctx.db.insert("documents", {
        storageId,
        kind: "coverLetter",
        title: "Scholarship letter",
        track: "scholarship",
        fileName: "letter.txt",
        mimeType: "text/plain",
        size: 12,
        text: null,
        summary: null,
      }),
    );
    await t.action(internal.documentWorker.read, { id });
    const doc = await t.run((ctx) => ctx.db.get(id));
    expect(doc?.text).toBe("Dear team, …");
  });
});
