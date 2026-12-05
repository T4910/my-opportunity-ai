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

describe("owner auth", () => {
  async function withSession(t: ReturnType<typeof convexTest>) {
    const token = "a".repeat(43);
    const tokenHash = await sha256Hex(token);
    await t.run((ctx) => ctx.db.insert("sessions", { tokenHash, expiresAt: Date.now() + 60_000 }));
    return token;
  }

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
    const draft = {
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
      dedupeKey: "t|o|?",
      intake: { source: "web" as const, text: "", imageStorageId: null },
      statusChangedAt: 1,
    };
    const id = await t.mutation(internal.opportunities.saveFromPipeline, { draft, existingId: null });
    expect(
      await t.query(internal.opportunities.findExisting, { officialUrl: "http://o.org/job", dedupeKey: "x" }),
    ).toBe(id);
    await t.mutation(internal.opportunities.setStatusInternal, { id, status: "applied" });
    await t.mutation(internal.opportunities.saveFromPipeline, {
      draft: { ...draft, sources: ["https://o.org/b"] },
      existingId: id,
    });
    const row = await t.run((ctx) => ctx.db.get(id));
    expect(row?.status).toBe("applied");
    expect(row?.sources).toEqual(["https://o.org/a", "https://o.org/b"]);
  });
});
