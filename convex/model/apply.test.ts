import { describe, expect, it } from "vite-plus/test";
import type { Id } from "../_generated/dataModel";
import { chooseAttachments, chooseCoverLetter, chooseCv, type DocRef } from "./apply";
import { buildPrefillUrl, isGoogleFormUrl, parseGoogleForm } from "./googleForms";
import { buildMime, toBase64Url } from "./mime";
import { fillPlaceholders, placeholderValues, redactSensitive } from "./placeholders";
import { emptyProfile } from "./profile";
import { formatPrepared } from "./telegram";
import { autoFix, checkSlop, wordCount } from "./unslop";

describe("checkSlop", () => {
  it("flags stock phrases, em dashes and contrast framing", () => {
    const text =
      "I hope this email finds you well. I am passionate about AI — and it's not just a job, it's a calling. Not only did I lead the team but also shipped.";
    const rules = checkSlop(text).map((f) => f.rule);
    expect(rules).toEqual(expect.arrayContaining(["stock-phrase", "em-dash", "not-x-but-y", "not-only-but"]));
  });

  it("leaves plain, specific writing alone", () => {
    const text =
      "I finished my BSc in Computer Science at OAU with a First Class. My final-year project cut image labelling time by 40%. I built it with Python and PyTorch over six months. I'd like to continue this work in your lab. My CV and transcript are attached.";
    expect(checkSlop(text)).toEqual([]);
  });

  it("flags lists of three abstract words but not plain lists", () => {
    expect(checkSlop("The work was innovative, impactful, and transformative.").map((f) => f.rule)).toContain(
      "tricolon",
    );
    expect(checkSlop("I use React, Node and Postgres.")).toEqual([]);
  });

  it("flags uniform sentence lengths", () => {
    const same = Array.from({ length: 6 }, (_, i) => `This is sentence number ${i} of the same size.`).join(" ");
    expect(checkSlop(same).map((f) => f.rule)).toContain("uniform-sentences");
  });

  it("enforces a word limit only when asked", () => {
    const long = "word ".repeat(250);
    expect(checkSlop(long).some((f) => f.rule === "too-long")).toBe(false);
    expect(checkSlop(long, { wordLimit: 200 }).some((f) => f.rule === "too-long")).toBe(true);
    expect(wordCount("  two words ")).toBe(2);
  });

  it("autoFix replaces dashes without touching number ranges", () => {
    expect(autoFix("I led it — and won. Pages 3–5.")).toBe("I led it, and won. Pages 3-5.");
  });
});

describe("placeholders", () => {
  const profile = {
    ...emptyProfile(),
    fullName: "Tobi Ade",
    email: "tobi@example.com",
    phone: "+2348012345678",
    passportNumber: "A12345678",
  };
  const values = placeholderValues(profile, [
    { name: "Ada Obi", title: "Prof.", organization: "OAU", email: "ada@oau.edu.ng", phone: "" },
  ]);

  it("fills known values and reports missing ones", () => {
    const result = fillPlaceholders("{{full_name}}\n{{ phone }}\n{{address}}\n{{referee_1_name}}", values);
    expect(result.text).toBe("Tobi Ade\n+2348012345678\n{{address}}\nProf. Ada Obi");
    expect(result.missing).toEqual(["address"]);
  });

  it("redacts sensitive values but keeps names", () => {
    const text = "Tobi Ade, +2348012345678, passport A12345678, referee ada@oau.edu.ng";
    expect(redactSensitive(text, values)).toBe(
      "Tobi Ade, {{phone}}, passport {{passport_number}}, referee {{referee_1_email}}",
    );
  });
});

describe("google forms", () => {
  const payload = [
    null,
    [
      "Apply for the internship",
      [
        [1, "Full name", null, 0, [[111, null, 1]]],
        [2, "Track", "Pick one", 2, [[222, [["Frontend"], ["Backend"]], 1]]],
        [3, "Why us?", null, 1, [[333, null, 0]]],
        [4, "Section header", null, 8, null],
        [5, "Grid", null, 7, [[444], [555]]],
      ],
    ],
    "/forms",
    "Internship 2027",
  ];
  const html = `<html><script>var FB_PUBLIC_LOAD_DATA_ = ${JSON.stringify(payload)};</script></html>`;

  it("parses questions and skips sections and grids", () => {
    const form = parseGoogleForm(html);
    expect(form?.title).toBe("Internship 2027");
    expect(form?.questions).toEqual([
      { entryId: "111", title: "Full name", description: "", type: "short", options: [], required: true },
      {
        entryId: "222",
        title: "Track",
        description: "Pick one",
        type: "choice",
        options: ["Frontend", "Backend"],
        required: true,
      },
      { entryId: "333", title: "Why us?", description: "", type: "paragraph", options: [], required: false },
    ]);
  });

  it("returns null for pages without form data", () => {
    expect(parseGoogleForm("<html>sign in</html>")).toBeNull();
  });

  it("builds a pre-filled viewform link", () => {
    const url = buildPrefillUrl("https://docs.google.com/forms/d/e/abc/viewform?usp=sf_link", [
      { entryId: "111", value: "Tobi Ade" },
      { entryId: "222", value: "" },
    ]);
    expect(url).toBe("https://docs.google.com/forms/d/e/abc/viewform?usp=pp_url&entry.111=Tobi+Ade");
    expect(isGoogleFormUrl("https://forms.gle/xyz")).toBe(true);
    expect(isGoogleFormUrl("https://example.com/forms/d")).toBe(false);
  });
});

describe("mime", () => {
  it("encodes non-ASCII subjects and blocks header injection", () => {
    const mime = buildMime({
      to: "jobs@example.com\r\nBcc: evil@example.com",
      subject: "Application — Ọlá",
      body: "Hello",
      attachments: [],
    });
    expect(mime).toContain("To: jobs@example.com Bcc: evil@example.com\r\n");
    expect(mime).not.toMatch(/\r\nBcc:/);
    expect(mime).toMatch(/Subject: =\?UTF-8\?B\?.+\?=/);
  });

  it("builds multipart messages with attachments", () => {
    const mime = buildMime({
      to: "a@b.c",
      subject: "Hi",
      body: "Body",
      attachments: [{ fileName: 'cv"1.pdf', mimeType: "application/pdf", base64: "JVBERi0=" }],
      boundary: "B",
    });
    expect(mime).toContain('Content-Type: multipart/mixed; boundary="B"');
    expect(mime).toContain('filename="cv_1.pdf"');
    expect(mime.trimEnd().endsWith("--B--")).toBe(true);
    expect(toBase64Url("hi?")).toBe("aGk_");
  });
});

describe("attachments", () => {
  const doc = (id: string, kind: DocRef["kind"], track: string | null = null): DocRef => ({
    id: id as Id<"documents">,
    kind,
    title: id,
    track,
    fileName: `${id}.pdf`,
  });
  const docs = [
    doc("cv-fe", "cv", "frontend"),
    doc("cv-ml", "cv", "ml"),
    doc("tr", "transcript"),
    doc("ref", "referenceLetter"),
  ];

  it("picks the CV for the suggested track, else the first", () => {
    expect(chooseCv(docs, "ML")?.id).toBe("cv-ml");
    expect(chooseCv(docs, "devops")?.id).toBe("cv-fe");
    expect(chooseCv([], "ml")).toBeNull();
  });

  it("adds documents the opportunity asks for", () => {
    const { chosen, missing } = chooseAttachments(
      docs,
      ["Academic transcript", "Two letters of recommendation", "CV", "Degree certificate", "Personal statement"],
      docs[1]!,
    );
    expect(chosen.map((d) => d.id)).toEqual(["cv-ml", "tr", "ref"]);
    // No degree certificate in the vault; a statement is not a vault document.
    expect(missing).toEqual(["degree certificate"]);
  });

  it("flags a required CV when there is none, on any route", () => {
    expect(chooseAttachments([], ["CV"], null).missing).toEqual(["CV"]);
    expect(chooseAttachments([], ["Résumé (2 pages max)"], null).missing).toEqual(["CV"]);
  });

  it("checks each document a combined requirement names", () => {
    const { chosen, missing } = chooseAttachments(docs, ["Transcript and degree certificate"], docs[0]!);
    expect(chosen.map((d) => d.id)).toEqual(["cv-fe", "tr"]);
    expect(missing).toEqual(["degree certificate"]);
  });

  it("accepts either document when the requirement offers a choice", () => {
    const { chosen, missing } = chooseAttachments(docs, ["Transcript or degree certificate"], docs[0]!);
    expect(chosen.map((d) => d.id)).toEqual(["cv-fe", "tr"]);
    expect(missing).toEqual([]);
    expect(chooseAttachments([], ["Transcript / degree certificate"], null).missing).toEqual([
      "transcript or degree certificate",
    ]);
  });

  it("judges each part of a combined requirement on its own", () => {
    expect(chooseAttachments(docs, ["CV and passport scan"], docs[0]!)).toMatchObject({
      missing: [],
      unmatched: ["passport scan"],
    });
    expect(chooseAttachments(docs, ["CV, proof of residence"], docs[0]!).unmatched).toEqual(["proof of residence"]);
    expect(chooseAttachments(docs, ["Personal statement and passport scan"], docs[0]!).unmatched).toEqual([
      "passport scan",
    ]);
  });

  it("treats a certificate of graduation as the degree, not a generic certificate", () => {
    const degree = doc("deg", "degree");
    const { chosen, missing } = chooseAttachments([degree], ["Certificate of graduation", "NYSC certificate"], null);
    expect(chosen.map((d) => d.id)).toEqual(["deg"]);
    expect(missing).toEqual(["NYSC certificate"]);
  });

  it("recognises a certificate of national service as the NYSC certificate", () => {
    const nysc = doc("ny", "nysc");
    expect(chooseAttachments([], ["Certificate of national service"], null).missing).toEqual(["NYSC certificate"]);
    expect(chooseAttachments([nysc], ["Certificate of national service"], null).chosen.map((d) => d.id)).toEqual([
      "ny",
    ]);
    // Every phrase kept out of the generic certificate maps to a specific kind.
    expect(chooseAttachments([], ["Graduation certificate"], null).missing).toEqual(["degree certificate"]);
    const either = chooseAttachments([nysc], ["Degree certificate or certificate of national service"], null);
    expect(either).toMatchObject({ missing: [], unmatched: [] });
    expect(either.chosen.map((d) => d.id)).toEqual(["ny"]);
  });

  it("keeps a generic certificate as an alternative to a degree certificate", () => {
    const professional = doc("pro", "certificate");
    for (const requirement of [
      "Degree certificate or professional certificate",
      "Degree certificate or IELTS certificate",
    ]) {
      const { chosen, missing } = chooseAttachments([professional], [requirement], null);
      expect(chosen.map((d) => d.id)).toEqual(["pro"]);
      expect(missing).toEqual([]);
    }
  });

  it("needs every part joined by 'and', even when one part is a choice", () => {
    const requirement = ["CV and either a transcript or a degree certificate"];
    expect(chooseAttachments([docs[0]!], requirement, docs[0]!).missing).toEqual(["transcript or degree certificate"]);
    expect(chooseAttachments(docs, requirement, docs[0]!).missing).toEqual([]);
  });

  it("flags test certificates and uploads no vault kind covers", () => {
    const result = chooseAttachments(
      [],
      ["English language test certificate", "Scan of passport data page", "Personal statement"],
      null,
    );
    expect(result.missing).toEqual(["certificate or test result"]);
    expect(result.unmatched).toEqual(["Scan of passport data page"]);
  });
});

describe("formatPrepared", () => {
  it("links to the review page and never includes answers", () => {
    const message = formatPrepared(
      { title: "Google STEP", route: "form", gmailDraftId: null, flags: ["missing: {{phone}}; add it"] },
      "abc",
      "https://opp.example",
    );
    expect(message.text).toContain("Google Form pre-filled");
    expect(message.text).toContain("{{phone}}");
    // The links sit on their own line, after a blank line.
    expect(message.text).toMatch(
      /\n\n<a href="https:\/\/opp\.example\/opportunities\/abc">\[Open\]<\/a> · <a href="https:\/\/opp\.example\/opportunities\/abc\?go=apply">\[Apply\]<\/a>$/,
    );
    expect(message.buttons).toEqual([]);
  });
});

describe("chooseCoverLetter", () => {
  const letters = [
    { title: "Jobs", track: "job" },
    { title: "Scholarships", track: "scholarship" },
    { title: "General", track: null },
  ];
  it("uses the letter for this kind, then a close kind, then a general one", () => {
    expect(chooseCoverLetter(letters, "job")?.title).toBe("Jobs");
    expect(chooseCoverLetter(letters, "internship")?.title).toBe("Jobs");
    expect(chooseCoverLetter(letters, "masters")?.title).toBe("Scholarships");
    expect(chooseCoverLetter(letters, "conference")?.title).toBe("General");
    // A job letter never stands in for a PhD.
    expect(chooseCoverLetter([letters[0]!], "phd")).toBeNull();
    expect(chooseCoverLetter([], "job")).toBeNull();
  });
});
