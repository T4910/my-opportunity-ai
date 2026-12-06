import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vite-plus/test";
import type { Id } from "../_generated/dataModel";
import { Llm } from "../services/Llm";
import { Web } from "../services/Web";
import { REVIEW_BUDGET, reviewOpportunity, type ReviewContext } from "./review";

const NOW = Date.UTC(2026, 11, 6, 12);
const OFFICIAL = "https://www.ed.ac.uk/msc-ai";
const FEES = "https://www.ed.ac.uk/fees";
const page = (url: string, text: string) => ({
  url,
  title: "Page",
  text: `${text} ${"More text. ".repeat(80)}`,
  via: "fixture",
});

const context = (deadline: number | null): ReviewContext => ({
  opportunity: {
    id: "opp1" as Id<"opportunities">,
    title: "MSc Artificial Intelligence",
    organization: "University of Edinburgh",
    kind: "masters",
    summary: "A one-year MSc.",
    officialUrl: OFFICIAL,
    applyUrl: null,
    deadline,
    deadlineText: "1 March",
    funding: "",
    facts: [{ label: "Eligibility: degree", value: "UK 2:1", verified: true }],
    requiredDocuments: ["Transcript"],
    requirements: [{ text: "IELTS 7.0", note: "", kind: "hard", met: false, own: false }],
    score: 60,
    reasons: ["No IELTS on file"],
  },
  profile: "# Applicant profile\nName: Tobi\nAge: 25 (born 2001)",
  todosAdded: ["Email Prof. Ade"],
  todosRemoved: ["Reference letters"],
});

const reply = {
  readiness: "close",
  chance: 55,
  summary: "Needs IELTS.",
  todos: [
    { text: "IELTS 7.0+", detail: "Book it.", priority: "high" },
    { text: "Reference letters", detail: "Ask lecturers.", priority: "medium" },
  ],
  nextDeadline: { iso: "2028-03-01", text: "1 March 2028", sourceUrl: OFFICIAL },
  costs: {
    summary: "£80 fee",
    applicationFee: "£80",
    otherFees: "",
    waiver: "",
    waiverApplies: "unknown",
    sourceUrl: FEES,
  },
};

function run(ctx: ReviewContext) {
  const llm = Llm.scripted({ research: [reply] });
  const web = Web.fixtures({
    search: { any: [{ title: "Fees", url: FEES, snippet: "" }] },
    pages: { [OFFICIAL]: page(OFFICIAL, "Deadline 1 March 2028"), [FEES]: page(FEES, "Application fee £80") },
  });
  const program = Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    return yield* reviewOpportunity(ctx);
  }).pipe(Effect.provide(Layer.mergeAll(llm.layer, web.layer)), Effect.provide(TestClock.layer()));
  return Effect.runPromise(program).then((review) => ({ review, llm, web }));
}

describe("reviewOpportunity", () => {
  it("looks for next cycle's deadline when the current one has passed, within budget", async () => {
    const { review, llm, web } = await run(context(NOW - 30 * 86_400_000));
    expect(web.log.searches).toEqual([
      "MSc Artificial Intelligence University of Edinburgh 2027 application deadline",
      "MSc Artificial Intelligence University of Edinburgh application fee waiver",
    ]);
    expect(web.log.searches.length).toBeLessThanOrEqual(REVIEW_BUDGET.searches);
    expect(new Set(web.log.fetches).size).toBeLessThanOrEqual(REVIEW_BUDGET.fetches);

    // One cheap call, on the research chain, with the profile, the owner's edits and the pages.
    expect(llm.calls).toHaveLength(1);
    const prompt = String(llm.calls[0]!.request.messages[0]!.content);
    expect(prompt).toContain("Age: 25 (born 2001)");
    expect(prompt).toContain("(passed)");
    expect(prompt).toContain("## Done or not relevant (never suggest again)\n- Reference letters");
    expect(prompt).toContain("- Email Prof. Ade");
    expect(prompt).toContain(`<page url="${FEES}"`);

    expect(review.todos.map((t) => t.text)).toEqual(["IELTS 7.0+"]);
    expect(review.nextDeadline).toMatchObject({ verified: true, deadline: Date.UTC(2028, 2, 1, 22, 59, 59) });
    expect(review.costs).toMatchObject({ verified: true, applicationFee: "£80" });
    expect(review.reviewedAt).toBe(NOW);
  });

  it("only searches for fees while the current deadline is still ahead", async () => {
    const { web } = await run(context(NOW + 30 * 86_400_000));
    expect(web.log.searches).toEqual(["MSc Artificial Intelligence University of Edinburgh application fee waiver"]);
  });

  it("fails like research does when every model fails", async () => {
    const llm = Llm.scripted({});
    const web = Web.fixtures({});
    const exit = await Effect.runPromiseExit(
      reviewOpportunity(context(null)).pipe(Effect.provide(Layer.mergeAll(llm.layer, web.layer))),
    );
    expect(exit._tag).toBe("Failure");
  });
});
