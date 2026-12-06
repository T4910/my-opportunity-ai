import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vite-plus/test";
import type { Id } from "../_generated/dataModel";
import { Llm } from "../services/Llm";
import { buildChecklist, type ChecklistContext } from "./checklist";

const NOW = Date.UTC(2026, 11, 6, 12);
const DAY = 86_400_000;

const context = (over: Partial<ChecklistContext> = {}): ChecklistContext => ({
  profile: "# Applicant profile\nName: Tobi\nBSc Computer Science",
  opportunities: [
    {
      id: "msc" as Id<"opportunities">,
      title: "MSc AI",
      organization: "Edinburgh",
      kind: "masters",
      status: "later",
      verdict: "possible",
      score: 60,
      deadline: NOW + 90 * DAY,
      deadlineText: "",
      reasons: ["No IELTS on file"],
      unmet: ["IELTS 7.0"],
      todos: ["IELTS 7.0+"],
    },
    {
      id: "dli" as Id<"opportunities">,
      title: "Deep Learning Indaba",
      organization: "DLI",
      kind: "conference",
      status: "assessed",
      verdict: "strong",
      score: 80,
      deadline: null,
      deadlineText: "usually April",
      reasons: [],
      unmet: [],
      todos: [],
    },
  ],
  open: ["Get a CFA"],
  own: ["Email Prof Ade"],
  done: ["Certified transcript"],
  dismissed: ["Volunteer abroad"],
  ...over,
});

const run = (ctx: ChecklistContext, replies: Parameters<typeof Llm.scripted>[0]) => {
  const llm = Llm.scripted(replies);
  const program = Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    return yield* buildChecklist(ctx);
  }).pipe(Effect.provide(llm.layer), Effect.provide(TestClock.layer()));
  return Effect.runPromise(program).then((result) => ({ result, llm }));
};

describe("buildChecklist", () => {
  it("asks once with every opportunity by ref and what's already on the list, and maps refs back", async () => {
    const { result, llm } = await run(context(), {
      research: [
        {
          summary: "IELTS is the one gap.",
          items: [
            {
              task: "Take IELTS, aim 7.5",
              detail: "The MSc asks for 7.0.",
              kind: "exam",
              helps: ["o1"],
              via: null,
              priority: "high",
              doBy: null,
              doByText: "results take 2 weeks",
            },
          ],
        },
      ],
    });
    expect(llm.calls).toHaveLength(1);
    const sent = JSON.stringify(llm.calls[0]!.request.messages);
    expect(sent).toContain("[o1] MSc AI — Edinburgh");
    expect(sent).toContain("[o2] Deep Learning Indaba");
    expect(sent).toContain("Unmet requirements: IELTS 7.0");
    for (const t of ["Get a CFA", "Email Prof Ade", "Certified transcript", "Volunteer abroad"])
      expect(sent).toContain(t);
    expect(result.summary).toBe("IELTS is the one gap.");
    expect(result.items).toEqual([
      expect.objectContaining({ task: "Take IELTS, aim 7.5", helps: ["msc"], doBy: NOW + 90 * DAY }),
    ]);
  });

  it("makes no model call when there are no opportunities", async () => {
    const { result, llm } = await run(context({ opportunities: [] }), {});
    expect(llm.calls).toHaveLength(0);
    expect(result.items).toEqual([]);
  });
});
