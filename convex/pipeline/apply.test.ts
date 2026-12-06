import { Effect, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";
import type { Id } from "../_generated/dataModel";
import { StoreError } from "../services/errors";
import { Gmail } from "../services/Gmail";
import { Llm } from "../services/Llm";
import { Web } from "../services/Web";
import { ApplyRepo, prepareApplication, type ApplyContext, type PreparedApplication } from "./apply";
import { digestSource, mergeTraits } from "./sources";

const OPP = "opp1" as Id<"opportunities">;
const FORM = "https://docs.google.com/forms/d/e/form1/viewform";
const PHONE = "+2348012345678";
const PASSPORT = "A12345678";

function context(applyMethod: ApplyContext["opportunity"]["applyMethod"]): ApplyContext {
  return {
    opportunity: {
      _id: OPP,
      title: "Research Assistant",
      organization: "Vision Lab",
      kind: "research",
      status: "assessed",
      summary: "Six-month RA role in computer vision.",
      location: "Remote",
      officialUrl: "https://lab.example.edu/ra",
      deadlineText: "1 March 2027",
      funding: "Paid",
      facts: [
        { label: "Requirement: degree", value: "BSc in CS", sourceUrl: "https://lab.example.edu/ra", verified: true },
      ],
      requiredDocuments: ["CV", "Transcript"],
      applyMethod,
      assessment: {
        score: 70,
        verdict: "strong",
        reasons: ["No publications yet"],
        requirements: [],
        referral: "no",
        suggestedTrack: "ml",
        assessedAt: 0,
      },
    },
    profile: "# Applicant profile\nName: Tobi Ade\nBSc Computer Science, First Class",
    styleTraits: ["short sentences"],
    samples: [`My phone is ${PHONE}. I write plainly and get to the point.`],
    coverLetter: {
      title: "Research cover letter",
      text: `Dear Professor, I build computer vision tools. Reach me on ${PHONE}.`,
    },
    documents: [
      { id: "cv1" as Id<"documents">, kind: "cv", title: "ML CV", track: "ml", fileName: "cv.pdf" },
      { id: "tr1" as Id<"documents">, kind: "transcript", title: "Transcript", track: null, fileName: "tr.pdf" },
    ],
    placeholders: {
      full_name: "Tobi Ade",
      email: "tobi@example.com",
      phone: PHONE,
      passport_number: PASSPORT,
      address: "",
      date_of_birth: "",
    },
  };
}

function memoryRepo(c: ApplyContext | null) {
  const saved: Array<PreparedApplication> = [];
  const layer = Layer.succeed(
    ApplyRepo,
    ApplyRepo.of({
      context: () => Effect.succeed(c),
      attachment: (id) =>
        id === ("tr1" as Id<"documents">)
          ? Effect.fail(new StoreError({ message: "missing", cause: null }))
          : Effect.succeed({ fileName: `${id}.pdf`, mimeType: "application/pdf", base64: "JVBERi0=" }),
      save: (_id, prepared) => Effect.sync(() => void saved.push(prepared)),
    }),
  );
  return { layer, saved };
}

const CLEAN_BODY =
  "Dear Dr. Okafor,\n\nI finished a BSc in Computer Science with a First Class. My final-year project cut labelling time by 40%. I would like to join the lab as a research assistant. My CV is attached.\n\n{{full_name}}\n{{phone}}";

function run(
  c: ApplyContext | null,
  replies: Parameters<typeof Llm.scripted>[0],
  options: { html?: string; gmailFails?: string } = {},
) {
  const repo = memoryRepo(c);
  const llm = Llm.scripted(replies);
  const gmail = Gmail.recording(options.gmailFails ? { failWith: options.gmailFails } : {});
  const web = Web.fixtures({ html: options.html ? { [FORM]: options.html } : {} });
  const program = prepareApplication(OPP).pipe(
    Effect.provide(Layer.mergeAll(repo.layer, llm.layer, gmail.layer, web.layer)),
  );
  return { program, repo, llm, gmail };
}

const prompts = (calls: ReturnType<typeof Llm.scripted>["calls"]) =>
  calls.map((c) => `${c.request.system}\n${JSON.stringify(c.request.messages)}`).join("\n");

describe("prepareApplication: email", () => {
  it("drafts in Gmail with placeholders filled and never shows the model sensitive values", async () => {
    const { program, repo, llm, gmail } = run(context({ type: "email", email: "lab@example.edu", url: null }), {
      draft: [{ subject: "Research assistant application", body: CLEAN_BODY }],
    });
    const summary = await Effect.runPromise(program);

    expect(summary).toMatchObject({ route: "email", gmailDraftId: "draft-1" });
    expect(gmail.drafts).toHaveLength(1);
    expect(gmail.drafts[0]!.to).toBe("lab@example.edu");
    expect(gmail.drafts[0]!.body).toContain(PHONE);
    expect(gmail.drafts[0]!.body).not.toContain("{{");
    // The transcript failed to load, so only the CV went out, and that is flagged.
    expect(gmail.drafts[0]!.attachments.map((a) => a.fileName)).toEqual(["cv1.pdf"]);
    expect(summary.flags).toContain("some attachments could not be read; attach them in Gmail");

    const sent = prompts(llm.calls);
    expect(sent).not.toContain(PHONE);
    expect(sent).not.toContain(PASSPORT);
    expect(sent).toContain("{{phone}}");
    expect(repo.saved[0]?.draft?.attachmentIds).toEqual(["cv1", "tr1"]);
  });

  it("builds on the owner's cover letter for this kind of opportunity, redacted", async () => {
    const { program, llm } = run(context({ type: "email", email: "lab@example.edu", url: null }), {
      draft: [{ subject: "Research assistant application", body: CLEAN_BODY }],
    });
    await Effect.runPromise(program);
    const sent = prompts(llm.calls);
    expect(sent).toContain('<base_cover_letter title=\\"Research cover letter\\">');
    expect(sent).toContain("I build computer vision tools.");
    expect(sent).not.toContain(PHONE);
  });

  it("rewrites flagged text at most twice and keeps the remaining findings as flags", async () => {
    const sloppy = "I hope this email finds you well. I am passionate about vision — truly.\n\n{{full_name}}";
    const { program, llm } = run(context({ type: "email", email: "lab@example.edu", url: null }), {
      draft: [{ subject: "Application", body: sloppy }, "I am passionate about vision.", "I am passionate about it."],
    });
    const summary = await Effect.runPromise(program);
    expect(llm.calls.filter((c) => c.task === "draft")).toHaveLength(3);
    expect(summary.flags.some((f) => f.startsWith("stock-phrase"))).toBe(true);
  });

  it("keeps the draft when Gmail fails", async () => {
    const { program, repo } = run(
      context({ type: "email", email: "lab@example.edu", url: null }),
      { draft: [{ subject: "Application", body: CLEAN_BODY }] },
      { gmailFails: "HTTP 401" },
    );
    const summary = await Effect.runPromise(program);
    expect(summary.gmailDraftId).toBeNull();
    expect(summary.flags.some((f) => f.includes("Gmail draft not created"))).toBe(true);
    expect(repo.saved[0]?.draft?.body).toContain("Tobi Ade");
  });
});

const formHtml = `<script>var FB_PUBLIC_LOAD_DATA_ = ${JSON.stringify([
  null,
  [
    "",
    [
      [1, "Full name", null, 0, [[111, null, 1]]],
      [2, "Phone number", null, 0, [[112, null, 1]]],
      [3, "Track", null, 2, [[113, [["Frontend"], ["ML"]], 1]]],
      [4, "Level", null, 3, [[114, [["Junior"], ["Senior"]], 0]]],
      [5, "Date of birth", null, 9, [[115, null, 0]]],
    ],
  ],
  "/forms",
  "RA form",
])};</script>`;

describe("prepareApplication: Google Form", () => {
  it("pre-fills valid answers and puts the rest on the sheet with flags", async () => {
    const { program, repo, llm } = run(
      context({ type: "googleForm", email: null, url: FORM }),
      {
        draft: [
          {
            answers: [
              { entryId: "111", value: "{{full_name}}" },
              { entryId: "112", value: "{{phone}}" },
              { entryId: "113", value: "ML" },
              { entryId: "114", value: "Mid-level" },
              { entryId: "115", value: "{{date_of_birth}}" },
            ],
          },
        ],
      },
      { html: formHtml },
    );
    const summary = await Effect.runPromise(program);
    expect(summary.route).toBe("form");
    const url = new URL(repo.saved[0]!.prefilledFormUrl!);
    expect(url.searchParams.get("entry.111")).toBe("Tobi Ade");
    expect(url.searchParams.get("entry.112")).toBe(PHONE);
    expect(url.searchParams.get("entry.113")).toBe("ML");
    expect(url.searchParams.has("entry.114")).toBe(false);
    expect(summary.flags).toEqual(
      expect.arrayContaining([
        "Level: the suggested answer isn't one of the options; pick one on the form",
        "missing: {{date_of_birth}}; add it to your profile",
      ]),
    );
    expect(prompts(llm.calls)).not.toContain(PHONE);
    // The invalid choice stays on the sheet as a suggestion, and no flag quotes a value.
    expect(repo.saved[0]!.applySheet.find((f) => f.field === "Level")?.answer).toBe("Mid-level");
    expect(summary.flags.join(" ")).not.toContain("Mid-level");
  });

  it("falls back to an apply sheet when the form can't be read", async () => {
    const { program, repo } = run(context({ type: "googleForm", email: null, url: FORM }), {
      draft: [{ fields: [{ field: "Phone", answer: "{{phone}}" }] }],
    });
    const summary = await Effect.runPromise(program);
    expect(summary.route).toBe("sheet");
    expect(summary.flags[0]).toContain("Couldn't read the Google Form");
    expect(repo.saved[0]?.applySheet).toEqual([{ field: "Phone", answer: PHONE, googleEntryId: null }]);
  });
});

describe("prepareApplication: errors", () => {
  it("fails with OpportunityNotFound for a stale id", async () => {
    const { program } = run(null, {});
    const exit = await Effect.runPromise(Effect.result(program));
    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") expect(exit.failure._tag).toBe("OpportunityNotFound");
  });
});

describe("digestSource", () => {
  const page = {
    url: "https://blog.example/post",
    title: "On shipping",
    text: "I ship small. ".repeat(100),
    via: "fixture",
  };

  it("keeps a writing sample and voice notes for blog posts only", async () => {
    const reply = { summary: "Writes about shipping.", styleTraits: ["short sentences", " ", "dry humour"] };
    const blog = await Effect.runPromise(
      digestSource(page.url, "blog").pipe(
        Effect.provide(
          Layer.mergeAll(Web.fixtures({ pages: { [page.url]: page } }).layer, Llm.scripted({ extract: [reply] }).layer),
        ),
      ),
    );
    expect(blog.styleTraits).toEqual(["short sentences", "dry humour"]);
    expect(blog.sample).toContain("I ship small.");

    const github = await Effect.runPromise(
      digestSource(page.url, "github").pipe(
        Effect.provide(
          Layer.mergeAll(Web.fixtures({ pages: { [page.url]: page } }).layer, Llm.scripted({ extract: [reply] }).layer),
        ),
      ),
    );
    expect(github).toMatchObject({ styleTraits: [], sample: null });
  });

  it("merges voice notes without duplicates", () => {
    expect(mergeTraits(["Short sentences"], ["short sentences", "first person"])).toEqual([
      "Short sentences",
      "first person",
    ]);
  });
});
