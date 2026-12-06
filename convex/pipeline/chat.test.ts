import { Effect, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";
import type { Id } from "../_generated/dataModel";
import { Llm } from "../services/Llm";
import { Web } from "../services/Web";
import {
  ChatRepo,
  KEEP_AFTER_COMPACT,
  compactThread,
  replyInThread,
  type ChatContext,
  type NewSuggestion,
} from "./chat";

const THREAD = "t1" as Id<"chatThreads">;
const PENDING = "m-pending" as Id<"chatMessages">;
const PHONE = "+2348012345678";

const message = (
  i: number,
  role: "user" | "assistant",
  content: string,
  attachments: ChatContext["messages"][number]["attachments"] = [],
) => ({
  id: `m${i}` as Id<"chatMessages">,
  role,
  content,
  createdAt: i,
  attachments,
});

function memoryRepo(messages: ChatContext["messages"], summary: string | null = null) {
  const state = {
    replies: [] as Array<{ id: string; content: string; flags: Array<string>; error: string | null }>,
    suggestions: [] as Array<NewSuggestion>,
    summaries: [] as Array<{ summary: string; through: number }>,
    read: [] as Array<{ storageId: string; text: string | null; error: string | null }>,
  };
  const layer = Layer.succeed(
    ChatRepo,
    ChatRepo.of({
      context: () =>
        Effect.succeed({
          profile: "# Applicant profile\nName: Tobi",
          stories: "",
          opportunities: "- MSc AI — Edinburgh [assessed]",
          summary,
          summarizedThrough: null,
          messages,
          placeholders: { phone: PHONE, full_name: "Tobi" },
        }),
      finishReply: (id, reply) => Effect.sync(() => void state.replies.push({ id, ...reply })),
      addSuggestions: (_t, suggestions) =>
        Effect.sync(() => {
          state.suggestions.push(...suggestions);
          return suggestions.map((s, i) => ({ id: `s${i}`, summary: s.summary }));
        }),
      addUsage: () => Effect.void,
      fileData: (a) =>
        Effect.succeed({ name: a.name, mimeType: a.mimeType, base64: btoa("IELTS Academic: overall 7.5") }),
      saveAttachmentText: (_m, storageId, result) => Effect.sync(() => void state.read.push({ storageId, ...result })),
      saveSummary: (_t, s, through) =>
        Effect.sync(() => {
          state.summaries.push({ summary: s, through });
          return true;
        }),
    }),
  );
  return { layer, state };
}

const layers = (repo: ReturnType<typeof memoryRepo>, llm: ReturnType<typeof Llm.scripted>, web = Web.fixtures({})) =>
  Layer.mergeAll(repo.layer, llm.layer, web.layer);

describe("attachments", () => {
  const file = (name: string, mimeType: string) => ({
    storageId: `st-${name}` as Id<"_storage">,
    name,
    mimeType,
    text: null,
    error: null,
  });

  it("reads a new file once and shows it to the model inside the message", async () => {
    const repo = memoryRepo([message(1, "user", "Does this score qualify?", [file("ielts.txt", "text/plain")])]);
    const llm = Llm.scripted({ chat: [{ reply: "Yes.", isWriting: false, memory: [] }] });
    await Effect.runPromise(replyInThread(THREAD, PENDING).pipe(Effect.provide(layers(repo, llm))));
    expect(repo.state.read).toEqual([{ storageId: "st-ielts.txt", text: "IELTS Academic: overall 7.5", error: null }]);
    const sent = String(llm.calls[0]!.request.messages[0]!.content);
    expect(sent).toContain(
      'Does this score qualify?\n\n<attachment name="ielts.txt">\nIELTS Academic: overall 7.5\n</attachment>',
    );
  });

  it("reads images through the vision chain and says when a file couldn't be read", async () => {
    const already = { ...file("old.pdf", "application/pdf"), text: "Old letter", error: null };
    const repo = memoryRepo([
      message(1, "user", "", [already]),
      message(2, "assistant", "Got it."),
      message(3, "user", "And this?", [file("photo.png", "image/png"), file("scan.pdf", "application/pdf")]),
    ]);
    // The photo is described; the PDF read fails (nothing left in the vision script).
    const llm = Llm.scripted({
      vision: ["A transcript showing a First Class."],
      chat: [{ reply: "Nice.", isWriting: false, memory: [] }],
    });
    await Effect.runPromise(replyInThread(THREAD, PENDING).pipe(Effect.provide(layers(repo, llm))));
    expect(llm.calls.filter((c) => c.task === "vision")).toHaveLength(2);
    expect(repo.state.read.map((r) => [r.storageId, r.text !== null])).toEqual([
      ["st-photo.png", true],
      ["st-scan.pdf", false],
    ]);
    const chat = llm.calls.find((c) => c.task === "chat")!;
    const contents = chat.request.messages.map((m) => String(m.content));
    expect(contents[0]).toBe('(sent files only)\n\n<attachment name="old.pdf">\nOld letter\n</attachment>');
    expect(contents[2]).toContain("A transcript showing a First Class.");
    expect(contents[2]).toContain('<attachment name="scan.pdf">(could not be read');
  });
});

describe("replyInThread", () => {
  it("replies with context, redacts sensitive values and keeps only valid memory", async () => {
    const repo = memoryRepo([message(1, "user", `I passed IELTS with 7.5. Call me on ${PHONE}`)]);
    const llm = Llm.scripted({
      chat: [
        {
          reply: "Nice. I'll note the score.",
          isWriting: false,
          memory: [
            {
              kind: "test",
              summary: "IELTS 7.5",
              payload: JSON.stringify({ name: "IELTS", status: "taken", score: "7.5", date: "", expiry: "" }),
            },
            { kind: "skill", summary: "broken", payload: "{not json" },
            { kind: "award", summary: "wrong shape", payload: JSON.stringify({ name: "x" }) },
          ],
        },
      ],
    });
    const result = await Effect.runPromise(replyInThread(THREAD, PENDING).pipe(Effect.provide(layers(repo, llm))));

    expect(result.content).toBe("Nice. I'll note the score.");
    expect(result.suggestions).toEqual([{ id: "s0", summary: "IELTS 7.5" }]);
    expect(repo.state.replies).toEqual([{ id: PENDING, content: result.content, flags: [], error: null }]);
    const sent = JSON.stringify(llm.calls[0]!.request);
    expect(sent).not.toContain(PHONE);
    expect(sent).toContain("{{phone}}");
    expect(llm.calls[0]!.request.system).toContain("MSc AI — Edinburgh");
  });

  it("runs the writing check on pieces of writing", async () => {
    const repo = memoryRepo([message(1, "user", "Draft my recommendation letter")]);
    const llm = Llm.scripted({
      chat: [{ reply: "I am thrilled to recommend Tobi — a pivotal member.", isWriting: true, memory: [] }],
      draft: ["Tobi worked in my lab for two years.", "Tobi worked in my lab for two years."],
    });
    const result = await Effect.runPromise(replyInThread(THREAD, PENDING).pipe(Effect.provide(layers(repo, llm))));
    expect(result.content).toBe("Tobi worked in my lab for two years.");
    expect(llm.calls.filter((c) => c.task === "draft")).toHaveLength(1);
  });

  it("reads a link in the latest message", async () => {
    const url = "https://uni.example/msc";
    const repo = memoryRepo([message(1, "user", `Is this good for me? ${url}`)]);
    const llm = Llm.scripted({ chat: [{ reply: "Yes.", isWriting: false, memory: [] }] });
    const web = Web.fixtures({ pages: { [url]: { url, title: "MSc", text: "Funded MSc in AI", via: "fixture" } } });
    await Effect.runPromise(replyInThread(THREAD, PENDING).pipe(Effect.provide(layers(repo, llm, web))));
    expect(JSON.stringify(llm.calls[0]!.request.messages)).toContain("Funded MSc in AI");
  });

  it("records the failure on the pending message", async () => {
    const repo = memoryRepo([message(1, "user", "hi")]);
    const exit = await Effect.runPromise(
      Effect.result(replyInThread(THREAD, PENDING).pipe(Effect.provide(layers(repo, Llm.scripted({}))))),
    );
    expect(exit._tag).toBe("Failure");
    expect(repo.state.replies[0]).toMatchObject({
      id: PENDING,
      content: "",
      error: expect.stringContaining("chat model"),
    });
  });
});

describe("compactThread", () => {
  it("summarises all but the last few messages", async () => {
    const messages = Array.from({ length: 10 }, (_, i) => message(i + 1, i % 2 ? "assistant" : "user", `msg ${i + 1}`));
    const repo = memoryRepo(messages, "Earlier: wants a PhD.");
    const llm = Llm.scripted({ chat: ["Summary text"] });
    const done = await Effect.runPromise(compactThread(THREAD).pipe(Effect.provide(layers(repo, llm))));
    expect(done).toBe(true);
    expect(repo.state.summaries).toEqual([{ summary: "Summary text", through: 10 - KEEP_AFTER_COMPACT }]);
    const prompt = JSON.stringify(llm.calls[0]!.request.messages);
    expect(prompt).toContain("Earlier: wants a PhD.");
    expect(prompt).not.toContain("msg 10");
  });

  it("does nothing for short threads", async () => {
    const repo = memoryRepo([message(1, "user", "hi")]);
    const done = await Effect.runPromise(compactThread(THREAD).pipe(Effect.provide(layers(repo, Llm.scripted({})))));
    expect(done).toBe(false);
  });
});

describe("replyInThread failures", () => {
  it("closes the pending reply even when the work dies with a defect", async () => {
    const repo = memoryRepo([message(1, "user", "hello")]);
    const dying = Layer.succeed(
      Llm,
      Llm.of({
        text: () => Effect.die(new Error("worker blew up")),
        structured: () => Effect.die(new Error("worker blew up")),
      } as unknown as Llm["Service"]),
    );
    const exit = await Effect.runPromiseExit(
      replyInThread(THREAD, PENDING).pipe(Effect.provide(Layer.mergeAll(repo.layer, dying, Web.fixtures({}).layer))),
    );
    expect(exit._tag).toBe("Failure");
    expect(repo.state.replies).toEqual([{ id: PENDING, content: "", flags: [], error: "worker blew up" }]);
  });

  it("keeps a saved reply when the compaction after it dies", async () => {
    const history = Array.from({ length: 31 }, (_, i) => message(i + 1, i % 2 ? "assistant" : "user", `m${i}`));
    const repo = memoryRepo(history);
    const llm = Layer.succeed(
      Llm,
      Llm.of({
        structured: () => Effect.succeed({ reply: "Here you go.", isWriting: false, memory: [] }),
        text: () => Effect.die(new Error("compaction defect")),
      } as unknown as Llm["Service"]),
    );
    const result = await Effect.runPromise(
      replyInThread(THREAD, PENDING).pipe(Effect.provide(Layer.mergeAll(repo.layer, llm, Web.fixtures({}).layer))),
    );
    expect(result.content).toBe("Here you go.");
    expect(repo.state.replies).toEqual([{ id: PENDING, content: "Here you go.", flags: [], error: null }]);
  });
});
