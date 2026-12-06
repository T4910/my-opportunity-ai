import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import { sha256Hex } from "./lib/crypto";
import { safeReturnTo } from "./auth";

const modules = import.meta.glob(["./**/*.ts", "./**/*.js", "!./**/*.test.ts"]);

const SECRET = "test-secret-token";
const OWNER = 4242;

beforeEach(() => {
  vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("TELEGRAM_OWNER_CHAT_ID", String(OWNER));
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
});
afterEach(() => vi.unstubAllEnvs());

const post = (t: ReturnType<typeof convexTest>, body: unknown, secret = SECRET) =>
  t.fetch("/telegram", {
    method: "POST",
    headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify(body),
  });

const textUpdate = (updateId: number, chatId: number, text: string) => ({
  update_id: updateId,
  message: { message_id: 1, chat: { id: chatId }, text },
});

describe("telegram webhook", () => {
  it("rejects requests without the secret", async () => {
    const t = convexTest(schema, modules);
    const response = await post(t, textUpdate(1, OWNER, "https://x.org"), "wrong");
    expect(response.status).toBe(403);
  });

  it("ignores chats other than the owner's", async () => {
    const t = convexTest(schema, modules);
    const response = await post(t, textUpdate(1, 999, "https://jobs.example.com/1"));
    expect(response.status).toBe(200);
    const runs = await t.run((ctx) => ctx.db.query("runs").collect());
    expect(runs).toHaveLength(0);
  });

  it("queues one intake run per update, even when Telegram redelivers", async () => {
    const t = convexTest(schema, modules);
    const update = textUpdate(7, OWNER, "Hiring: frontend intern https://jobs.example.com/1");
    expect((await post(t, update)).status).toBe(200);
    expect((await post(t, update)).status).toBe(200);
    const runs = await t.run((ctx) => ctx.db.query("runs").collect());
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "queued", source: "telegram", telegramChatId: OWNER });
    expect(runs[0]!.input.text).toContain("frontend intern");
  });
});

async function withSession(t: ReturnType<typeof convexTest>) {
  const token = "a".repeat(43);
  const tokenHash = await sha256Hex(token);
  await t.run((ctx) => ctx.db.insert("sessions", { tokenHash, expiresAt: Date.now() + 60_000 }));
  return token;
}

const opportunityDraft = {
  title: "T",
  organization: "O",
  kind: "job" as const,
  summary: "",
  location: "",
  officialUrl: "https://WWW.o.org/job/",
  deadline: null,
  deadlineText: "",
  deadlineVerified: false,
  cycleYear: null,
  funding: "",
  facts: [],
  requiredDocuments: [],
  applyMethod: { type: "portal" as const, email: null, url: null },
  assessment: null,
  sources: ["https://o.org/a"],
  unverifiedFields: [],
  dedupeKey: "t|o|?",
  intake: { source: "web" as const, text: "", imageStorageId: null },
  statusChangedAt: 1,
};

const assessmentFixture = {
  score: 80,
  verdict: "strong" as const,
  reasons: [],
  requirements: [],
  referral: "no" as const,
  suggestedTrack: null,
  assessedAt: 1,
};

describe("owner auth", () => {
  it("rejects missing, wrong and expired sessions", async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(api.opportunities.list, { sessionToken: "nope" })).rejects.toThrow(/UNAUTHORIZED/);
    const tokenHash = await sha256Hex("b".repeat(43));
    await t.run((ctx) => ctx.db.insert("sessions", { tokenHash, expiresAt: Date.now() - 1 }));
    await expect(t.query(api.opportunities.list, { sessionToken: "b".repeat(43) })).rejects.toThrow(/UNAUTHORIZED/);
  });

  it("allows a valid session and saves the profile", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const profile = await t.query(api.vault.getProfile, { sessionToken });
    await t.mutation(api.vault.saveProfile, { sessionToken, profile: { ...profile, fullName: "Tobi" } });
    const context = await t.query(internal.vault.profileContext, {});
    expect(context.compiled).toContain("Name: Tobi");
    // Sensitive fields never reach the compiled profile.
    await t.mutation(api.vault.saveProfile, {
      sessionToken,
      profile: { ...profile, fullName: "Tobi", passportNumber: "A123" },
    });
    expect((await t.query(internal.vault.profileContext, {})).compiled).not.toContain("A123");
  });

  it("gives models the owner's age but never the full date of birth", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
    try {
      const t = convexTest(schema, modules);
      const sessionToken = await withSession(t);
      const profile = await t.query(api.vault.getProfile, { sessionToken });
      // Stored the way the profile page saves it (DD/MM/YYYY).
      await t.mutation(api.vault.saveProfile, {
        sessionToken,
        profile: { ...profile, fullName: "Tobi", dateOfBirth: "14/03/2001" },
      });
      const { compiled } = await t.query(internal.vault.profileContext, {});
      expect(compiled).toContain("Age: 25 (born 2001)");
      expect(compiled).not.toContain("14/03/2001");
    } finally {
      vi.useRealTimers();
    }
  });

  it("only allows relative return paths after sign-in", () => {
    expect(safeReturnTo("/opportunities/1?go=apply")).toBe("/opportunities/1?go=apply");
    expect(safeReturnTo("https://evil.example")).toBe("/");
    expect(safeReturnTo("//evil.example")).toBe("/");
    expect(safeReturnTo(null)).toBe("/");
  });
});

describe("opportunities", () => {
  it("does not move a progressed opportunity back to assessed on re-research", async () => {
    const t = convexTest(schema, modules);
    const draft = opportunityDraft;
    const id = await t.mutation(internal.opportunities.saveFromPipeline, { draft });
    // Same official page written differently: updates the same row.
    expect(
      await t.mutation(internal.opportunities.saveFromPipeline, {
        draft: { ...draft, officialUrl: "http://o.org/job", dedupeKey: "x" },
      }),
    ).toBe(id);
    await t.mutation(internal.opportunities.setStatusInternal, { id, status: "applied" });
    await t.mutation(internal.opportunities.saveFromPipeline, {
      draft: { ...draft, sources: ["https://o.org/b"] },
    });
    const row = await t.run((ctx) => ctx.db.get(id));
    expect(row?.status).toBe("applied");
    expect(row?.sources).toEqual(["https://o.org/a", "https://o.org/b"]);
  });

  it("keeps every message that triggered research, oldest first, with image links", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const imageStorageId = await t.run((ctx) => ctx.storage.store(new Blob(["png"], { type: "image/png" })));
    const first = { source: "telegram" as const, text: "Look at this", imageStorageId, receivedAt: 10 };
    const id = await t.mutation(internal.opportunities.saveFromPipeline, {
      draft: { ...opportunityDraft, intake: first },
    });
    // The same message again (a retry) is not recorded twice.
    await t.mutation(internal.opportunities.saveFromPipeline, {
      draft: { ...opportunityDraft, intake: { ...first, receivedAt: 20 } },
    });
    await t.mutation(internal.opportunities.saveFromPipeline, {
      draft: {
        ...opportunityDraft,
        intake: { source: "web", text: "https://o.org/job", imageStorageId: null, receivedAt: 30 },
      },
    });
    const o = await t.query(api.opportunities.get, { sessionToken, id });
    expect(o?.origins.map(({ imageUrl, ...rest }) => ({ ...rest, hasImage: imageUrl !== null }))).toEqual([
      { source: "telegram", text: "Look at this", receivedAt: 10, hasImage: true },
      { source: "web", text: "https://o.org/job", receivedAt: 30, hasImage: false },
    ]);
  });

  it("records a new message even when its re-research fails", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const assessed = { ...opportunityDraft, assessment: assessmentFixture };
    const id = await t.mutation(internal.opportunities.saveFromPipeline, { draft: assessed });
    await t.mutation(internal.opportunities.saveFromPipeline, {
      draft: { ...opportunityDraft, intake: { source: "telegram", text: "again", imageStorageId: null } },
    });
    const o = await t.query(api.opportunities.get, { sessionToken, id });
    expect(o?.origins.map((x) => x.text)).toEqual(["", "again"]);
  });
});

describe("applications", () => {
  const prepared = {
    draft: null,
    gmailDraftId: null,
    prefilledFormUrl: "https://docs.google.com/forms/d/e/x/viewform?usp=pp_url",
    applySheet: [],
    flags: ["check the date"],
  };

  it("queues one preparation per opportunity at a time", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const id = await t.mutation(internal.opportunities.saveFromPipeline, { draft: opportunityDraft });
    const first = await t.mutation(api.applications.prepare, { sessionToken, id });
    const second = await t.mutation(internal.applications.prepareFromTelegram, { id, chatId: OWNER });
    expect(second).toBe(first);
    const runs = await t.run((ctx) => ctx.db.query("runs").collect());
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ kind: "draft", status: "queued", opportunityIds: [id] });
  });

  it("moves early opportunities to preparing but leaves applied ones alone", async () => {
    const t = convexTest(schema, modules);
    const early = await t.mutation(internal.opportunities.saveFromPipeline, {
      draft: opportunityDraft,
    });
    const applied = await t.mutation(internal.opportunities.saveFromPipeline, {
      draft: { ...opportunityDraft, officialUrl: null, dedupeKey: "other" },
    });
    await t.mutation(internal.opportunities.setStatusInternal, { id: applied, status: "applied" });
    await t.mutation(internal.applications.save, { id: early, ...prepared });
    await t.mutation(internal.applications.save, { id: applied, ...prepared });
    const [a, b] = await t.run(async (ctx) => [await ctx.db.get(early), await ctx.db.get(applied)]);
    expect(a).toMatchObject({ status: "preparing", applyFlags: ["check the date"] });
    expect(a?.prefilledFormUrl).toContain("pp_url");
    expect(b?.status).toBe("applied");
  });

  it("gives the pipeline placeholder values but keeps them out of the profile text", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const profile = await t.query(api.vault.getProfile, { sessionToken });
    await t.mutation(api.vault.saveProfile, {
      sessionToken,
      profile: { ...profile, fullName: "Tobi", phone: "+2348000000000" },
    });
    await t.mutation(api.vault.saveReferee, {
      sessionToken,
      id: null,
      referee: {
        name: "Ada",
        title: "Prof.",
        organization: "OAU",
        relationship: "",
        email: "ada@x.ng",
        phone: "",
        notes: "",
      },
    });
    const id = await t.mutation(internal.opportunities.saveFromPipeline, { draft: opportunityDraft });
    const context = await t.query(internal.applications.context, { id });
    expect(context?.placeholders).toMatchObject({ phone: "+2348000000000", referee_1_email: "ada@x.ng" });
    expect(context?.profile).not.toContain("+2348000000000");
    expect(context?.profile).not.toContain("ada@x.ng");
  });
});

describe("vault documents", () => {
  it("edits a document's title, kind, track and summary", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["cv"], { type: "application/pdf" })));
    const id = await t.mutation(api.vault.addDocument, {
      sessionToken,
      storageId,
      kind: "cv",
      title: "Resume",
      track: "Research",
      fileName: "cv.pdf",
    });
    await t.mutation(api.vault.updateDocument, {
      sessionToken,
      id,
      title: "  Research CV ",
      track: "ML",
      summary: " Two pages. ",
    });
    expect((await t.query(api.vault.listDocuments, { sessionToken }))[0]).toMatchObject({
      kind: "cv",
      title: "Research CV",
      track: "ml",
      summary: "Two pages.",
    });
    await t.mutation(api.vault.updateDocument, {
      sessionToken,
      id,
      title: "",
      kind: "transcript",
      track: "ml",
      summary: null,
    });
    expect((await t.query(api.vault.listDocuments, { sessionToken }))[0]).toMatchObject({
      kind: "transcript",
      title: "Research CV",
      track: null,
      summary: null,
    });
  });
});

describe("vault sources and samples", () => {
  it("stores links once, in canonical form, and queues a read", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const a = await t.mutation(api.vault.addSource, { sessionToken, url: "https://www.blog.example/", kind: "blog" });
    const b = await t.mutation(api.vault.addSource, { sessionToken, url: "https://blog.example", kind: "blog" });
    expect(b).toBe(a);
    await expect(t.mutation(api.vault.addSource, { sessionToken, url: "not a url", kind: "other" })).rejects.toThrow();
    const sources = await t.query(api.vault.listSources, { sessionToken });
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({ url: "https://blog.example", status: "pending" });
  });

  it("saves a digest, a writing sample and voice notes", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const id = await t.mutation(api.vault.addSource, { sessionToken, url: "https://blog.example/post", kind: "blog" });
    const digest = {
      title: "Post",
      summary: "Writes about shipping.",
      styleTraits: ["short sentences"],
      sample: "Text.",
    };
    await t.mutation(internal.vault.sourceIngested, { id, ...digest });
    await t.mutation(internal.vault.sourceIngested, { id, ...digest });
    expect(await t.query(api.vault.listSamples, { sessionToken })).toHaveLength(1);
    expect((await t.query(api.vault.getProfile, { sessionToken })).styleTraits).toEqual(["short sentences"]);
    await t.mutation(api.vault.removeSource, { sessionToken, id });
    expect(await t.query(api.vault.listSamples, { sessionToken })).toHaveLength(0);
  });

  it("rejects short pasted samples and nameless referees", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    await expect(t.mutation(api.vault.addSample, { sessionToken, title: "", text: "too short" })).rejects.toThrow(
      /40 words/,
    );
    await expect(
      t.mutation(api.vault.saveReferee, {
        sessionToken,
        id: null,
        referee: { name: " ", title: "", organization: "", relationship: "", email: "", phone: "", notes: "" },
      }),
    ).rejects.toThrow(/name/);
  });
});

describe("reminders", () => {
  // 07:00 UTC on Monday 7 Dec 2026 = 08:00 in Lagos.
  const MONDAY_8AM = Date.UTC(2026, 11, 7, 7, 0);

  it("runs once a day at the configured hour and logs what it sends", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(internal.opportunities.saveFromPipeline, {
      draft: { ...opportunityDraft, deadline: Date.UTC(2026, 11, 10, 22, 59, 59) },
    });
    expect(await t.mutation(internal.reminders.claimDaily, { now: MONDAY_8AM - 3_600_000, force: false })).toBeNull();
    const batch = await t.mutation(internal.reminders.claimDaily, { now: MONDAY_8AM, force: false });
    expect(batch?.reminders.map((r) => r.offset)).toEqual([3]);
    expect(batch?.digest).not.toBeNull();
    expect(await t.mutation(internal.reminders.claimDaily, { now: MONDAY_8AM + 60_000, force: false })).toBeNull();
    const forced = await t.mutation(internal.reminders.claimDaily, { now: MONDAY_8AM + 60_000, force: true });
    expect(forced?.reminders).toEqual([]);
  });

  it("validates settings", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const base = { sessionToken, reminderOffsets: [7, 7, 1], reminderHourUtc: 7, digestWeekday: 1, followUpDays: 14 };
    await t.mutation(api.reminders.saveSettings, base);
    expect((await t.query(api.reminders.getSettings, { sessionToken })).reminderOffsets).toEqual([7, 1]);
    await expect(t.mutation(api.reminders.saveSettings, { ...base, reminderHourUtc: 24 })).rejects.toThrow(/hour/);
  });
});

describe("chat", () => {
  it("queues a reply and refuses a second message while one is pending", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const threadId = await t.mutation(api.chat.send, { sessionToken, threadId: null, text: "Help me plan IELTS" });
    const data = await t.query(api.chat.messages, { sessionToken, threadId });
    expect(data?.thread.title).toBe("Help me plan IELTS");
    expect(data?.messages.map((m) => [m.role, m.pending])).toEqual([
      ["user", false],
      ["assistant", true],
    ]);
    await expect(t.mutation(api.chat.send, { sessionToken, threadId, text: "again" })).rejects.toThrow(/Wait/);
  });

  it("keeps one Telegram thread until /new", async () => {
    const t = convexTest(schema, modules);
    const first = await t.mutation(internal.chat.sendFromTelegram, { chatId: OWNER, text: "hi" });
    await t.run(async (ctx) => {
      for (const m of await ctx.db.query("chatMessages").collect()) await ctx.db.patch(m._id, { pending: false });
    });
    expect(await t.mutation(internal.chat.sendFromTelegram, { chatId: OWNER, text: "again" })).toBe(first);
    const fresh = await t.mutation(internal.chat.newTelegramThread, {});
    expect(await t.query(internal.chat.telegramThread, {})).toBe(fresh);
  });

  it("saves accepted memories to the vault and ignores repeats", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const threadId = await t.mutation(api.chat.send, { sessionToken, threadId: null, text: "hi" });
    const story = {
      title: "Shipping the lab app",
      prompt: "Your proudest project.",
      situation: "s",
      task: "t",
      action: "a",
      result: "r",
      tags: ["lead"],
    };
    const created = await t.mutation(internal.chat.addSuggestions, {
      threadId,
      suggestions: [
        { kind: "story", summary: "Story: lab app", payload: JSON.stringify(story) },
        { kind: "skill", summary: "Skill: Go", payload: JSON.stringify({ name: "Go" }) },
      ],
    });
    const again = await t.mutation(internal.chat.addSuggestions, {
      threadId,
      suggestions: [{ kind: "skill", summary: "Skill: Go", payload: JSON.stringify({ name: "Go" }) }],
    });
    expect(again).toEqual([]);
    expect(await t.mutation(internal.chat.resolveSuggestionInternal, { id: created[0]!.id, accept: true })).toBe(
      "Saved: Story: lab app",
    );
    await t.mutation(internal.chat.resolveSuggestionInternal, { id: created[1]!.id, accept: true });
    expect(await t.mutation(internal.chat.resolveSuggestionInternal, { id: created[1]!.id, accept: true })).toBe(
      "Already handled.",
    );
    expect(await t.query(api.vault.listStories, { sessionToken })).toHaveLength(1);
    expect((await t.query(api.vault.getProfile, { sessionToken })).skills).toEqual(["Go"]);
    expect(await t.query(api.chat.pendingSuggestions, { sessionToken })).toEqual([]);
  });

  it("fills placeholders only for the owner's copy", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const profile = await t.query(api.vault.getProfile, { sessionToken });
    await t.mutation(api.vault.saveProfile, { sessionToken, profile: { ...profile, phone: "+234800" } });
    const threadId = await t.mutation(api.chat.send, { sessionToken, threadId: null, text: "letter" });
    const reply = await t.run(async (ctx) =>
      (await ctx.db.query("chatMessages").collect()).find((m) => m.role === "assistant"),
    );
    await t.mutation(internal.chat.finishReply, {
      messageId: reply!._id,
      content: "Call {{phone}}. Write to {{address}}.",
      flags: [],
      error: null,
    });
    const filled = await t.query(api.chat.filledMessage, { sessionToken, messageId: reply!._id });
    expect(filled).toEqual({ text: "Call +234800. Write to {{address}}.", missing: ["address"] });
    const stored = await t.query(api.chat.messages, { sessionToken, threadId });
    expect(stored?.messages.at(-1)?.content).toContain("{{phone}}");
  });
});

describe("provider settings", () => {
  it("saves, uses and resets a custom chain, and clears cooldowns", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    vi.stubEnv("GROQ_API_KEY", "x");
    await t.mutation(api.providers.saveChain, {
      sessionToken,
      task: "chat",
      entries: [{ provider: "groq", model: "llama-4" }],
    });
    expect(await t.query(internal.providers.chainForTask, { task: "chat" })).toEqual([
      { provider: "groq", model: "llama-4" },
    ]);
    const now = Date.now();
    await t.mutation(internal.providers.setCooldown, { key: "llm:groq:llama-4", until: now + 60_000, reason: "429" });
    await t.mutation(internal.providers.recordUsage, { key: "llm:groq:llama-4", ok: false, error: "429" });

    const overview = await t.query(api.providers.overview, { sessionToken, now });
    const chat = overview.tasks.find((x) => x.task === "chat")!;
    expect(chat.custom).toBe(true);
    expect(chat.entries[0]).toMatchObject({ calls: 1, failures: 1, cooldownUntil: now + 60_000 });
    expect(overview.providers.find((p) => p.provider === "groq")?.configured).toBe(true);

    await t.mutation(api.providers.clearCooldown, { sessionToken, key: "llm:groq:llama-4" });
    await t.mutation(api.providers.resetChain, { sessionToken, task: "chat" });
    const after = await t.query(api.providers.overview, { sessionToken, now });
    expect(after.tasks.find((x) => x.task === "chat")?.custom).toBe(false);
    await expect(
      t.mutation(api.providers.saveChain, { sessionToken, task: "chat", entries: [{ provider: "groq", model: " " }] }),
    ).rejects.toThrow(/at least one/);
  });
});

describe("discovery sources", () => {
  it("adds canonical URLs once and records checks", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const id = await t.mutation(api.discovery.add, { sessionToken, url: "https://www.jobs.example/grad/", label: "" });
    await expect(
      t.mutation(api.discovery.add, { sessionToken, url: "https://jobs.example/grad", label: "again" }),
    ).rejects.toThrow(/Already/);
    await t.mutation(internal.discovery.recordCheck, { id, checkedAt: 5, error: null, seenKeys: ["a|b"] });
    await t.mutation(api.discovery.setActive, { sessionToken, id, active: false });
    const [row] = await t.query(api.discovery.list, { sessionToken });
    expect(row).toMatchObject({ url: "https://jobs.example/grad", label: "jobs.example", seen: 1, active: false });
    expect(await t.query(internal.discovery.activeSources, {})).toEqual([]);
  });
});

describe("review fixes", () => {
  it("never creates two rows for one opportunity saved concurrently", async () => {
    const t = convexTest(schema, modules);
    await Promise.all([
      t.mutation(internal.opportunities.saveFromPipeline, { draft: opportunityDraft }),
      t.mutation(internal.opportunities.saveFromPipeline, { draft: opportunityDraft }),
    ]);
    expect(await t.run((ctx) => ctx.db.query("opportunities").collect())).toHaveLength(1);
  });

  it("rejects a compaction that started before another one finished", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const threadId = await t.mutation(api.chat.send, { sessionToken, threadId: null, text: "hi" });
    expect(
      await t.mutation(internal.chat.saveSummary, { threadId, summary: "new", through: 10, expectedThrough: null }),
    ).toBe(true);
    expect(
      await t.mutation(internal.chat.saveSummary, { threadId, summary: "stale", through: 5, expectedThrough: null }),
    ).toBe(false);
    expect((await t.query(api.chat.messages, { sessionToken, threadId }))?.thread.summary).toBe("new");
  });

  it("replaces a preparation run that died while running", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const id = await t.mutation(internal.opportunities.saveFromPipeline, { draft: opportunityDraft });
    const first = await t.mutation(api.applications.prepare, { sessionToken, id });
    await t.run((ctx) => ctx.db.patch(first, { status: "running", startedAt: Date.now() - 60 * 60 * 1000 }));
    const second = await t.mutation(api.applications.prepare, { sessionToken, id });
    expect(second).not.toBe(first);
    expect((await t.run((ctx) => ctx.db.get(first)))?.status).toBe("failed");
  });

  it("lets only one discovery check hold a source", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const id = await t.mutation(api.discovery.add, { sessionToken, url: "https://jobs.example/x", label: "x" });
    const now = Date.now();
    expect(await t.mutation(internal.discovery.claim, { id, now })).not.toBeNull();
    expect(await t.mutation(internal.discovery.claim, { id, now: now + 1000 })).toBeNull();
    await expect(t.mutation(api.discovery.checkNow, { sessionToken, id })).rejects.toThrow(/Already checking/);
    await t.mutation(internal.discovery.recordCheck, { id, checkedAt: now, error: null, seenKeys: ["a"] });
    await t.mutation(internal.discovery.recordCheck, { id, checkedAt: now, error: null, seenKeys: ["b"] });
    expect((await t.query(api.discovery.list, { sessionToken }))[0]).toMatchObject({ seen: 2, checking: false });
  });

  it("closes a reply whose worker died, so the thread takes new messages", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const t = convexTest(schema, modules);
      const sessionToken = await withSession(t);
      const threadId = await t.mutation(api.chat.send, { sessionToken, threadId: null, text: "hi" });
      await expect(t.mutation(api.chat.send, { sessionToken, threadId, text: "again" })).rejects.toThrow(/Wait/);

      vi.setSystemTime(Date.now() + 11 * 60 * 1000);
      // The test session lasts a minute; keep it alive across the jump.
      await t.run(async (ctx) => {
        for (const row of await ctx.db.query("sessions").collect())
          await ctx.db.patch(row._id, { expiresAt: Date.now() + 60_000 });
      });
      await t.mutation(api.chat.send, { sessionToken, threadId, text: "again" });
      const replies = await t.run((ctx) =>
        ctx.db
          .query("chatMessages")
          .filter((q) => q.eq(q.field("role"), "assistant"))
          .collect(),
      );
      expect(replies.map((m) => [m.pending, m.error !== null])).toEqual([
        [false, true],
        [true, false],
      ]);

      vi.setSystemTime(Date.now() + 11 * 60 * 1000);
      expect(await t.mutation(internal.chat.closeStaleReplies, {})).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes runs left open by a dead worker", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const id = await t.mutation(internal.opportunities.saveFromPipeline, { draft: opportunityDraft });
    const runId = await t.mutation(api.applications.prepare, { sessionToken, id });
    expect(await t.mutation(internal.runs.closeStale, {})).toBe(0);
    await t.run((ctx) => ctx.db.patch(runId, { status: "running", startedAt: Date.now() - 60 * 60 * 1000 }));
    expect(await t.mutation(internal.runs.closeStale, {})).toBe(1);
    expect(await t.query(api.applications.latestRun, { sessionToken, id })).toMatchObject({ status: "failed" });
  });
});

describe("chat usage and export", () => {
  it("adds model usage to the thread and exports finished messages with placeholders intact", async () => {
    const t = convexTest(schema, modules);
    const sessionToken = await withSession(t);
    const threadId = await t.run((ctx) =>
      ctx.db.insert("chatThreads", {
        title: "Test",
        channel: "web",
        summary: null,
        summarizedThrough: null,
        updatedAt: 0,
      }),
    );
    await t.run(async (ctx) => {
      await ctx.db.insert("chatMessages", { threadId, role: "user", content: "Draft it", pending: false, error: null });
      await ctx.db.insert("chatMessages", {
        threadId,
        role: "assistant",
        content: "Call {{phone}}",
        pending: false,
        error: null,
      });
      await ctx.db.insert("chatMessages", { threadId, role: "assistant", content: "", pending: false, error: "429" });
    });
    await t.mutation(internal.chat.addUsage, {
      threadId,
      records: [
        { model: "openrouter:x", promptTokens: 100, completionTokens: 20, cost: 0.002 },
        { model: "gemini:y", promptTokens: 50, completionTokens: 10, cost: null },
      ],
    });
    const data = await t.query(api.chat.messages, { sessionToken, threadId });
    expect(data?.thread.usage).toEqual({
      calls: 2,
      promptTokens: 150,
      completionTokens: 30,
      cost: 0.002,
      unpricedCalls: 1,
    });
    const exported = await t.query(api.chat.exportThread, { sessionToken, threadId });
    expect(exported?.messages.map((m) => m.content)).toEqual(["Draft it", "Call {{phone}}"]);
  });
});
